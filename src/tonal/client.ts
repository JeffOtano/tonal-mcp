import type { TokenSource } from "../session.js";
import type { TonalUser } from "./types.js";

const TONAL_API = "https://api.tonal.com";
const MAX_ERROR_BODY_CHARS = 500;
const DEFAULT_RETRY_DELAYS_MS = [1_000, 3_000];

export class TonalApiError extends Error {
  override name = "TonalApiError";

  constructor(
    readonly status: number,
    readonly path: string,
    readonly body: string,
  ) {
    super(`Tonal API returned HTTP ${status} for ${path}${body ? `: ${body}` : ""}`);
  }
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

interface RequestOptions {
  method?: Method;
  body?: unknown;
  headers?: Record<string, string>;
  /** Retry 5xx, 429 and network failures. Defaults to GET and DELETE only, so creates never duplicate. */
  retry?: boolean;
}

export interface TonalResponse<T> {
  data: T;
  headers: Headers;
}

interface TonalClientOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

export class TonalClient {
  private userIdPromise: Promise<string> | null = null;

  constructor(
    private readonly tokens: TokenSource,
    private readonly options: TonalClientOptions = {},
  ) {}

  async request<T>(path: string, options: RequestOptions = {}): Promise<TonalResponse<T>> {
    const method = options.method ?? "GET";
    const retry = options.retry ?? (method === "GET" || method === "DELETE");
    const delays = retry ? (this.options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS) : [];
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.authorizedRequest<T>(path, method, options);
      } catch (error) {
        const delay = delays[attempt];
        if (delay === undefined || !isTransient(error)) throw error;
        await sleep(delay);
      }
    }
  }

  async get<T>(path: string, headers?: Record<string, string>): Promise<T> {
    return (await this.request<T>(path, { headers })).data;
  }

  async post<T>(path: string, body?: unknown, options: { retry?: boolean } = {}): Promise<T> {
    return (await this.request<T>(path, { method: "POST", body, retry: options.retry })).data;
  }

  async delete(path: string): Promise<void> {
    await this.request<unknown>(path, { method: "DELETE" });
  }

  /** The signed-in user's Tonal ID, looked up once. */
  async userId(): Promise<string> {
    const known = this.tokens.userId();
    if (known) return known;
    this.userIdPromise ??= (async () => {
      const user = await this.get<TonalUser>("/v6/users/userinfo");
      if (!user?.id) throw new Error("Tonal did not return a user ID for this account.");
      await this.tokens.rememberUserId(user.id);
      return user.id;
    })().catch((error: unknown) => {
      this.userIdPromise = null;
      throw error;
    });
    return this.userIdPromise;
  }

  /** `/v6/users/{me}{suffix}` */
  async userPath(suffix = ""): Promise<string> {
    return `/v6/users/${encodeURIComponent(await this.userId())}${suffix}`;
  }

  private async authorizedRequest<T>(
    path: string,
    method: Method,
    options: RequestOptions,
  ): Promise<TonalResponse<T>> {
    let token = await this.tokens.getToken();
    let res = await this.send(path, method, token, options);
    if (res.status === 401) {
      await res.body?.cancel();
      token = await this.tokens.refresh(token);
      res = await this.send(path, method, token, options);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new TonalApiError(res.status, path, body.trim().slice(0, MAX_ERROR_BODY_CHARS));
    }
    const text = res.status === 204 ? "" : await res.text();
    return { data: (text ? JSON.parse(text) : undefined) as T, headers: res.headers };
  }

  private send(path: string, method: Method, token: string, options: RequestOptions): Promise<Response> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const hasBody = options.body !== undefined;
    return fetchImpl(`${this.options.baseUrl ?? TONAL_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(method === "GET" ? 20_000 : 30_000),
    });
  }
}

export function isTransient(error: unknown): boolean {
  if (error instanceof TonalApiError) return error.status >= 500 || error.status === 429;
  return (
    error instanceof TypeError ||
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
  );
}

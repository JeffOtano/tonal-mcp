import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { passwordLogin, refreshTokens, TonalAuthError, type TonalTokens } from "./tonal/auth.js";

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** How people run the server until it is on npm. */
export const RUN_COMMAND = "npx -y github:JeffOtano/tonal-mcp";

export const LOGIN_HINT = `Run \`${RUN_COMMAND} login\` in a terminal, or set TONAL_EMAIL and TONAL_PASSWORD in this MCP server's environment.`;

/** Written by `tonal-mcp login`. Holds tokens only, never the password. */
export interface StoredSession {
  version: 1;
  email: string;
  userId?: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

export function defaultSessionPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TONAL_MCP_SESSION_PATH) return env.TONAL_MCP_SESSION_PATH;
  const configHome = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, "tonal-mcp", "session.json");
}

export async function readSession(path: string): Promise<StoredSession | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = JSON.parse(text) as Partial<StoredSession>;
  if (
    parsed.version !== 1 ||
    typeof parsed.email !== "string" ||
    typeof parsed.idToken !== "string" ||
    typeof parsed.refreshToken !== "string" ||
    typeof parsed.expiresAt !== "number"
  ) {
    throw new TonalAuthError(`The Tonal session file at ${path} is not valid. ${LOGIN_HINT}`);
  }
  return parsed as StoredSession;
}

/** Atomic write, readable only by the current user. */
export async function writeSession(path: string, session: StoredSession): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

export async function deleteSession(path: string): Promise<void> {
  await rm(path, { force: true });
}

export interface TokenSource {
  getToken(): Promise<string>;
  /** Called after Tonal answered 401 to `rejectedToken`. */
  refresh(rejectedToken: string): Promise<string>;
  userId(): string | undefined;
  rememberUserId(userId: string): Promise<void>;
}

interface SessionTokenSourceOptions {
  sessionPath: string;
  email?: string;
  password?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface ActiveTokens extends TonalTokens {
  email?: string;
  userId?: string;
}

/**
 * Prefers the session file from `tonal-mcp login`; falls back to TONAL_EMAIL and
 * TONAL_PASSWORD, whose tokens stay in memory. One refresh runs at a time.
 */
export class SessionTokenSource implements TokenSource {
  private tokens: ActiveTokens | null = null;
  private fromFile = false;
  private inflight: Promise<string> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: SessionTokenSourceOptions) {
    this.now = options.now ?? Date.now;
  }

  async getToken(): Promise<string> {
    const tokens = this.tokens ?? (await this.load());
    if (this.isFresh(tokens)) return tokens.idToken;
    return this.refresh(tokens.idToken);
  }

  refresh(rejectedToken: string): Promise<string> {
    if (this.tokens && this.tokens.idToken !== rejectedToken && this.isFresh(this.tokens)) {
      return Promise.resolve(this.tokens.idToken);
    }
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  userId(): string | undefined {
    return this.tokens?.userId;
  }

  async rememberUserId(userId: string): Promise<void> {
    if (!this.tokens || this.tokens.userId === userId) return;
    this.tokens = { ...this.tokens, userId };
    if (this.fromFile) await this.persist();
  }

  private isFresh(tokens: TonalTokens): boolean {
    return tokens.expiresAt - this.now() > REFRESH_MARGIN_MS;
  }

  private async load(): Promise<ActiveTokens> {
    const stored = await readSession(this.options.sessionPath);
    if (stored) {
      this.fromFile = true;
      this.tokens = stored;
      return stored;
    }
    const { email, password } = this.options;
    if (email && password) {
      this.tokens = { ...(await passwordLogin(email, password, this.options.fetchImpl)), email };
      return this.tokens;
    }
    throw new TonalAuthError(`Not signed in to Tonal. ${LOGIN_HINT}`);
  }

  private async doRefresh(): Promise<string> {
    if (this.fromFile) {
      // Another tonal-mcp process may have refreshed already and rotated the refresh token.
      const stored = await readSession(this.options.sessionPath);
      if (stored) {
        const adoptable = stored.idToken !== this.tokens?.idToken && this.isFresh(stored);
        this.tokens = { ...stored, userId: stored.userId ?? this.tokens?.userId };
        if (adoptable) return stored.idToken;
      }
    }
    try {
      const refreshToken = this.tokens?.refreshToken;
      if (!refreshToken) throw new TonalAuthError("No refresh token is available.");
      const next = await refreshTokens(refreshToken, this.options.fetchImpl);
      this.tokens = { ...this.tokens, ...next };
      if (this.fromFile) await this.persist();
      return next.idToken;
    } catch (error) {
      if (!(error instanceof TonalAuthError)) throw error;
      const { email, password } = this.options;
      if (email && password) {
        const next = await passwordLogin(email, password, this.options.fetchImpl);
        this.tokens = { ...this.tokens, ...next, email };
        if (this.fromFile) await this.persist();
        return next.idToken;
      }
      throw new TonalAuthError(`Your Tonal session has expired. ${LOGIN_HINT}`);
    }
  }

  private async persist(): Promise<void> {
    const tokens = this.tokens;
    if (!tokens?.refreshToken) return;
    await writeSession(this.options.sessionPath, {
      version: 1,
      email: tokens.email ?? "",
      userId: tokens.userId,
      idToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    });
  }
}

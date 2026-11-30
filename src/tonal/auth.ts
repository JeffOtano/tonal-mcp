const AUTH0_BASE = "https://tonal.auth0.com";
// Public client ID that Tonal's own apps use with Auth0. It is not a secret.
const TONAL_CLIENT_ID = "ERCyexW-xoVG_Yy3RDe-eV4xsOnRHP6L";
const TOKEN_TIMEOUT_MS = 15_000;
const FALLBACK_TTL_MS = 60 * 60 * 1000;

export interface TonalTokens {
  idToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

/** The user must sign in again; retrying will not help. */
export class TonalAuthError extends Error {
  override name = "TonalAuthError";
}

type FetchLike = typeof fetch;

/** Exchange an email and password for tokens. The password is never stored. */
export async function passwordLogin(
  email: string,
  password: string,
  fetchImpl: FetchLike = fetch,
): Promise<TonalTokens> {
  const res = await fetchImpl(`${AUTH0_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "http://auth0.com/oauth/grant-type/password-realm",
      realm: "Username-Password-Authentication",
      client_id: TONAL_CLIENT_ID,
      scope: "openid profile email offline_access",
      username: email,
      password,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!res.ok) {
    const description = await auth0ErrorDescription(res);
    if (res.status === 401 || res.status === 403 || /wrong email or password|invalid_grant/i.test(description)) {
      throw new TonalAuthError("Tonal rejected that email or password.");
    }
    throw new Error(`Tonal sign-in failed (HTTP ${res.status}): ${description}`);
  }
  return toTokens(await res.json(), undefined);
}

export async function refreshTokens(
  refreshToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<TonalTokens> {
  const res = await fetchImpl(`${AUTH0_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: TONAL_CLIENT_ID,
      refresh_token: refreshToken,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!res.ok) {
    const description = await auth0ErrorDescription(res);
    if (res.status >= 400 && res.status < 500) {
      throw new TonalAuthError(`Tonal session expired (${description}).`);
    }
    throw new Error(`Tonal token refresh failed (HTTP ${res.status}): ${description}`);
  }
  return toTokens(await res.json(), refreshToken);
}

/** Best effort: returns false instead of throwing. */
export async function revokeRefreshToken(
  refreshToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  try {
    const res = await fetchImpl(`${AUTH0_BASE}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: TONAL_CLIENT_ID, token: refreshToken }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function toTokens(data: unknown, previousRefreshToken: string | undefined): TonalTokens {
  const record = (data ?? {}) as Record<string, unknown>;
  const idToken = record.id_token;
  if (typeof idToken !== "string" || idToken === "") {
    throw new Error("Tonal sign-in response did not include an id_token.");
  }
  const refreshToken =
    typeof record.refresh_token === "string" ? record.refresh_token : previousRefreshToken;
  return { idToken, refreshToken, expiresAt: jwtExpiry(idToken) };
}

/** Reads the JWT `exp` claim; falls back to one hour so a bad token refreshes soon. */
export function jwtExpiry(jwt: string, now = Date.now()): number {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
    if (typeof payload?.exp === "number" && Number.isFinite(payload.exp)) return payload.exp * 1000;
  } catch {
    // Fall through to the default.
  }
  return now + FALLBACK_TTL_MS;
}

async function auth0ErrorDescription(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error_description?: string; error?: string };
    return body.error_description || body.error || res.statusText;
  } catch {
    return text.slice(0, 200) || res.statusText;
  }
}

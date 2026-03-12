const AUTH0_DOMAIN = "https://tonal.auth0.com";
const CLIENT_ID = "ERCyexW-xoVG_Yy3RDe-eV4xsOnRHP6L";

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let refreshToken: string | null = null;

function getCredentials(): { email: string; password: string } | null {
  const email = process.env.TONAL_EMAIL;
  const password = process.env.TONAL_PASSWORD;
  if (email && password) return { email, password };
  return null;
}

function getStaticToken(): TokenResponse | null {
  const staticToken = process.env.TONAL_API_TOKEN;
  if (!staticToken) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(staticToken.split(".")[1], "base64url").toString()
    );
    const expiresIn = payload.exp
      ? payload.exp - Math.floor(Date.now() / 1000)
      : 36000;
    if (expiresIn <= 0) {
      console.warn("[auth] Static TONAL_API_TOKEN is expired");
      return null;
    }
    return {
      access_token: staticToken,
      token_type: "Bearer",
      expires_in: expiresIn,
    };
  } catch {
    return { access_token: staticToken, token_type: "Bearer", expires_in: 36000 };
  }
}

async function requestToken(): Promise<TokenResponse> {
  const credentials = getCredentials();

  if (!credentials) {
    const staticResult = getStaticToken();
    if (staticResult) return staticResult;
    throw new Error(
      "No Tonal credentials configured. Set TONAL_EMAIL + TONAL_PASSWORD, or TONAL_API_TOKEN."
    );
  }

  // Try refresh token first
  if (refreshToken) {
    try {
      return await auth0TokenRequest({
        grant_type: "refresh_token",
        client_id: CLIENT_ID,
        refresh_token: refreshToken,
      });
    } catch {
      refreshToken = null;
    }
  }

  // Try Resource Owner Password Grant
  try {
    return await auth0TokenRequest({
      grant_type: "password",
      client_id: CLIENT_ID,
      username: credentials.email,
      password: credentials.password,
      audience: "https://api.tonal.com",
      scope: "openid profile email offline_access",
    });
  } catch (err) {
    // ROPG may be disabled on Tonal's Auth0 tenant — fall back to static token
    console.warn(
      `[auth] ROPG failed (${err instanceof Error ? err.message : err}), trying TONAL_API_TOKEN fallback`
    );
    const staticResult = getStaticToken();
    if (staticResult) return staticResult;
    throw err;
  }
}

async function auth0TokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${AUTH0_DOMAIN}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Auth0 token request failed (${res.status}): ${text}`);
  }

  return (await res.json()) as TokenResponse;
}

/**
 * Returns a valid access token, refreshing if needed.
 * Refreshes when token is within 5 minutes of expiry.
 */
export async function getAccessToken(): Promise<string> {
  const bufferMs = 5 * 60 * 1000; // 5 minutes

  if (cachedToken && Date.now() < tokenExpiresAt - bufferMs) {
    return cachedToken;
  }

  const tokenResponse = await requestToken();
  cachedToken = tokenResponse.access_token;
  tokenExpiresAt = Date.now() + tokenResponse.expires_in * 1000;

  if (tokenResponse.refresh_token) {
    refreshToken = tokenResponse.refresh_token;
  }

  return cachedToken;
}

/**
 * Clears the cached token, forcing a re-fetch on next call.
 */
export function invalidateToken(): void {
  cachedToken = null;
  tokenExpiresAt = 0;
}

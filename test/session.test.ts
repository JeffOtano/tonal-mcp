import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSession, SessionTokenSource, writeSession, type StoredSession } from "../src/session.js";
import { TonalAuthError } from "../src/tonal/auth.js";
import { fakeFetch, fakeJwt, json } from "./fixtures.js";

const NOW = Date.UTC(2026, 10, 30, 12);
const HOUR = 60 * 60 * 1000;

async function sessionFile(overrides: Partial<StoredSession> = {}): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "tonal-mcp-")), "nested", "session.json");
  await writeSession(path, {
    version: 1,
    email: "athlete@example.com",
    userId: "user-1",
    idToken: fakeJwt(NOW + 10 * HOUR, "stored"),
    refreshToken: "refresh-1",
    expiresAt: NOW + 10 * HOUR,
    ...overrides,
  });
  return path;
}

function auth0(handler: (body: Record<string, string>) => Response) {
  return fakeFetch((r) => handler(r.body as Record<string, string>));
}

describe("session file", () => {
  it("is written readable only by the owner", async () => {
    const path = await sessionFile();
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(readSession(path)).resolves.toMatchObject({ email: "athlete@example.com" });
  });

  it("is reported as missing rather than throwing", async () => {
    await expect(readSession(join(tmpdir(), "does-not-exist", "session.json"))).resolves.toBeNull();
  });
});

describe("SessionTokenSource", () => {
  it("uses a fresh stored token without calling Auth0", async () => {
    const fetch = auth0(() => json({}, 500));
    const source = new SessionTokenSource({ sessionPath: await sessionFile(), fetchImpl: fetch.impl, now: () => NOW });
    await expect(source.getToken()).resolves.toContain(".");
    expect(fetch.requests).toHaveLength(0);
    expect(source.userId()).toBe("user-1");
  });

  it("refreshes a token about to expire, once for concurrent callers, and saves the rotation", async () => {
    const path = await sessionFile({ expiresAt: NOW + 60_000 });
    const fresh = fakeJwt(NOW + 10 * HOUR, "fresh");
    const fetch = auth0((body) => {
      expect(body).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1" });
      return json({ id_token: fresh, refresh_token: "refresh-2" });
    });
    const source = new SessionTokenSource({ sessionPath: path, fetchImpl: fetch.impl, now: () => NOW });
    const tokens = await Promise.all([source.getToken(), source.getToken(), source.getToken()]);
    expect(tokens).toEqual([fresh, fresh, fresh]);
    expect(fetch.requests).toHaveLength(1);
    const saved = JSON.parse(await readFile(path, "utf8")) as StoredSession;
    expect(saved).toMatchObject({ idToken: fresh, refreshToken: "refresh-2", userId: "user-1" });
  });

  it("adopts a token another process already refreshed instead of reusing the old refresh token", async () => {
    const path = await sessionFile({ expiresAt: NOW + 60_000 });
    const fetch = auth0(() => json({}, 500));
    const source = new SessionTokenSource({ sessionPath: path, fetchImpl: fetch.impl, now: () => NOW });
    const stale = await source.getToken().catch(() => undefined);
    expect(stale).toBeUndefined();

    const other = fakeJwt(NOW + 10 * HOUR, "other-process");
    await writeSession(path, {
      version: 1,
      email: "athlete@example.com",
      idToken: other,
      refreshToken: "refresh-2",
      expiresAt: NOW + 10 * HOUR,
    });
    await expect(source.getToken()).resolves.toBe(other);
  });

  it("falls back to the env password when the refresh token is rejected", async () => {
    const path = await sessionFile({ expiresAt: NOW - HOUR });
    const fresh = fakeJwt(NOW + 10 * HOUR, "password");
    const fetch = auth0((body) =>
      body.grant_type === "refresh_token"
        ? json({ error: "invalid_grant", error_description: "Unknown or invalid refresh token." }, 403)
        : json({ id_token: fresh, refresh_token: "refresh-3" }),
    );
    const source = new SessionTokenSource({
      sessionPath: path,
      email: "athlete@example.com",
      password: "hunter2",
      fetchImpl: fetch.impl,
      now: () => NOW,
    });
    await expect(source.getToken()).resolves.toBe(fresh);
    expect(await readFile(path, "utf8")).not.toContain("hunter2");
  });

  it("asks the athlete to sign in again when the session cannot be refreshed", async () => {
    const path = await sessionFile({ expiresAt: NOW - HOUR });
    const fetch = auth0(() => json({ error: "invalid_grant" }, 403));
    const source = new SessionTokenSource({ sessionPath: path, fetchImpl: fetch.impl, now: () => NOW });
    await expect(source.getToken()).rejects.toThrow(/session has expired.*tonal-mcp login/);
  });

  it("explains how to sign in when there is no session or password", async () => {
    const source = new SessionTokenSource({ sessionPath: join(tmpdir(), "none", "session.json") });
    await expect(source.getToken()).rejects.toBeInstanceOf(TonalAuthError);
    await expect(source.getToken()).rejects.toThrow("Not signed in to Tonal");
  });

  it("keeps env-password tokens in memory only", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "tonal-mcp-")), "session.json");
    const token = fakeJwt(NOW + 10 * HOUR);
    const fetch = auth0(() => json({ id_token: token, refresh_token: "r" }));
    const source = new SessionTokenSource({ sessionPath: path, email: "a@b.c", password: "pw", fetchImpl: fetch.impl, now: () => NOW });
    await expect(source.getToken()).resolves.toBe(token);
    await expect(readSession(path)).resolves.toBeNull();
  });
});

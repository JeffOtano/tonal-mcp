import { describe, expect, it } from "vitest";
import { TonalApiError, TonalClient } from "../src/tonal/client.js";
import { fakeFetch, json, staticTokens, testClient } from "./fixtures.js";

describe("TonalClient", () => {
  it("refreshes once after a 401 and retries with the new token", async () => {
    const { client, requests, tokens } = testClient((r) =>
      r.authorization === "Bearer token-1" ? new Response("expired", { status: 401 }) : json({ ok: true }),
    );
    await expect(client.get("/v6/movements")).resolves.toEqual({ ok: true });
    expect(tokens.refreshes).toBe(1);
    expect(requests.map((r) => r.authorization)).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("gives up after a second 401", async () => {
    const { client, tokens } = testClient(() => new Response("nope", { status: 401 }));
    await expect(client.get("/v6/movements")).rejects.toMatchObject({ status: 401 });
    expect(tokens.refreshes).toBe(1);
  });

  it("retries a GET on 5xx", async () => {
    let calls = 0;
    const { client } = testClient(() => (++calls < 3 ? new Response("down", { status: 503 }) : json([1])));
    await expect(client.get("/v6/movements")).resolves.toEqual([1]);
    expect(calls).toBe(3);
  });

  it("never retries a POST unless told to, so creates cannot duplicate", async () => {
    const { client, requests } = testClient(() => new Response("down", { status: 502 }));
    await expect(client.post("/v6/user-workouts", { title: "x" })).rejects.toBeInstanceOf(TonalApiError);
    expect(requests).toHaveLength(1);
    await expect(client.post("/v6/user-workouts/estimate", [], { retry: true })).rejects.toBeInstanceOf(TonalApiError);
    expect(requests).toHaveLength(4);
  });

  it("does not retry client errors and truncates long bodies", async () => {
    const { client, requests } = testClient(() => new Response("x".repeat(2000), { status: 400 }));
    const error = await client.get("/v6/movements").catch((e: unknown) => e);
    expect(requests).toHaveLength(1);
    expect((error as TonalApiError).body).toHaveLength(500);
  });

  it("returns undefined for an empty 204", async () => {
    const { client } = testClient(() => new Response(null, { status: 204 }));
    await expect(client.delete("/v6/user-workouts/abc")).resolves.toBeUndefined();
  });

  it("looks the user ID up once and remembers it", async () => {
    const remembered: string[] = [];
    const tokens = { ...staticTokens(), userId: () => undefined, rememberUserId: async (id: string) => void remembered.push(id) };
    const fetch = fakeFetch(() => json({ id: "user-1" }));
    const client = new TonalClient(tokens, { fetchImpl: fetch.impl });
    await Promise.all([client.userId(), client.userPath("/calendar")]);
    expect(fetch.requests.map((r) => r.path)).toEqual(["/v6/users/userinfo"]);
    expect(remembered).toEqual(["user-1"]);
    await expect(client.userPath("/x")).resolves.toBe("/v6/users/user-1/x");
  });
});

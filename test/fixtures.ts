import type { TokenSource } from "../src/session.js";
import { TonalClient } from "../src/tonal/client.js";
import type { Movement } from "../src/tonal/types.js";

export function movement(overrides: Partial<Movement> & Pick<Movement, "id" | "name">): Movement {
  return {
    shortName: overrides.name,
    muscleGroups: ["Chest"],
    onMachine: true,
    countReps: true,
    isAlternating: false,
    ...overrides,
  };
}

export const BENCH = movement({ id: "11111111-1111-1111-1111-111111111111", name: "Bench Press" });
export const ROW = movement({ id: "22222222-2222-2222-2222-222222222222", name: "Seated Row", muscleGroups: ["Back"] });
export const CURL = movement({
  id: "33333333-3333-3333-3333-333333333333",
  name: "Alternating Biceps Curl",
  muscleGroups: ["Biceps"],
  isAlternating: true,
});
export const PLANK = movement({
  id: "44444444-4444-4444-4444-444444444444",
  name: "Pillar Bridge",
  muscleGroups: ["Abs"],
  countReps: false,
});
export const RDL = movement({
  id: "55555555-5555-5555-5555-555555555555",
  name: "Romanian Deadlift",
  shortName: "RDL",
  muscleGroups: ["Hamstrings", "Glutes"],
});
export const DIP = movement({ id: "66666666-6666-6666-6666-666666666666", name: "Triceps Bench Dip", muscleGroups: ["Triceps"] });

export const CATALOG: Movement[] = [BENCH, ROW, CURL, PLANK, RDL, DIP];

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  authorization: string | null;
  headers: Headers;
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>;

/** A fetch stand-in that records requests and answers from a route table or function. */
export function fakeFetch(responder: Responder) {
  const requests: RecordedRequest[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      authorization: headers.get("Authorization"),
      headers,
    };
    requests.push(request);
    return responder(request);
  }) as typeof fetch;
  return { impl, requests };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function staticTokens(userId = "99999999-9999-9999-9999-999999999999"): TokenSource & { refreshes: number } {
  const source = {
    refreshes: 0,
    token: "token-1",
    async getToken() {
      return source.token;
    },
    async refresh() {
      source.refreshes += 1;
      source.token = `token-${source.refreshes + 1}`;
      return source.token;
    },
    userId: () => userId,
    async rememberUserId() {},
  };
  return source;
}

export function testClient(responder: Responder, tokens = staticTokens()) {
  const fetch = fakeFetch(responder);
  const client = new TonalClient(tokens, { fetchImpl: fetch.impl, retryDelaysMs: [0, 0], sleep: async () => {} });
  return { client, requests: fetch.requests, tokens };
}

/** An unsigned JWT whose `exp` claim is `expiresAt` (epoch ms). */
export function fakeJwt(expiresAt: number, tag = "x"): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ exp: Math.floor(expiresAt / 1000), tag })}.sig`;
}

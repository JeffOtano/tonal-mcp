import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { TonalAuthError } from "../src/tonal/auth.js";
import { WorkoutLibrary } from "../src/tonal/library.js";
import { MovementCatalog } from "../src/tonal/movements.js";
import { BENCH, CATALOG, json, staticTokens, testClient, type RecordedRequest } from "./fixtures.js";

const WRITE_TOOLS = [
  "create_custom_workout",
  "update_custom_workout",
  "delete_custom_workout",
  "share_custom_workout",
  "schedule_workout",
  "unschedule_workout",
];

async function connect(responder: (r: RecordedRequest) => Response, options = { readOnly: false }, tokens = staticTokens()) {
  const { client, requests } = testClient(responder, tokens);
  const server = createServer(
    { client, catalog: new MovementCatalog(client), library: new WorkoutLibrary(client), now: () => new Date("2026-12-01T12:00:00Z") },
    options,
  );
  const mcp = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), mcp.connect(clientSide)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await mcp.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    return { isError: result.isError === true, text, data: result.isError ? undefined : JSON.parse(text) };
  };
  return { mcp, call, requests };
}

const benchWorkout = { title: "Push Day", blocks: [{ exercises: [{ name: "Bench Press", sets: 2, reps: 8 }] }] };

function tonal(overrides: (r: RecordedRequest) => Response | undefined) {
  return (r: RecordedRequest) => overrides(r) ?? (r.path === "/v6/movements" ? json(CATALOG) : json({ unexpected: r.path }, 418));
}

describe("tool registration", () => {
  it("hides every tool that changes the account in read-only mode", async () => {
    const { mcp } = await connect(tonal(() => undefined), { readOnly: true });
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toContain("estimate_workout");
    for (const tool of WRITE_TOOLS) expect(names).not.toContain(tool);
  });

  it("marks reads read-only and delete destructive", async () => {
    const { mcp } = await connect(tonal(() => undefined));
    const tools = new Map((await mcp.listTools()).tools.map((t) => [t.name, t.annotations]));
    expect(tools.get("get_strength_scores")?.readOnlyHint).toBe(true);
    expect(tools.get("delete_custom_workout")?.destructiveHint).toBe(true);
    expect(tools.get("create_custom_workout")?.readOnlyHint).toBe(false);
  });
});

describe("create_custom_workout", () => {
  it("sends the expanded sets and reports what Tonal stored", async () => {
    const { call, requests } = await connect(
      tonal((r) => {
        if (r.method === "POST" && r.path === "/v6/user-workouts") return json({ id: "w-1" });
        if (r.path === "/v6/user-workouts/w-1")
          return json({ id: "w-1", title: "Push Day", duration: 600, sets: [{ movementId: BENCH.id }, { movementId: BENCH.id }] });
        return undefined;
      }),
    );
    const result = await call("create_custom_workout", benchWorkout);
    expect(result.data).toMatchObject({ workoutId: "w-1", setCount: 2, durationMinutes: 10, exercises: ["Bench Press"] });
    expect(result.data.warning).toBeUndefined();
    const post = requests.find((r) => r.method === "POST");
    expect(post?.body).toMatchObject({ title: "Push Day", createdSource: "WorkoutBuilder" });
    expect((post?.body as { sets: unknown[] }).sets).toHaveLength(2);
  });

  it("warns when Tonal stored something different", async () => {
    const { call } = await connect(
      tonal((r) => {
        if (r.method === "POST") return json({ id: "w-1" });
        if (r.path === "/v6/user-workouts/w-1") return json({ id: "w-1", title: "Push Day", sets: [{ movementId: BENCH.id }] });
        return undefined;
      }),
    );
    const result = await call("create_custom_workout", benchWorkout);
    expect(result.data.divergence.setCountMismatches).toEqual([{ movementId: BENCH.id, intended: 2, stored: 1 }]);
  });

  it("finds the saved workout after an ambiguous failure instead of creating a duplicate", async () => {
    const { call, requests } = await connect(
      tonal((r) => {
        if (r.method === "POST") return new Response("upstream timeout", { status: 504 });
        if (r.path === "/v6/user-workouts")
          return json([{ id: "w-9", title: "Push Day", createdAt: new Date().toISOString() }]);
        if (r.path === "/v6/user-workouts/w-9") return json({ id: "w-9", title: "Push Day" });
        return undefined;
      }),
    );
    const result = await call("create_custom_workout", benchWorkout);
    expect(result.data).toMatchObject({ workoutId: "w-9" });
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("tells the model to check before retrying when the outcome stays unknown", async () => {
    const { call } = await connect(
      tonal((r) => {
        if (r.method === "POST") return new Response("bad gateway", { status: 502 });
        if (r.path === "/v6/user-workouts") return json([{ id: "old", title: "Push Day", createdAt: "2026-01-01T00:00:00Z" }]);
        return undefined;
      }),
    );
    const result = await call("create_custom_workout", benchWorkout);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Check list_custom_workouts before trying again");
  });

  it("rejects unknown exercises before calling Tonal", async () => {
    const { call, requests } = await connect(tonal(() => undefined));
    const result = await call("create_custom_workout", { title: "X", blocks: [{ exercises: [{ name: "Moon Squat" }] }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Moon Squat");
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("rejects an exercise with neither a name nor an ID", async () => {
    const { call } = await connect(tonal(() => undefined));
    const result = await call("create_custom_workout", { title: "X", blocks: [{ exercises: [{ sets: 3 }] }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("name or a movementId");
  });
});

describe("update_custom_workout", () => {
  const WORKOUT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const existing = { id: WORKOUT, title: "Old Title", description: "Keep me", coachId: "coach-1", level: "", assetId: "asset-1" };

  it("replaces the sets in place and keeps the workout's other fields", async () => {
    const { call, requests } = await connect(
      tonal((r) => {
        if (r.path === "/v6/user-workouts" && r.method === "GET") return json([existing]);
        if (r.path === `/v6/user-workouts/${WORKOUT}` && r.method === "GET") return json({ ...existing, sets: [{ movementId: BENCH.id }, { movementId: BENCH.id }] });
        if (r.method === "PUT") return json({ ...existing });
        return undefined;
      }),
    );
    const result = await call("update_custom_workout", { workoutId: WORKOUT, blocks: benchWorkout.blocks });
    expect(result.data).toMatchObject({ workoutId: WORKOUT, title: "Old Title", setCount: 2 });
    const put = requests.find((r) => r.method === "PUT");
    expect(put?.path).toBe(`/v6/user-workouts/${WORKOUT}`);
    expect(put?.body).toMatchObject({ title: "Old Title", description: "Keep me", coachId: "coach-1", assetId: "asset-1" });
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("refuses to edit a workout that is no longer on the account", async () => {
    const { call, requests } = await connect(tonal((r) => (r.path === "/v6/user-workouts" ? json([]) : undefined)));
    const result = await call("update_custom_workout", { workoutId: WORKOUT, blocks: benchWorkout.blocks });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("No custom workout");
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
  });
});

describe("history tools", () => {
  it("pages workout history with Tonal's pg headers", async () => {
    const { call, requests } = await connect(
      tonal((r) =>
        r.path.endsWith("/workout-summaries")
          ? new Response(JSON.stringify([{ id: "a-1", name: "Leg Day", duration: 1800 }]), { headers: { "pg-total": "120" } })
          : undefined,
      ),
    );
    const result = await call("list_workout_history", { limit: 1, offset: 60 });
    expect(result.data).toEqual({ total: 120, workouts: [{ activityId: "a-1", title: "Leg Day", durationMinutes: 30 }] });
    const request = requests.find((r) => r.path.endsWith("/workout-summaries"));
    expect([request?.headers.get("pg-offset"), request?.headers.get("pg-limit")]).toEqual(["60", "1"]);
  });

  it("asks for an exact name instead of guessing which exercise was meant", async () => {
    const { call } = await connect(tonal(() => undefined));
    const result = await call("get_movement_history", { name: "Bench" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"Bench Press"');
  });

  it("reports the change in estimated one-rep max across sessions", async () => {
    const session = (id: string, beginTime: string, oneRepMax: number) => ({
      id,
      workoutId: "w",
      beginTime,
      timezone: "UTC",
      workoutSetActivity: [{ movementId: BENCH.id, blockNumber: 1, setGroup: 1, repetition: 1, repCount: 8, avgWeight: oneRepMax * 0.75, oneRepMax }],
    });
    const { call } = await connect(
      tonal((r) =>
        r.path.endsWith("/workout-activities")
          ? new Response(JSON.stringify(r.headers.get("pg-limit") === "1" ? [{}] : [session("old", "2026-10-01T12:00:00Z", 50), session("new", "2026-11-01T12:00:00Z", 60)]), {
              headers: { "pg-total": "2" },
            })
          : undefined,
      ),
    );
    const result = await call("get_movement_history", { name: "Bench Press" });
    expect(result.data).toMatchObject({
      movement: "Bench Press",
      sessionCount: 2,
      change: { from: "2026-10-01", to: "2026-11-01", estimatedOneRepMaxLbs: 10 },
      best: { date: "2026-11-01", estimatedOneRepMaxLbs: 60 },
    });
  });

  it("compares this week's goal scores with Tonal's target range", async () => {
    const { call } = await connect(
      tonal((r) => {
        if (r.path === "/v6/goal-metrics") return json([{ id: "m-vol", name: "Volume" }]);
        if (r.path === "/v6/goals") return json([{ id: "g", name: "Build Muscle", active: true }]);
        if (r.path.endsWith("/metric-scores")) return json({ "m-vol": [{ weekNumber: 202649, score: 12000.4 }, { weekNumber: 202648, score: 8000 }] });
        if (r.path.endsWith("/target-scores")) return json({ "m-vol": [{ weekNumber: 202649, target: 9000, lowRange: 8000, highRange: 10000 }] });
        return undefined;
      }),
    );
    const result = await call("get_weekly_goals");
    expect(result.data).toEqual({
      goals: ["Build Muscle"],
      week: "2026-W49",
      metrics: [
        {
          metric: "Volume",
          thisWeek: { score: 12000, target: 9000, range: [8000, 10000], status: "above" },
          recentWeeks: [{ week: "2026-W48", score: 8000 }],
        },
      ],
    });
  });
});

describe("errors", () => {
  it("passes the sign-in hint through to the model", async () => {
    const tokens = { ...staticTokens(), getToken: async () => Promise.reject(new TonalAuthError("Not signed in to Tonal. Run login.")) };
    const { call } = await connect(tonal(() => undefined), { readOnly: false }, tokens);
    const result = await call("get_muscle_readiness");
    expect(result).toMatchObject({ isError: true, text: "Not signed in to Tonal. Run login." });
  });

  it("rewords a 404", async () => {
    const { call } = await connect(tonal((r) => (r.path.startsWith("/v6/user-workouts/") ? json({}, 404) : undefined)));
    const result = await call("get_custom_workout", { workoutId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" });
    expect(result.text).toContain("Tonal could not find that item");
  });
});

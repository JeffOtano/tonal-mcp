import { describe, expect, it } from "vitest";
import {
  fetchPage,
  fetchRecentWorkoutActivities,
  isoWeekNumber,
  localDate,
  mondayOf,
  movementSessions,
  performedSets,
  weeklyTotals,
} from "../src/tonal/history.js";
import type { SetActivity, WorkoutActivityDetail } from "../src/tonal/types.js";
import { json, testClient, type RecordedRequest } from "./fixtures.js";

const MOVE = "11111111-1111-1111-1111-111111111111";

/** Serves `count` workouts oldest first, honoring pg-offset and pg-limit like Tonal. */
function workoutList(count: number, totalHeader: string | null = String(count)) {
  const all = Array.from({ length: count }, (_, i) => ({ id: `w-${i}`, beginTime: "2026-01-01T12:00:00Z" }));
  const seen: Array<{ offset: number; limit: number }> = [];
  const responder = (r: RecordedRequest) => {
    const offset = Number(r.headers.get("pg-offset"));
    const limit = Number(r.headers.get("pg-limit"));
    seen.push({ offset, limit });
    return new Response(JSON.stringify(all.slice(offset, offset + limit)), {
      headers: totalHeader === null ? {} : { "pg-total": totalHeader },
    });
  };
  return { responder, seen };
}

describe("paged lists", () => {
  it("ignores a pg-total of 0 sent alongside rows", async () => {
    const { client } = testClient(() => new Response(JSON.stringify([{ id: 1 }]), { headers: { "pg-total": "0" } }));
    await expect(fetchPage(client, "/x", 0, 5)).resolves.toEqual({ items: [{ id: 1 }], total: undefined });
  });

  it("reads the newest workouts from the tail, newest first", async () => {
    const list = workoutList(120);
    const { client } = testClient(list.responder);
    const recent = await fetchRecentWorkoutActivities(client, 3);
    expect(recent.map((w) => w.id)).toEqual(["w-119", "w-118", "w-117"]);
    expect(list.seen).toEqual([{ offset: 0, limit: 1 }, { offset: 117, limit: 3 }]);
  });

  it("walks forward when Tonal sends no usable total", async () => {
    const list = workoutList(120, null);
    const { client } = testClient(list.responder);
    const recent = await fetchRecentWorkoutActivities(client, 2);
    expect(recent.map((w) => w.id)).toEqual(["w-119", "w-118"]);
  });
});

function row(overrides: Partial<SetActivity>): SetActivity {
  return { movementId: MOVE, blockNumber: 1, setGroup: 1, repetition: 1, repCount: 10, avgWeight: 40, maxWeight: 42, oneRepMax: 53, volume: 400, ...overrides };
}

describe("performedSets", () => {
  it("merges the two sides of a single-arm set", () => {
    const sets = performedSets([row({ sideNumber: 0, avgWeight: 20 }), row({ sideNumber: 1, avgWeight: 21, volume: 210 })]);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ reps: 10, avgWeight: 21, volume: 610 });
  });

  it("keeps separate rounds separate", () => {
    expect(performedSets([row({ repetition: 1 }), row({ repetition: 2 })])).toHaveLength(2);
  });
});

describe("movementSessions", () => {
  const activity = (id: string, rows: SetActivity[]): WorkoutActivityDetail => ({
    id,
    workoutId: "x",
    beginTime: "2026-11-10T01:31:28Z",
    timezone: "America/Denver",
    workoutSetActivity: rows,
  });

  it("summarizes working sets in the athlete's local date and skips warm-ups and skipped sets", () => {
    const [session] = movementSessions(
      [
        activity("a-1", [
          row({ repetition: 1, warmUp: true, avgWeight: 20, oneRepMax: 90 }),
          row({ repetition: 2, avgWeight: 45, oneRepMax: 60, eccentric: true }),
          row({ repetition: 3, avgWeight: 47, oneRepMax: 62 }),
          row({ repetition: 4, repCount: 0, avgWeight: 0, oneRepMax: 0 }),
          row({ movementId: "other", avgWeight: 300 }),
        ]),
      ],
      MOVE,
    );
    expect(session).toMatchObject({
      date: "2026-11-09",
      workingSets: 2,
      reps: [10, 10],
      topWeightLbs: 47,
      estimatedOneRepMaxLbs: 62,
      skippedSets: 1,
      modes: ["eccentric"],
    });
  });

  it("leaves out workouts where the movement was never done", () => {
    expect(movementSessions([activity("a-1", [row({ repCount: 0 })]), activity("a-2", [])], MOVE)).toEqual([]);
  });
});

describe("weeks", () => {
  it("groups days into Monday-to-Sunday weeks, newest first", () => {
    const day = (date: string, workouts: number) => ({
      date,
      totalWorkouts: workouts,
      totalDuration: workouts * 1800,
      totalVolume: workouts * 5000,
      totalTimeUnderTension: workouts * 300,
      totalExternalActivities: 0,
    });
    const weeks = weeklyTotals([day("2026-11-30", 1), day("2026-11-29", 1), day("2026-11-23", 2)]);
    expect(weeks.map((w) => [w.weekOf, w.workouts, w.minutes])).toEqual([
      ["2026-11-30", 1, 30],
      ["2026-11-23", 3, 90],
    ]);
  });

  it("numbers weeks the ISO way Tonal does", () => {
    expect(mondayOf("2026-11-29")).toBe("2026-11-23");
    expect(isoWeekNumber("2026-11-09")).toBe(202646);
    expect(isoWeekNumber("2026-11-30")).toBe(202649);
    expect(isoWeekNumber("2025-12-29")).toBe(202601);
    expect(isoWeekNumber("2027-01-01")).toBe(202653);
  });

  it("falls back to the UTC date for an unknown time zone", () => {
    expect(localDate("2026-11-10T01:31:28Z", "Not/AZone")).toBe("2026-11-10");
  });
});


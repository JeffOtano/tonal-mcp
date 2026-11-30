import { describe, expect, it } from "vitest";
import { buildWorkoutSets, computePushDivergence, resolveBlocks } from "../src/tonal/workoutBuilder.js";
import { BENCH, CATALOG, CURL, PLANK, ROW } from "./fixtures.js";

const byId = new Map(CATALOG.map((m) => [m.id, m]));

function resolved(blocks: Parameters<typeof resolveBlocks>[0]) {
  const result = resolveBlocks(blocks, CATALOG);
  if (!result.ok) throw new Error(result.error);
  return result.blocks;
}

describe("resolveBlocks", () => {
  it("trusts an exact name over a movementId copied from another exercise", () => {
    const [block] = resolved([{ exercises: [{ name: "Bench Press", movementId: ROW.id, sets: 3 }] }]);
    expect(block?.exercises[0]?.movementId).toBe(BENCH.id);
  });

  it("accepts a valid movementId on its own", () => {
    const [block] = resolved([{ exercises: [{ movementId: ROW.id, sets: 2 }] }]);
    expect(block?.exercises[0]).toMatchObject({ movementId: ROW.id, name: "Seated Row", reps: 10 });
  });

  it("resolves a shortName alias", () => {
    const [block] = resolved([{ exercises: [{ name: "rdl", sets: 3 }] }]);
    expect(block?.exercises[0]?.name).toBe("Romanian Deadlift");
  });

  it("uses duration for timed movements and reps for counted ones", () => {
    const [block] = resolved([
      { exercises: [{ name: "Pillar Bridge", sets: 2, reps: 12 }, { name: "Seated Row", sets: 2, duration: 40 }] },
    ]);
    expect(block?.exercises[0]).toMatchObject({ duration: 30, reps: undefined });
    expect(block?.exercises[1]).toMatchObject({ reps: 10, duration: undefined });
  });

  it("never substitutes a fuzzy match and lists candidates instead", () => {
    const result = resolveBlocks([{ exercises: [{ name: "Bench", sets: 3 }] }], CATALOG);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('"Bench" is not an exact Tonal movement name');
    expect(result.error).toContain('"Bench Press"');
  });

  it("reports unknown exercises and invented IDs", () => {
    const result = resolveBlocks(
      [{ exercises: [{ name: "Zzyzx Lift", sets: 3 }, { movementId: "00000000-aaaa-bbbb-cccc-000000000000", sets: 3 }] }],
      CATALOG,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("Could not match 2 of 2 exercises");
  });
});

describe("buildWorkoutSets", () => {
  it("alternates exercises round by round in a superset and marks each block start", () => {
    const sets = buildWorkoutSets(
      resolved([
        { exercises: [{ name: "Bench Press", sets: 2 }] },
        { exercises: [{ name: "Seated Row", sets: 2 }, { name: "Pillar Bridge", sets: 1 }] },
      ]),
      byId,
    );
    expect(sets.map((s) => [s.blockNumber, s.movementId, s.round, s.blockStart])).toEqual([
      [1, BENCH.id, 1, true],
      [1, BENCH.id, 2, false],
      [2, ROW.id, 1, true],
      [2, PLANK.id, 1, false],
      [2, ROW.id, 2, false],
    ]);
    expect(sets[4]).toMatchObject({ setGroup: 1, repetition: 2, repetitionTotal: 2 });
  });

  it("doubles per-side reps for alternating movements", () => {
    const [set] = buildWorkoutSets(resolved([{ exercises: [{ name: CURL.name, sets: 1, reps: 6 }] }]), byId);
    expect(set?.prescribedReps).toBe(12);
  });

  it("sends timed sets with a duration and resistance level, never reps", () => {
    const [set] = buildWorkoutSets(resolved([{ exercises: [{ name: PLANK.name, sets: 1, duration: 45 }] }]), byId);
    expect(set).toMatchObject({ prescribedDuration: 45, prescribedResistanceLevel: 5 });
    expect(set?.prescribedReps).toBeUndefined();
  });

  it("passes training modes through and defaults the rest to off", () => {
    const [set] = buildWorkoutSets(
      resolved([{ exercises: [{ name: BENCH.name, sets: 1, spotter: true, eccentric: true }] }]),
      byId,
    );
    expect(set).toMatchObject({ spotter: true, eccentric: true, chains: false, burnout: false, warmUp: false, dropSet: false });
  });
});

describe("computePushDivergence", () => {
  it("is null when Tonal stored what was sent", () => {
    expect(computePushDivergence([{ movementId: "a" }, { movementId: "a" }], [{ movementId: "a" }, { movementId: "a" }])).toBeNull();
  });

  it("reports missing, extra and miscounted movements", () => {
    expect(
      computePushDivergence(
        [{ movementId: "a" }, { movementId: "a" }, { movementId: "b" }],
        [{ movementId: "a" }, { movementId: "c" }],
      ),
    ).toEqual({
      missingMovements: ["b"],
      extraMovements: ["c"],
      setCountMismatches: [{ movementId: "a", intended: 2, stored: 1 }],
    });
  });
});

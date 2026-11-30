import { describe, expect, it } from "vitest";
import { matchesName, MovementCatalog, resolveMovement, scoreNameMatch, searchMovements } from "../src/tonal/movements.js";
import { BENCH, CATALOG, DIP, PLANK, RDL, json, testClient } from "./fixtures.js";

describe("matchesName", () => {
  it("expands abbreviations and spelling variants", () => {
    expect(matchesName(RDL, "romanian deadlift")).toBe(true);
    expect(matchesName(PLANK, "plank")).toBe(true);
    expect(matchesName(BENCH, "deadlift")).toBe(false);
  });

  it("only searches descriptions when asked", () => {
    const withHowTo = { ...BENCH, descriptionHow: "Keep your shoulder blades pinned" };
    expect(matchesName(withHowTo, "shoulder blades")).toBe(false);
    expect(matchesName(withHowTo, "shoulder blades", true)).toBe(true);
  });
});

describe("scoreNameMatch", () => {
  it("ranks the canonical exercise above incidental matches", () => {
    expect(scoreNameMatch(BENCH, "bench press")).toBeGreaterThan(scoreNameMatch(DIP, "bench press"));
    expect(scoreNameMatch(BENCH, "squat")).toBe(0);
  });
});

describe("searchMovements", () => {
  it("filters by muscle group and accessory", () => {
    const withAccessories = CATALOG.map((m) =>
      m.id === BENCH.id ? { ...m, onMachineInfo: { accessory: "Handles" } } : m,
    );
    expect(searchMovements(withAccessories, { muscleGroup: "chest", accessory: "handles" }).map((m) => m.name)).toEqual([
      "Bench Press",
    ]);
    expect(searchMovements(withAccessories, { accessory: "none" }).map((m) => m.name)).not.toContain("Bench Press");
  });

  it("sorts name matches by relevance", () => {
    expect(searchMovements(CATALOG, { name: "bench" }).map((m) => m.name)).toEqual(["Bench Press", "Triceps Bench Dip"]);
  });
});

describe("resolveMovement", () => {
  it("returns every exact duplicate as a candidate", () => {
    const twin = { ...BENCH, id: "77777777-7777-7777-7777-777777777777" };
    expect(resolveMovement({ name: "Bench Press" }, [BENCH, twin])).toMatchObject({ status: "ambiguous" });
  });

  it("is not found without a name or a known ID", () => {
    expect(resolveMovement({}, CATALOG)).toEqual({ status: "not-found" });
  });
});

describe("MovementCatalog", () => {
  it("fetches once for concurrent callers and caches until the TTL passes", async () => {
    let now = 0;
    const { client, requests } = testClient(() => json(CATALOG));
    const catalog = new MovementCatalog(client, () => now);
    await Promise.all([catalog.all(), catalog.all(), catalog.byId()]);
    expect(requests).toHaveLength(1);
    now += 13 * 60 * 60 * 1000;
    await catalog.all();
    expect(requests).toHaveLength(2);
  });

  it("rejects an empty catalog instead of caching it", async () => {
    const { client } = testClient(() => json([]));
    await expect(new MovementCatalog(client).all()).rejects.toThrow("empty movement catalog");
  });
});

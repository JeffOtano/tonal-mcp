import { describe, expect, it } from "vitest";
import { searchLibrary, WorkoutLibrary, type LibraryNames } from "../src/tonal/library.js";
import type { LibraryWorkout } from "../src/tonal/types.js";
import { json, testClient } from "./fixtures.js";

const names: LibraryNames = {
  coaches: new Map([
    ["c-ash", "Ash Wilking"],
    ["c-tim", "Tim Landicho"],
  ]),
  trainingTypes: new Map([
    ["t-strength", "Strength"],
    ["t-mobility", "Mobility"],
  ]),
};

function workout(id: string, overrides: Partial<LibraryWorkout>): LibraryWorkout {
  return { id, title: id, duration: 1800, level: "INTERMEDIATE", targetArea: "UPPER BODY", publishedAt: "2026-01-01", ...overrides };
}

const LIBRARY = [
  workout("arms", { title: "Booked and Busy: Arms", coachId: "c-ash", trainingTypeIds: ["t-strength"], accessories: ["Bench", "Handles"], publishedAt: "2026-03-01" }),
  workout("burnout", { title: "Glutes Burnout", description: "Strong arms too", targetArea: "LOWER BODY", coachId: "c-tim", movementIds: ["rdl"], accessories: ["AnkleStraps"] }),
  workout("stretch", { title: "Easy Stretch", duration: 600, level: "BEGINNER", trainingTypeIds: ["t-mobility"], accessories: [] }),
  workout("arms-old", { title: "Iron Arms", coachId: "c-tim", publishedAt: "2024-01-01", duration: 660 }),
];

const ids = (filters: Parameters<typeof searchLibrary>[2]) => searchLibrary(LIBRARY, names, filters).map((w) => w.id);

describe("searchLibrary", () => {
  it("requires every word and ranks title matches above description matches", () => {
    expect(ids({ query: "arms" })).toEqual(["arms", "arms-old", "burnout"]);
    expect(ids({ query: "arms burnout" })).toEqual(["burnout"]);
  });

  it("lists newest first without a query", () => {
    expect(ids({})[0]).toBe("arms");
    expect(ids({}).at(-1)).toBe("arms-old");
  });

  it("filters by coach, training type, area, level and length", () => {
    expect(ids({ coach: "tim" })).toEqual(["burnout", "arms-old"]);
    expect(ids({ trainingType: "mobility" })).toEqual(["stretch"]);
    expect(ids({ targetArea: "Lower Body" })).toEqual(["burnout"]);
    expect(ids({ level: "Beginner" })).toEqual(["stretch"]);
    expect(ids({ maxMinutes: 12 })).toEqual(["stretch", "arms-old"]);
    expect(ids({ minMinutes: 20 })).toEqual(["arms", "burnout"]);
  });

  it("finds workouts containing a movement", () => {
    expect(ids({ movementId: "rdl" })).toEqual(["burnout"]);
  });

  it("keeps only workouts the athlete's accessories cover", () => {
    expect(ids({ availableAccessories: ["handles", "bench"] })).toEqual(["arms", "stretch", "arms-old"]);
  });
});

describe("WorkoutLibrary", () => {
  it("fetches the library once and drops unpublished workouts", async () => {
    const { client, requests } = testClient(() =>
      json([workout("live", { publishState: "published" }), workout("draft", { publishState: "draft" })]),
    );
    const library = new WorkoutLibrary(client);
    const [first] = await Promise.all([library.workouts(), library.workouts()]);
    expect(first.map((w) => w.id)).toEqual(["live"]);
    expect(requests).toHaveLength(1);
  });

  it("loads coach and training type names separately from the large library", async () => {
    const { client, requests } = testClient((r) =>
      r.path === "/v6/coaches" ? json([{ id: "c-ash", name: "Ash Wilking" }]) : json([{ id: "t-strength", name: "Strength" }]),
    );
    const loaded = await new WorkoutLibrary(client).names();
    expect(loaded.coaches.get("c-ash")).toBe("Ash Wilking");
    expect(requests.map((r) => r.path).sort()).toEqual(["/v6/coaches", "/v6/training-types"]);
  });
});

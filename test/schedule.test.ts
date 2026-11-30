import { describe, expect, it } from "vitest";
import { addDays, isIsoDate, scheduleWorkout, tonalToday, unscheduleWorkout } from "../src/tonal/schedule.js";
import { json, testClient, type RecordedRequest } from "./fixtures.js";

const WORKOUT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const TODAY = "2026-12-01";

type Signup = { id: string; workoutId: string; plannedDate: string };
const signup = (id: string, workoutId: string, date: string): Signup => ({ id, workoutId, plannedDate: `${date}T00:00:00Z` });

/** A fake Tonal calendar: GET lists signups, POST adds one (or fails), DELETE removes one. */
function calendar(initial: Signup[], post: (body: { workoutId: string; plannedDate: string }) => Response | "add" = () => "add") {
  const signups = [...initial];
  let next = 1;
  return (r: RecordedRequest) => {
    if (r.method === "GET" && r.path.endsWith("/workout-signups")) return json(signups);
    if (r.method === "POST" && r.path.includes("/workout-signups?forWorkoutScheduling=true")) {
      const body = r.body as { workoutId: string; plannedDate: string };
      const outcome = post(body);
      if (outcome !== "add") {
        // A failed response may still have saved the signup, like a gateway timeout.
        if (outcome.status === 504) signups.push(signup(`new-${next++}`, body.workoutId, body.plannedDate.slice(0, 10)));
        return outcome;
      }
      const created = signup(`new-${next++}`, body.workoutId, body.plannedDate.slice(0, 10));
      signups.push(created);
      return json(created);
    }
    if (r.method === "DELETE") {
      const id = r.path.split("/").pop();
      signups.splice(signups.findIndex((s) => s.id === id), 1);
      return new Response(null, { status: 204 });
    }
    return json({ unexpected: r.path }, 418);
  };
}

describe("dates", () => {
  it("validates real calendar dates only", () => {
    expect(isIsoDate("2026-02-28")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("12/01/2026")).toBe(false);
  });

  it("takes the later of the local and UTC dates", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "America/Denver";
      // 7pm on Nov 29 in Denver is already Nov 30 in UTC, and Tonal rejects Nov 29.
      expect(tonalToday(new Date("2026-11-30T02:00:00Z"))).toBe("2026-11-30");
      process.env.TZ = "Asia/Tokyo";
      // 5am on Dec 1 in Tokyo is still Nov 30 in UTC.
      expect(tonalToday(new Date("2026-11-30T20:00:00Z"))).toBe("2026-12-01");
    } finally {
      process.env.TZ = original;
    }
  });

  it("adds days across month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("scheduleWorkout", () => {
  it("does nothing when the workout is already on that day", async () => {
    const { client, requests } = testClient(calendar([signup("s-1", WORKOUT, "2026-12-03")]));
    await expect(scheduleWorkout(client, WORKOUT, "2026-12-03", TODAY)).resolves.toMatchObject({
      status: "already_scheduled",
      workoutSignupId: "s-1",
    });
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("posts the signup at midnight UTC and confirms it from the calendar", async () => {
    const { client, requests } = testClient(calendar([signup("s-9", OTHER, "2026-12-03")]));
    await expect(scheduleWorkout(client, WORKOUT, "2026-12-03", TODAY)).resolves.toEqual({
      status: "scheduled",
      workoutId: WORKOUT,
      date: "2026-12-03",
      workoutSignupId: "new-1",
    });
    expect(requests.find((r) => r.method === "POST")?.body).toEqual({ workoutId: WORKOUT, plannedDate: "2026-12-03T00:00:00.000Z" });
  });

  it("allows the same workout on several days and says where else it is", async () => {
    const { client } = testClient(
      calendar([signup("s-1", WORKOUT, "2026-12-05"), signup("s-0", WORKOUT, "2026-11-20")]),
    );
    const result = await scheduleWorkout(client, WORKOUT, "2026-12-03", TODAY);
    expect(result).toMatchObject({ status: "scheduled", alsoScheduledOn: ["2026-12-05"] });
  });

  it("checks the calendar when the POST outcome is unknown, without posting twice", async () => {
    const { client, requests } = testClient(calendar([], () => new Response("gateway timeout", { status: 504 })));
    await expect(scheduleWorkout(client, WORKOUT, "2026-12-03", TODAY)).resolves.toMatchObject({ status: "scheduled" });
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("surfaces a rejected POST", async () => {
    const { client } = testClient(calendar([], () => json({ message: "workout not found" }, 400)));
    await expect(scheduleWorkout(client, WORKOUT, "2026-12-03", TODAY)).rejects.toThrow("HTTP 400");
  });

  it("rejects dates before Tonal's today without calling Tonal", async () => {
    const { client, requests } = testClient(calendar([]));
    await expect(scheduleWorkout(client, WORKOUT, "2026-11-30", TODAY)).rejects.toThrow("cannot be scheduled");
    expect(requests).toHaveLength(0);
  });
});

describe("unscheduleWorkout", () => {
  const scheduled = () => [
    signup("s-1", WORKOUT, "2026-12-03"),
    signup("s-2", WORKOUT, "2026-12-05"),
    signup("s-3", WORKOUT, "2026-11-20"),
    signup("s-4", OTHER, "2026-12-03"),
  ];

  it("clears one day", async () => {
    const { client, requests } = testClient(calendar(scheduled()));
    await expect(unscheduleWorkout(client, WORKOUT, "2026-12-03", TODAY)).resolves.toEqual({
      status: "unscheduled",
      workoutId: WORKOUT,
      removedDates: ["2026-12-03"],
    });
    expect(requests.filter((r) => r.method === "DELETE").map((r) => r.path.split("/").pop())).toEqual(["s-1"]);
  });

  it("clears every upcoming day but leaves past days and other workouts", async () => {
    const { client, requests } = testClient(calendar(scheduled()));
    const result = await unscheduleWorkout(client, WORKOUT, undefined, TODAY);
    expect(result.removedDates).toEqual(["2026-12-03", "2026-12-05"]);
    expect(requests.filter((r) => r.method === "DELETE")).toHaveLength(2);
  });

  it("reports a workout that is not on the calendar", async () => {
    const { client } = testClient(calendar([]));
    await expect(unscheduleWorkout(client, WORKOUT, undefined, TODAY)).resolves.toMatchObject({ status: "not_scheduled" });
  });
});

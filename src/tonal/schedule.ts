import { z } from "zod";
import { isTransient, type TonalClient } from "./client.js";
import type { WorkoutSignup } from "./types.js";

const calendarSchema = z.looseObject({
  dailySchedules: z.array(
    z.looseObject({
      date: z.string(),
      tiles: z.array(
        z.looseObject({
          workoutId: z.string().nullish(),
          workoutSignupId: z.string().trim().min(1).nullish().catch(null),
        }),
      ),
    }),
  ),
});

export type TonalCalendar = z.infer<typeof calendarSchema>;

const signupSchema = z.looseObject({ id: z.string().min(1), workoutId: z.string(), plannedDate: z.string() });
const MAX_SIGNUPS = 500;

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function localIsoDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The first day Tonal's calendar accepts: the later of the local and UTC dates,
 * because Tonal rejects dates before today in UTC.
 */
export function tonalToday(now = new Date()): string {
  const local = localIsoDate(now);
  const utc = now.toISOString().slice(0, 10);
  return local > utc ? local : utc;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Dates before `today` would get HTTP 400, so they are clamped. */
export async function fetchCalendar(
  client: TonalClient,
  startDate: string,
  endDate: string,
  today: string,
): Promise<TonalCalendar> {
  const params = new URLSearchParams({
    upcomingStartDate: startDate < today ? today : startDate,
    upcomingEndDate: endDate < today ? today : endDate,
    includeRecentActivities: "true",
    includeRecommendations: "true",
    includeDailyLift: "true",
  });
  const payload = await client.get<unknown>(await client.userPath(`/calendar?${params}`));
  return calendarSchema.parse(payload);
}

/** Every workout on the athlete's calendar, one row per workout and day. */
export async function listSignups(client: TonalClient): Promise<WorkoutSignup[]> {
  const { data } = await client.request<unknown>(await client.userPath("/workout-signups"), {
    headers: { "pg-offset": "0", "pg-limit": String(MAX_SIGNUPS) },
  });
  return z.array(signupSchema).parse(data).map(({ id, workoutId, plannedDate }) => ({ id, workoutId, plannedDate }));
}

const dayOf = (signup: WorkoutSignup) => signup.plannedDate.slice(0, 10);

export interface ScheduleResult {
  status: "scheduled" | "already_scheduled";
  workoutId: string;
  date: string;
  workoutSignupId: string;
  /** Other upcoming days the same workout is on. */
  alsoScheduledOn?: string[];
}

/**
 * Puts a workout on the Tonal calendar. Checks the calendar first so a repeated call
 * does not double-book, and checks again when the outcome of the POST is unknown.
 */
export async function scheduleWorkout(
  client: TonalClient,
  workoutId: string,
  date: string,
  today: string,
): Promise<ScheduleResult> {
  if (!isIsoDate(date)) throw new Error("date must be a real calendar date in YYYY-MM-DD format.");
  if (date < today) {
    throw new Error(`Tonal's calendar starts at ${today} (it follows UTC dates), so ${date} cannot be scheduled.`);
  }
  const upcoming = async () =>
    (await listSignups(client)).filter((s) => s.workoutId === workoutId && dayOf(s) >= today);
  const result = (signups: WorkoutSignup[], status: ScheduleResult["status"]): ScheduleResult | null => {
    const match = signups.find((s) => dayOf(s) === date);
    if (!match) return null;
    const others = [...new Set(signups.filter((s) => s !== match).map(dayOf))].sort();
    return { status, workoutId, date, workoutSignupId: match.id, ...(others.length ? { alsoScheduledOn: others } : {}) };
  };

  const before = await upcoming();
  const existing = result(before, "already_scheduled");
  if (existing) return existing;

  try {
    await client.post<unknown>(await client.userPath("/workout-signups?forWorkoutScheduling=true"), {
      workoutId,
      plannedDate: `${date}T00:00:00.000Z`,
    });
  } catch (error) {
    if (!isTransient(error)) throw error;
    const landed = result(await upcoming(), "scheduled");
    if (landed) return landed;
    throw error;
  }
  const after = result(await upcoming(), "scheduled");
  if (after) return after;
  throw new Error(`Tonal accepted the request, but ${workoutId} is not on the calendar for ${date}. Check get_calendar before retrying.`);
}

export interface UnscheduleResult {
  status: "unscheduled" | "not_scheduled";
  workoutId: string;
  removedDates: string[];
}

/** Takes a workout off the calendar on `date`, or on every upcoming day when no date is given. */
export async function unscheduleWorkout(
  client: TonalClient,
  workoutId: string,
  date: string | undefined,
  today: string,
): Promise<UnscheduleResult> {
  const matches = (await listSignups(client)).filter(
    (s) => s.workoutId === workoutId && (date ? dayOf(s) === date : dayOf(s) >= today),
  );
  for (const signup of matches) {
    await client.delete(await client.userPath(`/workout-signups/${encodeURIComponent(signup.id)}`));
  }
  return {
    status: matches.length ? "unscheduled" : "not_scheduled",
    workoutId,
    removedDates: [...new Set(matches.map(dayOf))].sort(),
  };
}

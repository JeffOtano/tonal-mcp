import type { TonalClient } from "./client.js";
import { addDays } from "./schedule.js";
import type { DailyMetric, SetActivity, WorkoutActivityDetail } from "./types.js";

const FORWARD_PAGE_SIZE = 50;

/** One page of a list Tonal pages with pg-offset and pg-limit headers. */
export async function fetchPage<T>(
  client: TonalClient,
  path: string,
  offset: number,
  limit: number,
): Promise<{ items: T[]; total?: number }> {
  const { data, headers } = await client.request<T[]>(path, {
    headers: { "pg-offset": String(offset), "pg-limit": String(limit) },
  });
  if (!Array.isArray(data)) throw new Error(`Tonal returned something other than a list for ${path}.`);
  const total = Number(headers.get("pg-total"));
  // Some lists send pg-total: 0 alongside rows, so only a consistent total counts.
  const usable = Number.isSafeInteger(total) && total >= offset + data.length && !(total === 0 && data.length > 0);
  return { items: data, total: usable ? total : undefined };
}

/**
 * The newest `count` Tonal workouts with their set data, newest first. Tonal lists
 * them oldest first, so this reads the tail.
 */
export async function fetchRecentWorkoutActivities(
  client: TonalClient,
  count: number,
): Promise<WorkoutActivityDetail[]> {
  const path = await client.userPath("/workout-activities");
  const first = await fetchPage<WorkoutActivityDetail>(client, path, 0, 1);
  if (first.total !== undefined) {
    const { items } = await fetchPage<WorkoutActivityDetail>(client, path, Math.max(0, first.total - count), count);
    return items.slice(-count).reverse();
  }
  let tail: WorkoutActivityDetail[] = [];
  for (let offset = 0; ; offset += FORWARD_PAGE_SIZE) {
    const { items } = await fetchPage<WorkoutActivityDetail>(client, path, offset, FORWARD_PAGE_SIZE);
    tail = [...tail, ...items].slice(-count);
    if (items.length < FORWARD_PAGE_SIZE) return tail.reverse();
  }
}

/** One set as the athlete did it. Single-arm movements log a row per side; those merge into one set. */
export interface PerformedSet {
  reps: number;
  avgWeight?: number;
  maxWeight?: number;
  oneRepMax?: number;
  volume: number;
  warmUp: boolean;
  spotter: boolean;
  eccentric: boolean;
  chains: boolean;
}

export function performedSets(rows: SetActivity[]): PerformedSet[] {
  const sets = new Map<string, PerformedSet>();
  rows.forEach((row, index) => {
    const key =
      row.blockNumber === undefined || row.repetition === undefined
        ? `row-${index}`
        : `${row.blockNumber}:${row.setGroup ?? 0}:${row.repetition}`;
    const existing = sets.get(key);
    const reps = row.repCount ?? 0;
    sets.set(key, {
      reps: Math.max(existing?.reps ?? 0, reps),
      avgWeight: maxDefined(existing?.avgWeight, positive(row.avgWeight)),
      maxWeight: maxDefined(existing?.maxWeight, positive(row.maxWeight)),
      oneRepMax: maxDefined(existing?.oneRepMax, positive(row.oneRepMax)),
      volume: (existing?.volume ?? 0) + (row.volume ?? 0),
      warmUp: (existing?.warmUp ?? false) || row.warmUp === true,
      spotter: (existing?.spotter ?? false) || row.spotter === true,
      eccentric: (existing?.eccentric ?? false) || row.eccentric === true,
      chains: (existing?.chains ?? false) || row.chains === true,
    });
  });
  return [...sets.values()];
}

export interface MovementSession {
  activityId: string;
  date: string;
  workingSets: number;
  reps: number[];
  topWeightLbs?: number;
  maxWeightLbs?: number;
  estimatedOneRepMaxLbs?: number;
  volumeLbs: number;
  skippedSets?: number;
  modes?: string[];
}

/** How one movement went in each workout, newest first. Warm-ups and skipped sets are left out of the numbers. */
export function movementSessions(activities: WorkoutActivityDetail[], movementId: string): MovementSession[] {
  return activities.flatMap((activity): MovementSession[] => {
    const sets = performedSets((activity.workoutSetActivity ?? []).filter((s) => s.movementId === movementId));
    const working = sets.filter((s) => !s.warmUp && s.reps > 0);
    if (working.length === 0) return [];
    const skipped = sets.filter((s) => !s.warmUp && s.reps === 0).length;
    const modes = (["spotter", "eccentric", "chains"] as const).filter((mode) => working.some((s) => s[mode]));
    return [
      {
        activityId: activity.id,
        date: localDate(activity.beginTime, activity.timezone),
        workingSets: working.length,
        reps: working.map((s) => s.reps),
        topWeightLbs: round1(maxDefined(...working.map((s) => s.avgWeight))),
        maxWeightLbs: round1(maxDefined(...working.map((s) => s.maxWeight))),
        estimatedOneRepMaxLbs: round1(maxDefined(...working.map((s) => s.oneRepMax))),
        volumeLbs: Math.round(sets.reduce((n, s) => n + s.volume, 0)),
        ...(skipped ? { skippedSets: skipped } : {}),
        ...(modes.length ? { modes } : {}),
      },
    ];
  });
}

export interface WeekTotals {
  weekOf: string;
  workouts: number;
  minutes: number;
  volumeLbs: number;
  timeUnderTensionMinutes: number;
  otherActivities: number;
}

/** Daily metrics folded into Monday-to-Sunday weeks, newest first. */
export function weeklyTotals(days: DailyMetric[]): WeekTotals[] {
  const weeks = new Map<string, WeekTotals>();
  for (const day of days) {
    const weekOf = mondayOf(day.date);
    const week = weeks.get(weekOf) ?? {
      weekOf,
      workouts: 0,
      minutes: 0,
      volumeLbs: 0,
      timeUnderTensionMinutes: 0,
      otherActivities: 0,
    };
    week.workouts += day.totalWorkouts ?? 0;
    week.minutes += (day.totalDuration ?? 0) / 60;
    week.volumeLbs += day.totalVolume ?? 0;
    week.timeUnderTensionMinutes += (day.totalTimeUnderTension ?? 0) / 60;
    week.otherActivities += day.totalExternalActivities ?? 0;
    weeks.set(weekOf, week);
  }
  return [...weeks.values()]
    .map((w) => ({ ...w, minutes: Math.round(w.minutes), timeUnderTensionMinutes: Math.round(w.timeUnderTensionMinutes) }))
    .sort((a, b) => b.weekOf.localeCompare(a.weekOf));
}

export function mondayOf(date: string): string {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, -weekday);
}

/** ISO 8601 week as YYYYWW, the week numbering Tonal's goal scores use. */
export function isoWeekNumber(date: string): number {
  const thursday = new Date(`${addDays(mondayOf(date), 3)}T00:00:00Z`);
  const year = thursday.getUTCFullYear();
  const firstThursday = new Date(`${addDays(mondayOf(`${year}-01-04`), 3)}T00:00:00Z`);
  const week = 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return year * 100 + week;
}

/** YYYY-MM-DD of an instant in the workout's own time zone. */
export function localDate(instant: string, timeZone?: string): string {
  const parsed = new Date(instant);
  if (Number.isNaN(parsed.getTime())) return instant.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

function positive(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function maxDefined(...values: Array<number | undefined>): number | undefined {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length ? Math.max(...defined) : undefined;
}

function round1(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value * 10) / 10;
}

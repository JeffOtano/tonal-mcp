import type { TonalClient } from "./client.js";
import type { Coach, LibraryWorkout, TrainingType } from "./types.js";

const TTL_MS = 12 * 60 * 60 * 1000;

export interface LibraryNames {
  coaches: Map<string, string>;
  trainingTypes: Map<string, string>;
}

/**
 * Tonal's guided-workout library (about 5 MB, 3,000+ workouts) plus coach and training
 * type names. Each is fetched on first use and kept in memory.
 */
export class WorkoutLibrary {
  private readonly workoutsCache: Cached<LibraryWorkout[]>;
  private readonly namesCache: Cached<LibraryNames>;

  constructor(client: TonalClient, now: () => number = Date.now) {
    this.workoutsCache = new Cached(now, async () => {
      const workouts = await client.get<LibraryWorkout[]>("/v6/workouts");
      if (!Array.isArray(workouts) || workouts.length === 0) throw new Error("Tonal returned an empty workout library.");
      return workouts.filter((w) => w.publishState === undefined || w.publishState === "published").map(slim);
    });
    this.namesCache = new Cached(now, async () => {
      const [coaches, trainingTypes] = await Promise.all([
        client.get<Coach[]>("/v6/coaches"),
        client.get<TrainingType[]>("/v6/training-types"),
      ]);
      return {
        coaches: new Map(coaches.map((c) => [c.id, c.name])),
        trainingTypes: new Map(trainingTypes.map((t) => [t.id, t.name])),
      };
    });
  }

  workouts(): Promise<LibraryWorkout[]> {
    return this.workoutsCache.get();
  }

  names(): Promise<LibraryNames> {
    return this.namesCache.get();
  }
}

class Cached<T> {
  private value: { data: T; at: number } | null = null;
  private inflight: Promise<T> | null = null;

  constructor(
    private readonly now: () => number,
    private readonly load: () => Promise<T>,
  ) {}

  get(): Promise<T> {
    if (this.value && this.now() - this.value.at < TTL_MS) return Promise.resolve(this.value.data);
    this.inflight ??= this.load()
      .then((data) => {
        this.value = { data, at: this.now() };
        return data;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}

/** Keeps only what search and results use, to hold less in memory. */
function slim(w: LibraryWorkout): LibraryWorkout {
  return {
    id: w.id,
    title: w.title,
    shortDescription: w.shortDescription,
    description: w.description,
    coachId: w.coachId,
    duration: w.duration,
    publishedAt: w.publishedAt,
    programId: w.programId,
    level: w.level,
    targetArea: w.targetArea,
    trainingTypeIds: w.trainingTypeIds,
    primaryTrainingTypeName: w.primaryTrainingTypeName,
    movementIds: w.movementIds,
    accessories: w.accessories,
  };
}

export interface LibraryFilters {
  query?: string;
  coach?: string;
  trainingType?: string;
  targetArea?: string;
  level?: string;
  minMinutes?: number;
  maxMinutes?: number;
  movementId?: string;
  /** Only workouts that need nothing outside this list. */
  availableAccessories?: string[];
}

/** Every query word must appear in the title or description; title hits rank higher. Otherwise newest first. */
export function searchLibrary(workouts: LibraryWorkout[], names: LibraryNames, filters: LibraryFilters): LibraryWorkout[] {
  const words = normalize(filters.query ?? "").split(" ").filter((w) => w.length > 1);
  const coach = filters.coach?.trim().toLowerCase();
  const type = filters.trainingType?.trim().toLowerCase();
  const area = filters.targetArea?.trim().toLowerCase();
  const level = filters.level?.trim().toLowerCase();
  const available = filters.availableAccessories && new Set(filters.availableAccessories.map((a) => a.trim().toLowerCase()));

  const scored: Array<{ workout: LibraryWorkout; score: number }> = [];
  for (const w of workouts) {
    const minutes = (w.duration ?? 0) / 60;
    if (filters.minMinutes !== undefined && minutes < filters.minMinutes) continue;
    if (filters.maxMinutes !== undefined && minutes > filters.maxMinutes) continue;
    if (level && w.level?.toLowerCase() !== level) continue;
    if (area && !(w.targetArea ?? "").toLowerCase().includes(area)) continue;
    if (filters.movementId && !(w.movementIds ?? []).includes(filters.movementId)) continue;
    if (available && !(w.accessories ?? []).every((a) => available.has(a.toLowerCase()))) continue;
    if (coach && !(names.coaches.get(w.coachId ?? "") ?? "").toLowerCase().includes(coach)) continue;
    if (type && !trainingTypeNames(w, names).some((n) => n.toLowerCase() === type)) continue;

    let score = 0;
    if (words.length) {
      const title = ` ${normalize(w.title)} `;
      const body = ` ${normalize(`${w.shortDescription ?? ""} ${w.description ?? ""}`)} `;
      let matchedAll = true;
      for (const word of words) {
        if (title.includes(` ${word}`)) score += 3;
        else if (body.includes(` ${word}`)) score += 1;
        else matchedAll = false;
      }
      if (!matchedAll) continue;
    }
    scored.push({ workout: w, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || (b.workout.publishedAt ?? "").localeCompare(a.workout.publishedAt ?? ""))
    .map((s) => s.workout);
}

export function trainingTypeNames(w: LibraryWorkout, names: LibraryNames): string[] {
  const fromIds = (w.trainingTypeIds ?? []).map((id) => names.trainingTypes.get(id)).filter((n): n is string => !!n);
  return [...new Set([...(w.primaryTrainingTypeName ? [w.primaryTrainingTypeName] : []), ...fromIds])];
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

import type { TonalClient } from "./client.js";
import type { Movement } from "./types.js";

const CATALOG_TTL_MS = 12 * 60 * 60 * 1000;

/** Tonal's movement library, fetched once and kept in memory. */
export class MovementCatalog {
  private cached: { movements: Movement[]; byId: Map<string, Movement>; fetchedAt: number } | null =
    null;
  private inflight: Promise<Movement[]> | null = null;

  constructor(
    private readonly client: TonalClient,
    private readonly now: () => number = Date.now,
  ) {}

  async all(): Promise<Movement[]> {
    if (this.cached && this.now() - this.cached.fetchedAt < CATALOG_TTL_MS) {
      return this.cached.movements;
    }
    this.inflight ??= this.client
      .get<Movement[]>("/v6/movements")
      .then((movements) => {
        if (!Array.isArray(movements) || movements.length === 0) {
          throw new Error("Tonal returned an empty movement catalog.");
        }
        this.cached = {
          movements,
          byId: new Map(movements.map((m) => [m.id, m])),
          fetchedAt: this.now(),
        };
        return movements;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  async byId(): Promise<Map<string, Movement>> {
    await this.all();
    return this.cached?.byId ?? new Map();
  }
}

/** Spelling variants and common abbreviations, so "RDL" finds "Romanian Deadlift". */
const ALIAS_GROUPS: string[][] = [
  ["pullup", "pull-up", "pull up"],
  ["pushup", "push-up", "push up"],
  ["lat pulldown", "lat pull-down", "lat pull down"],
  ["tricep", "triceps"],
  ["bicep", "biceps"],
  ["fly", "flye"],
  ["ohp", "overhead press"],
  ["sldl", "stiff leg deadlift", "stiff-leg deadlift"],
  ["db", "dumbbell"],
  ["bb", "barbell"],
  ["lat raise", "lateral raise"],
  ["side raise", "lateral raise"],
  ["face pull", "standing face pull"],
  ["rear delt fly", "reverse fly"],
  ["rear delt raise", "reverse fly"],
  ["bent over fly", "reverse fly"],
  ["bent over raise", "reverse fly"],
  ["lying tricep extension", "skull crusher"],
  ["french press", "overhead triceps extension"],
  ["cable crunch", "seated cable crunch"],
  ["cable curl", "biceps curl"],
  ["chest fly", "bench chest fly", "middle chest fly", "incline chest fly", "decline chest fly"],
  ["cable fly", "bench chest fly"],
  ["hip thrust", "barbell hip thrust", "resisted glute bridge"],
  ["glute bridge", "resisted glute bridge", "elevated glute bridge", "barbell lying glute bridge"],
  ["deadlift", "neutral grip deadlift", "barbell deadlift", "suitcase deadlift"],
  ["rdl", "romanian deadlift", "barbell rdl", "single leg rdl"],
  ["squat", "goblet squat", "barbell front squat", "racked squat", "bodyweight squat"],
  ["lunge", "goblet reverse lunge", "racked reverse lunge", "resisted alternating lunge"],
  ["row", "bent over row", "seated row", "standing single arm row"],
  ["press", "bench press", "standing chest press", "standing overhead press"],
  ["curl", "biceps curl", "hammer curl", "barbell biceps curl"],
  ["extension", "triceps extension", "overhead triceps extension", "reverse grip triceps extension"],
  ["pulldown", "neutral lat pulldown", "seated lat pulldown", "straight arm pulldown"],
  ["shoulder press", "standing overhead press", "seated overhead press"],
  ["military press", "standing barbell overhead press"],
  ["sumo deadlift", "barbell sumo deadlift"],
  ["calf raise", "resisted calf raise", "bent knee calf raise"],
  ["leg extension", "standing leg extension"],
  ["hamstring curl", "prone bench hamstring curl", "standing single leg hamstring curl"],
  ["leg curl", "prone bench hamstring curl"],
  ["hip abduction", "standing hip abduction"],
  ["donkey kick", "standing donkey kick", "quadruped donkey kick"],
  ["plank", "pillar bridge", "incline pillar bridge"],
  ["crunch", "pullover crunch", "seated cable crunch"],
  ["kickback", "triceps kickback", "standing diagonal glute kickback"],
];

const ALIAS_LOOKUP: ReadonlyMap<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const group of ALIAS_GROUPS) {
    for (const term of group) {
      map.set(term, [...(map.get(term) ?? []), ...group.filter((t) => t !== term)]);
    }
  }
  return map;
})();

export interface SearchableMovement {
  name: string;
  shortName: string;
  descriptionHow?: string;
  descriptionWhy?: string;
}

/**
 * True when the movement's name or shortName matches the query, a word of it, or an
 * alias. With `includeDescriptions`, the how/why text also counts (more false positives).
 */
export function matchesName(
  movement: SearchableMovement,
  query: string,
  includeDescriptions = false,
): boolean {
  const q = query.toLowerCase().trim();
  if (!q) return true;
  const fields = [movement.name.toLowerCase(), movement.shortName.toLowerCase()];
  if (includeDescriptions) {
    fields.push(movement.descriptionHow?.toLowerCase() ?? "", movement.descriptionWhy?.toLowerCase() ?? "");
  }
  if (fields.some((f) => f.includes(q))) return true;

  const queryWords = q.split(/[\s-]+/).filter((w) => w.length >= 3);
  if (queryWords.some((w) => fields.some((f) => f.includes(w)))) return true;

  for (const term of [q, ...queryWords, ...subphrases(queryWords)]) {
    if (ALIAS_LOOKUP.get(term)?.some((a) => fields.some((f) => f.includes(a)))) return true;
  }
  return false;
}

const SCORE_EXACT = 100;
const SCORE_PREFIX = 80;
const SCORE_CONTAINED_PHRASE = 70;
const SCORE_ALL_WORDS = 50;
const SCORE_PARTIAL_BASE = 30;
const SCORE_PARTIAL_SPAN = 15;
const SCORE_SUBSTRING_FALLBACK = 10;
const TIEBREAK_MAX_WORDS = 10;
const TIEBREAK_WORD_PENALTY = 0.1;

/**
 * How well a movement's name matches a query, so "Bench Press" outranks
 * "Triceps Bench Dip". 0 means no name match; ties favor shorter names.
 */
export function scoreNameMatch(movement: SearchableMovement, query: string): number {
  const q = normalize(query);
  if (!q) return 0;
  const name = normalize(movement.name);
  const phrases = new Set([q, ...(ALIAS_LOOKUP.get(q) ?? []).map(normalize)]);
  const queryWords = q.split(" ").filter(Boolean);

  let best = 0;
  for (const field of [name, normalize(movement.shortName)]) {
    if (field) best = Math.max(best, scoreField(field, [...phrases], queryWords));
  }
  if (best <= 0) return 0;
  const nameWords = name.split(" ").filter(Boolean).length;
  return best - Math.min(nameWords, TIEBREAK_MAX_WORDS) * TIEBREAK_WORD_PENALTY;
}

function scoreField(field: string, phrases: string[], queryWords: string[]): number {
  if (phrases.some((p) => field === p)) return SCORE_EXACT;
  if (phrases.some((p) => field.startsWith(`${p} `))) return SCORE_PREFIX;
  if (phrases.some((p) => ` ${field} `.includes(` ${p} `))) return SCORE_CONTAINED_PHRASE;

  const fieldWords = new Set(field.split(" "));
  const matched = queryWords.filter((w) => fieldWords.has(w) || aliasWordMatches(w, fieldWords)).length;
  if (queryWords.length > 0 && matched === queryWords.length) return SCORE_ALL_WORDS;
  if (matched > 0) return SCORE_PARTIAL_BASE + SCORE_PARTIAL_SPAN * (matched / queryWords.length);
  if (queryWords.some((w) => w.length >= 3 && field.includes(w))) return SCORE_SUBSTRING_FALLBACK;
  return 0;
}

function aliasWordMatches(word: string, fieldWords: Set<string>): boolean {
  return (ALIAS_LOOKUP.get(word) ?? []).some((alias) =>
    normalize(alias)
      .split(" ")
      .every((part) => fieldWords.has(part)),
  );
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** ["rear", "delt", "fly"] → ["rear delt", "delt fly", "rear delt fly"] */
function subphrases(words: string[]): string[] {
  const phrases: string[] = [];
  for (let len = 2; len <= words.length; len++) {
    for (let start = 0; start + len <= words.length; start++) {
      phrases.push(words.slice(start, start + len).join(" "));
    }
  }
  return phrases;
}

export interface MovementFilters {
  name?: string;
  muscleGroup?: string;
  accessory?: string;
  includeDescriptions?: boolean;
}

export function searchMovements(catalog: Movement[], filters: MovementFilters): Movement[] {
  const name = filters.name?.trim();
  const muscle = filters.muscleGroup?.trim().toLowerCase();
  const accessory = filters.accessory?.trim().toLowerCase();
  const matches = catalog.filter(
    (m) =>
      (!name || matchesName(m, name, filters.includeDescriptions)) &&
      (!muscle || m.muscleGroups.some((g) => g.toLowerCase().includes(muscle))) &&
      (!accessory || (m.onMachineInfo?.accessory ?? "None").toLowerCase().includes(accessory)),
  );
  if (name) matches.sort((a, b) => scoreNameMatch(b, name) - scoreNameMatch(a, name));
  return matches;
}

export interface MovementRef {
  movementId?: string;
  name?: string;
}

export type ResolveOutcome =
  | { status: "resolved"; movementId: string }
  | { status: "not-found" }
  | { status: "ambiguous"; candidates: Array<{ movementId: string; name: string }> };

const MAX_CANDIDATES = 5;

/**
 * Turns a model-supplied exercise into a real catalog ID. Models invent plausible
 * UUIDs and copy IDs from the wrong exercise, so an exact name wins over a supplied
 * ID. Fuzzy matches are never substituted; they come back as candidates.
 */
export function resolveMovement(ref: MovementRef, catalog: Movement[]): ResolveOutcome {
  const name = ref.name?.trim();
  const lower = name?.toLowerCase();

  if (lower) {
    const exact = catalog.filter((m) => m.name.toLowerCase() === lower);
    if (exact.length === 1 && exact[0]) return { status: "resolved", movementId: exact[0].id };
    if (exact.length > 1) return { status: "ambiguous", candidates: toCandidates(exact) };
  }

  if (ref.movementId && catalog.some((m) => m.id === ref.movementId)) {
    return { status: "resolved", movementId: ref.movementId };
  }
  if (!name || !lower) return { status: "not-found" };

  const shortExact = catalog.filter((m) => m.shortName.toLowerCase() === lower);
  if (shortExact.length === 1 && shortExact[0]) return { status: "resolved", movementId: shortExact[0].id };
  if (shortExact.length > 1) return { status: "ambiguous", candidates: toCandidates(shortExact) };

  const fuzzy = catalog
    .filter((m) => matchesName(m, name))
    .sort((a, b) => scoreNameMatch(b, name) - scoreNameMatch(a, name));
  return fuzzy.length === 0
    ? { status: "not-found" }
    : { status: "ambiguous", candidates: toCandidates(fuzzy) };
}

function toCandidates(movements: Movement[]): Array<{ movementId: string; name: string }> {
  return movements.slice(0, MAX_CANDIDATES).map((m) => ({ movementId: m.id, name: m.name }));
}

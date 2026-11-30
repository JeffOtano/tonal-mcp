import { resolveMovement } from "./movements.js";
import type { Movement, StoredWorkoutSet, WorkoutSetInput } from "./types.js";

export const DEFAULT_REPS = 10;
export const DEFAULT_DURATION_SECONDS = 30;
const DURATION_RESISTANCE_LEVEL = 5;

export interface ExerciseInput {
  name?: string;
  movementId?: string;
  sets: number;
  reps?: number;
  duration?: number;
  spotter?: boolean;
  eccentric?: boolean;
  chains?: boolean;
  burnout?: boolean;
  dropSet?: boolean;
  warmUp?: boolean;
}

export interface BlockInput {
  exercises: ExerciseInput[];
}

export interface ResolvedExercise extends Omit<ExerciseInput, "name" | "movementId"> {
  movementId: string;
  name: string;
}

export interface ResolvedBlock {
  exercises: ResolvedExercise[];
}

export type ResolveBlocksResult = { ok: true; blocks: ResolvedBlock[] } | { ok: false; error: string };

/**
 * Maps every exercise to a real catalog movement and uses reps or duration to match
 * how Tonal counts that movement. Fails with a list the model can act on.
 */
export function resolveBlocks(blocks: BlockInput[], catalog: Movement[]): ResolveBlocksResult {
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const problems: string[] = [];
  const resolved: ResolvedBlock[] = blocks.map((block) => ({
    exercises: block.exercises.flatMap((exercise): ResolvedExercise[] => {
      const outcome = resolveMovement(exercise, catalog);
      const label = exercise.name ?? exercise.movementId ?? "(unnamed exercise)";
      if (outcome.status === "not-found") {
        problems.push(`"${label}" is not in Tonal's catalog. Use a name returned by search_movements.`);
        return [];
      }
      if (outcome.status === "ambiguous") {
        const options = outcome.candidates.map((c) => `"${c.name}"`).join(", ");
        problems.push(`"${label}" is not an exact Tonal movement name. Closest: ${options}. Use one of these names.`);
        return [];
      }
      const movement = byId.get(outcome.movementId);
      const { name: _name, movementId: _id, ...targets } = exercise;
      const isTimed = movement ? !movement.countReps : false;
      return [
        {
          ...targets,
          movementId: outcome.movementId,
          name: movement?.name ?? label,
          reps: isTimed ? undefined : (exercise.reps ?? DEFAULT_REPS),
          duration: isTimed ? (exercise.duration ?? DEFAULT_DURATION_SECONDS) : undefined,
        },
      ];
    }),
  }));

  if (problems.length > 0) {
    const total = blocks.reduce((n, b) => n + b.exercises.length, 0);
    return {
      ok: false,
      error: `Could not match ${problems.length} of ${total} exercises to Tonal movements:\n- ${problems.join("\n- ")}`,
    };
  }
  return { ok: true, blocks: resolved };
}

/**
 * Expands blocks into Tonal's one-row-per-set payload. Exercises in a block
 * alternate round by round, which is how Tonal runs supersets and circuits.
 */
export function buildWorkoutSets(blocks: ResolvedBlock[], byId: Map<string, Movement>): WorkoutSetInput[] {
  return blocks.flatMap((block, blockIndex) => {
    const rows: WorkoutSetInput[] = [];
    const rounds = Math.max(0, ...block.exercises.map((e) => e.sets));
    for (let round = 1; round <= rounds; round++) {
      block.exercises.forEach((exercise, exerciseIndex) => {
        if (round > exercise.sets) return;
        rows.push(buildSet(exercise, byId.get(exercise.movementId), {
          blockNumber: blockIndex + 1,
          setGroup: exerciseIndex + 1,
          round,
          blockStart: rows.length === 0,
        }));
      });
    }
    return rows;
  });
}

function buildSet(
  exercise: ResolvedExercise,
  movement: Movement | undefined,
  position: { blockNumber: number; setGroup: number; round: number; blockStart: boolean },
): WorkoutSetInput {
  const set: WorkoutSetInput = {
    movementId: exercise.movementId,
    ...position,
    repetition: position.round,
    repetitionTotal: exercise.sets,
    burnout: exercise.burnout ?? false,
    spotter: exercise.spotter ?? false,
    eccentric: exercise.eccentric ?? false,
    chains: exercise.chains ?? false,
    flex: false,
    warmUp: exercise.warmUp ?? false,
    dropSet: exercise.dropSet ?? false,
    weightPercentage: 100,
    description: "",
  };
  if (movement && !movement.countReps) {
    set.prescribedDuration = positiveOr(exercise.duration, DEFAULT_DURATION_SECONDS);
    set.prescribedResistanceLevel = DURATION_RESISTANCE_LEVEL;
  } else {
    // Tonal counts both sides of an alternating movement; callers give reps per side.
    const reps = positiveOr(exercise.reps, DEFAULT_REPS);
    set.prescribedReps = movement?.isAlternating ? reps * 2 : reps;
  }
  return set;
}

/** Tonal rejects zero or negative targets with HTTP 400. */
function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export interface PushDivergence {
  missingMovements: string[];
  extraMovements: string[];
  setCountMismatches: Array<{ movementId: string; intended: number; stored: number }>;
}

/** Compares what was sent with what Tonal stored. Null means they match. */
export function computePushDivergence(
  sent: Array<{ movementId: string }>,
  stored: StoredWorkoutSet[],
): PushDivergence | null {
  const intended = countBy(sent);
  const actual = countBy(stored);
  const divergence: PushDivergence = { missingMovements: [], extraMovements: [], setCountMismatches: [] };
  for (const [movementId, count] of intended) {
    const storedCount = actual.get(movementId) ?? 0;
    if (storedCount === 0) divergence.missingMovements.push(movementId);
    else if (storedCount !== count) {
      divergence.setCountMismatches.push({ movementId, intended: count, stored: storedCount });
    }
  }
  for (const movementId of actual.keys()) {
    if (!intended.has(movementId)) divergence.extraMovements.push(movementId);
  }
  const matches =
    divergence.missingMovements.length === 0 &&
    divergence.extraMovements.length === 0 &&
    divergence.setCountMismatches.length === 0;
  return matches ? null : divergence;
}

function countBy(rows: Array<{ movementId: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { movementId } of rows) counts.set(movementId, (counts.get(movementId) ?? 0) + 1);
  return counts;
}

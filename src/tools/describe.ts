import type { Movement, StoredWorkoutSet } from "../tonal/types.js";

export function describeMovement(m: Movement) {
  const info = m.onMachineInfo;
  return {
    movementId: m.id,
    name: m.name,
    muscleGroups: m.muscleGroups,
    countedIn: m.countReps ? "reps" : "seconds",
    ...(m.isAlternating && m.countReps ? { alternating: "reps are per side" } : {}),
    accessory: info?.accessory ?? "None",
    skillLevel: m.skillLevel,
    ...(info
      ? {
          modes: {
            spotter: !info.spotterDisabled,
            eccentric: !info.eccentricDisabled,
            chains: !info.chainsDisabled,
            burnout: !info.burnoutDisabled,
          },
        }
      : {}),
  };
}

interface StoredExercise {
  name: string;
  sets: number;
  reps?: number;
  repsPerSide?: number;
  seconds?: number;
  spotter?: true;
  eccentric?: true;
  warmUpSets?: number;
}

/** Folds Tonal's one-row-per-set list back into blocks, in the same terms create takes. */
export function describeStoredBlocks(sets: StoredWorkoutSet[], byId: Map<string, Movement>) {
  const blocks = new Map<number, Map<string, StoredExercise>>();
  for (const set of sets) {
    const blockNumber = set.blockNumber ?? 1;
    const exercises = blocks.get(blockNumber) ?? new Map<string, StoredExercise>();
    blocks.set(blockNumber, exercises);
    const movement = byId.get(set.movementId);
    const alternating = movement?.isAlternating && set.prescribedReps !== undefined;
    const entry = exercises.get(set.movementId) ?? {
      name: movement?.name ?? set.movementId,
      sets: 0,
      ...(alternating ? { repsPerSide: (set.prescribedReps ?? 0) / 2 } : { reps: set.prescribedReps }),
      seconds: set.prescribedDuration,
    };
    entry.sets += 1;
    if (set.spotter) entry.spotter = true;
    if (set.eccentric) entry.eccentric = true;
    if (set.warmUp) entry.warmUpSets = (entry.warmUpSets ?? 0) + 1;
    exercises.set(set.movementId, entry);
  }
  return [...blocks]
    .sort(([a], [b]) => a - b)
    .map(([block, exercises]) => ({ block, exercises: [...exercises.values()] }));
}

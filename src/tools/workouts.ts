import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isTransient } from "../tonal/client.js";
import { fetchPage } from "../tonal/history.js";
import { searchMovements } from "../tonal/movements.js";
import type { Movement, UserWorkout, WorkoutEstimate, WorkoutSetInput } from "../tonal/types.js";
import {
  buildWorkoutSets,
  computePushDivergence,
  resolveBlocks,
  type BlockInput,
  type ResolvedBlock,
} from "../tonal/workoutBuilder.js";
import { describeMovement, describeStoredBlocks } from "./describe.js";
import { handle, minutes, READ_ONLY, tonalId, type ToolContext } from "./shared.js";

/** Clock skew allowance when looking for a workout a timed-out create may have saved. */
const RECONCILE_WINDOW_MS = 2 * 60 * 1000;
const MAX_CUSTOM_WORKOUTS = 500;
const NO_COACH = "00000000-0000-0000-0000-000000000000";

const exerciseSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Exact movement name from search_movements, e.g. "Bench Press". Preferred over movementId.'),
    movementId: tonalId("movementId from search_movements. Optional when name is given.").optional(),
    sets: z.number().int().min(1).max(10).default(3),
    reps: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Reps per set for rep-counted movements; per side for alternating ones. Default 10."),
    duration: z
      .number()
      .int()
      .min(5)
      .max(600)
      .optional()
      .describe("Seconds per set for duration movements. Default 30. Ignored for rep-counted movements."),
    warmUp: z.boolean().optional().describe("Lighter warm-up sets."),
    spotter: z.boolean().optional().describe("Tonal's spotter mode, which eases resistance when you stall."),
    eccentric: z.boolean().optional().describe("Extra resistance on the lowering phase."),
    chains: z.boolean().optional().describe("Resistance that rises through the lift."),
    burnout: z.boolean().optional().describe("Final set to failure."),
    dropSet: z.boolean().optional().describe("Weight drops for follow-on reps."),
  })
  .refine((e) => e.name !== undefined || e.movementId !== undefined, {
    message: "Give each exercise a name or a movementId",
  });

const blocksSchema = z
  .array(
    z.object({
      exercises: z
        .array(exerciseSchema)
        .min(1)
        .max(6)
        .describe("One exercise for straight sets; two or more alternate round by round as a superset or circuit."),
    }),
  )
  .min(1)
  .max(15)
  .describe("Blocks in the order they are performed.");

export function registerWorkoutTools(
  server: McpServer,
  { client, catalog }: ToolContext,
  { readOnly }: { readOnly: boolean },
): void {
  async function listCustomWorkouts(): Promise<UserWorkout[]> {
    return (await fetchPage<UserWorkout>(client, "/v6/user-workouts", 0, MAX_CUSTOM_WORKOUTS)).items;
  }

  server.registerTool(
    "search_movements",
    {
      title: "Search Tonal movements",
      description:
        "Search Tonal's exercise library by name, muscle group or accessory. Use it before building a workout to get exact names, and to see whether a movement is counted in reps or seconds.",
      inputSchema: {
        name: z.string().optional().describe('Exercise name or abbreviation, e.g. "Romanian Deadlift" or "RDL".'),
        muscleGroup: z
          .string()
          .optional()
          .describe("Chest, Shoulders, Back, Triceps, Biceps, Forearms, Abs, Obliques, Quads, Glutes, Hamstrings or Calves."),
        accessory: z
          .string()
          .optional()
          .describe('Handles, StraightBar (the smart bar), Rope, AnkleStraps, PilatesLoops, or "None" for no accessory.'),
        includeDescriptions: z
          .boolean()
          .default(false)
          .describe("Also match the how-to text. Use only when a name search finds nothing."),
        limit: z.number().int().min(1).max(100).default(25),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ limit, ...filters }: { limit: number; name?: string; muscleGroup?: string; accessory?: string; includeDescriptions: boolean }) => {
      const matches = searchMovements(await catalog.all(), filters);
      return { total: matches.length, movements: matches.slice(0, limit).map(describeMovement) };
    }),
  );

  server.registerTool(
    "list_custom_workouts",
    {
      title: "List custom workouts",
      description: "Custom workouts saved to the athlete's Tonal account, newest first.",
      annotations: READ_ONLY,
    },
    handle(async () => {
      const workouts = await listCustomWorkouts();
      return [...workouts]
        .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
        .map((w) => ({
          workoutId: w.id,
          title: w.title,
          createdAt: w.createdAt,
          durationMinutes: minutes(w.duration),
          targetArea: w.targetArea,
          level: w.level || undefined,
          movementCount: w.movementIds?.length,
        }));
    }),
  );

  server.registerTool(
    "get_custom_workout",
    {
      title: "Get custom workout",
      description: "The blocks, exercises, sets and targets of one custom workout.",
      inputSchema: { workoutId: tonalId("workoutId from list_custom_workouts or create_custom_workout.") },
      annotations: READ_ONLY,
    },
    handle(async ({ workoutId }: { workoutId: string }) => {
      const [workout, byId] = await Promise.all([
        client.get<UserWorkout>(`/v6/user-workouts/${encodeURIComponent(workoutId)}`),
        catalog.byId(),
      ]);
      return {
        workoutId: workout.id,
        title: workout.title,
        durationMinutes: minutes(workout.duration),
        blocks: describeStoredBlocks(workout.sets ?? [], byId),
      };
    }),
  );

  server.registerTool(
    "estimate_workout",
    {
      title: "Estimate workout length",
      description:
        "Ask Tonal how long a workout would take, without saving it. Takes the same blocks as create_custom_workout.",
      inputSchema: { blocks: blocksSchema },
      annotations: READ_ONLY,
    },
    handle(async ({ blocks }: { blocks: BlockInput[] }) => {
      const { resolved, sets } = await prepare(blocks);
      const estimate = await client.post<WorkoutEstimate>("/v6/user-workouts/estimate", sets, { retry: true });
      return {
        durationMinutes: minutes(estimate.duration),
        setCount: sets.length,
        exercises: resolved.flatMap((b) => b.exercises.map((e) => e.name)),
      };
    }),
  );

  if (readOnly) return;

  server.registerTool(
    "create_custom_workout",
    {
      title: "Create custom workout on Tonal",
      description:
        "Save a custom workout to the athlete's Tonal account. It appears under Custom Workouts on the machine. Use search_movements first for exact names, and estimate_workout to check length. Each call creates a new workout; do not retry a successful call.",
      inputSchema: {
        title: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .describe('Short name shown on Tonal, e.g. "Upper Body Strength" or "Push: Chest & Triceps".'),
        blocks: blocksSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ title, blocks }: { title: string; blocks: BlockInput[] }) => {
      const { resolved, sets } = await prepare(blocks);
      const startedAt = Date.now();
      let workoutId: string;
      try {
        const created = await client.post<{ id: string }>("/v6/user-workouts", {
          title,
          sets,
          createdSource: "WorkoutBuilder",
        });
        workoutId = created.id;
      } catch (error) {
        if (!isTransient(error)) throw error;
        const saved = await findRecentlySaved(title, startedAt);
        if (!saved) {
          throw new Error(
            `Tonal did not confirm the workout was saved (${error instanceof Error ? error.message : String(error)}). Check list_custom_workouts before trying again.`,
          );
        }
        workoutId = saved.id;
      }

      return {
        ...(await verifySaved(workoutId, title, resolved, sets)),
        next: "Find it under Custom Workouts on the Tonal. schedule_workout adds it to the calendar.",
      };
    }),
  );

  server.registerTool(
    "update_custom_workout",
    {
      title: "Edit custom workout",
      description:
        "Replace the exercises (and optionally the title) of an existing custom workout. It keeps its workoutId, so calendar entries and share links still point to it. Give the full new list of blocks, not just the changes; get_custom_workout shows the current ones.",
      inputSchema: {
        workoutId: tonalId("workoutId from list_custom_workouts."),
        title: z.string().trim().min(1).max(60).optional().describe("New title. Leave out to keep the current one."),
        blocks: blocksSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ workoutId, title, blocks }: { workoutId: string; title?: string; blocks: BlockInput[] }) => {
      const { resolved, sets } = await prepare(blocks);
      // A deleted workout still answers GET by ID, so check the live list.
      if (!(await listCustomWorkouts()).some((w) => w.id === workoutId)) {
        throw new Error(`No custom workout ${workoutId} on this account. Check list_custom_workouts.`);
      }
      const current = await client.get<UserWorkout>(`/v6/user-workouts/${encodeURIComponent(workoutId)}`);
      const newTitle = title ?? current.title;
      await client.request(`/v6/user-workouts/${encodeURIComponent(workoutId)}`, {
        method: "PUT",
        retry: true,
        body: {
          title: newTitle,
          description: current.description ?? "",
          coachId: current.coachId ?? NO_COACH,
          level: current.level ?? "",
          assetId: current.assetId,
          sets,
          createdSource: "WorkoutBuilder",
        },
      });
      return verifySaved(workoutId, newTitle, resolved, sets);
    }),
  );

  server.registerTool(
    "delete_custom_workout",
    {
      title: "Delete custom workout",
      description: "Permanently delete a custom workout from the athlete's Tonal account. Completed workout history is not affected.",
      inputSchema: { workoutId: tonalId("workoutId from list_custom_workouts.") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ workoutId }: { workoutId: string }) => {
      await client.delete(`/v6/user-workouts/${encodeURIComponent(workoutId)}`);
      return { deleted: true, workoutId };
    }),
  );

  server.registerTool(
    "share_custom_workout",
    {
      title: "Share custom workout",
      description: "Get a link that opens a custom workout in the Tonal app, so it can be sent to another Tonal member.",
      inputSchema: { workoutId: tonalId("workoutId from list_custom_workouts.") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ workoutId }: { workoutId: string }) => {
      const result = await client.post<{ deepLinkUrl: string }>(
        await client.userPath(`/user-workouts/${encodeURIComponent(workoutId)}/share`),
      );
      return { workoutId, url: result.deepLinkUrl };
    }),
  );

  async function verifySaved(workoutId: string, title: string, resolved: ResolvedBlock[], sets: WorkoutSetInput[]) {
    const stored = await client.get<UserWorkout>(`/v6/user-workouts/${encodeURIComponent(workoutId)}`).catch(() => null);
    const divergence = stored?.sets ? computePushDivergence(sets, stored.sets) : null;
    return {
      workoutId,
      title,
      setCount: sets.length,
      durationMinutes: minutes(stored?.duration),
      exercises: resolved.flatMap((b) => b.exercises.map((e) => e.name)),
      ...(divergence ? { warning: "Tonal stored a different set list than was sent.", divergence } : {}),
    };
  }

  async function findRecentlySaved(title: string, startedAt: number): Promise<UserWorkout | undefined> {
    const workouts = await listCustomWorkouts();
    return workouts.find(
      (w) => w.title === title && w.createdAt !== undefined && Date.parse(w.createdAt) >= startedAt - RECONCILE_WINDOW_MS,
    );
  }

  // Shared by estimate and create, so a workout that estimates is a workout that saves.
  async function prepare(blocks: BlockInput[]): Promise<{ resolved: ResolvedBlock[]; sets: WorkoutSetInput[] }> {
    const movements = await catalog.all();
    const result = resolveBlocks(blocks, movements);
    if (!result.ok) throw new Error(result.error);
    return { resolved: result.blocks, sets: buildWorkoutSets(result.blocks, await catalog.byId()) };
  }
}

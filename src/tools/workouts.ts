import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { tonal } from "../api-client.js";
import { getMovementNames } from "./exercises.js";
import type {
  UserWorkout,
  CreateWorkoutInput,
  WorkoutEstimate,
  WorkoutSetInput,
} from "../types.js";

const setInputSchema = z.object({
  movementId: z.string().uuid().describe("Movement/exercise UUID from list_movements"),
  blockStart: z.boolean().optional().describe("Whether this set starts a new block"),
  prescribedReps: z.number().int().optional().describe("Target reps for this set"),
  prescribedDuration: z.number().int().optional().describe("Duration in seconds (for timed exercises)"),
  repetition: z.number().int().optional().describe("Which repetition of this movement in the block (1-indexed)"),
  repetitionTotal: z.number().int().optional().describe("Total repetitions of this movement in the block"),
  blockNumber: z.number().int().describe("Block number (groups exercises done together)"),
  burnout: z.boolean().optional().describe("Enable burnout mode"),
  spotter: z.boolean().optional().describe("Enable digital spotter"),
  eccentric: z.boolean().optional().describe("Enable eccentric mode (slow negatives)"),
  chains: z.boolean().optional().describe("Enable chains mode"),
  flex: z.boolean().optional().describe("Enable smart flex"),
  warmUp: z.boolean().optional().describe("Mark as warm-up set"),
  dropSet: z.boolean().optional().describe("Enable drop set"),
  weightPercentage: z.number().int().optional().describe("Weight percentage (0-100)"),
  setGroup: z.number().int().optional(),
  round: z.number().int().optional(),
  description: z.string().optional(),
  prescribedResistanceLevel: z.number().int().optional(),
});

export function registerWorkoutTools(server: McpServer) {
  server.tool(
    "create_custom_workout",
    "Create a custom workout on Tonal. Returns the created workout with its ID.",
    {
      title: z.string().describe("Workout title"),
      sets: z.array(setInputSchema).min(1).describe("Array of exercise sets"),
    },
    async ({ title, sets }) => {
      const input: CreateWorkoutInput = {
        title,
        sets: sets as WorkoutSetInput[],
        createdSource: "WorkoutBuilder",
      };
      const [workout, names] = await Promise.all([
        tonal.post<UserWorkout>("/v6/user-workouts", input),
        getMovementNames(),
      ]);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                id: workout.id,
                title: workout.title,
                duration: workout.duration,
                exercises: workout.movementIds?.map((id) => names.get(id) ?? id) ?? [],
                bodyRegions: workout.bodyRegions,
                message: `Workout "${workout.title}" created successfully! Duration: ${Math.round(workout.duration / 60)} minutes.`,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    "estimate_workout",
    "Estimate the duration of a workout before creating it",
    {
      sets: z.array(setInputSchema).min(1).describe("Array of exercise sets to estimate"),
    },
    async ({ sets }) => {
      const estimate = await tonal.post<WorkoutEstimate>(
        "/v6/user-workouts/estimate",
        sets
      );
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                durationSeconds: estimate.duration,
                durationMinutes: Math.round(estimate.duration / 60),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    "list_custom_workouts",
    "List user's custom/saved workouts",
    {},
    async () => {
      const [workouts, names] = await Promise.all([
        tonal.get<UserWorkout[]>("/v6/user-workouts"),
        getMovementNames(),
      ]);
      const summaries = workouts.map((w) => ({
        id: w.id,
        title: w.title,
        duration: w.duration,
        durationMinutes: Math.round(w.duration / 60),
        targetArea: w.targetArea,
        bodyRegions: w.bodyRegions,
        exercises: w.movementIds?.map((id) => names.get(id) ?? id) ?? [],
        createdAt: w.createdAt,
      }));
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(summaries, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "delete_custom_workout",
    "Delete a custom workout by ID",
    {
      workoutId: z.string().uuid().describe("Custom workout UUID to delete"),
    },
    async ({ workoutId }) => {
      await tonal.delete(`/v6/user-workouts/${workoutId}`);
      return {
        content: [
          {
            type: "text" as const,
            text: `Workout ${workoutId} deleted successfully.`,
          },
        ],
      };
    }
  );
}

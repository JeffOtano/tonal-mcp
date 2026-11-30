import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { searchLibrary, trainingTypeNames } from "../tonal/library.js";
import { resolveMovement } from "../tonal/movements.js";
import type { LibraryWorkout } from "../tonal/types.js";
import { describeStoredBlocks } from "./describe.js";
import { handle, minutes, READ_ONLY, tonalId, type ToolContext } from "./shared.js";

const SUMMARY_CHARS = 220;

export function registerLibraryTools(server: McpServer, { client, catalog, library }: ToolContext): void {
  server.registerTool(
    "search_tonal_workouts",
    {
      title: "Search Tonal's workout library",
      description:
        "Search Tonal's own coach-led workouts (3,000+) by words in the title or description, coach, training type, target area, level, length, a movement it includes, or the accessories the athlete has. Results can be scheduled with schedule_workout or opened with get_tonal_workout.",
      inputSchema: {
        query: z.string().optional().describe('Words to match, e.g. "arms burnout" or "posterior chain".'),
        coach: z.string().optional().describe("Part of a coach's name."),
        trainingType: z
          .string()
          .optional()
          .describe("Strength, High Intensity, Mobility, Recovery, Yoga, Pilates, Barre, Boxing, Cardio, Warm-up and others."),
        targetArea: z.enum(["Upper Body", "Lower Body", "Full Body", "Core"]).optional(),
        level: z.enum(["Beginner", "Intermediate", "Advanced", "All"]).optional(),
        minMinutes: z.number().min(0).optional(),
        maxMinutes: z.number().min(1).optional(),
        movement: z.string().optional().describe('Exact movement name from search_movements, e.g. "Deadlift".'),
        availableAccessories: z
          .array(z.string())
          .optional()
          .describe('Only workouts needing nothing beyond these, e.g. ["Handles", "Mat"]. Others: StraightBar, Rope, Bench, Roller, AnkleStraps.'),
        limit: z.number().int().min(1).max(50).default(10),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ movement, limit, ...filters }: Parameters<typeof searchLibrary>[2] & { movement?: string; limit: number }) => {
      let movementId: string | undefined;
      if (movement) {
        const outcome = resolveMovement({ name: movement }, await catalog.all());
        if (outcome.status !== "resolved") throw new Error(`"${movement}" is not an exact movement name. Use search_movements.`);
        movementId = outcome.movementId;
      }
      const [workouts, names] = await Promise.all([library.workouts(), library.names()]);
      const matches = searchLibrary(workouts, names, { ...filters, movementId });
      return {
        total: matches.length,
        workouts: matches.slice(0, limit).map((w) => ({
          workoutId: w.id,
          title: w.title,
          coach: names.coaches.get(w.coachId ?? ""),
          minutes: minutes(w.duration),
          level: w.level,
          targetArea: w.targetArea,
          trainingTypes: trainingTypeNames(w, names),
          accessories: w.accessories,
          ...(w.programId ? { partOfProgram: true } : {}),
          summary: summarize(w),
        })),
      };
    }),
  );

  server.registerTool(
    "get_tonal_workout",
    {
      title: "Get a Tonal workout",
      description:
        "The coach, description and exercises of one workout from Tonal's library, the Daily Lift or a calendar recommendation.",
      inputSchema: { workoutId: tonalId("workoutId from search_tonal_workouts or get_calendar.") },
      annotations: READ_ONLY,
    },
    handle(async ({ workoutId }: { workoutId: string }) => {
      const [workout, names, byId] = await Promise.all([
        client.get<LibraryWorkout>(`/v6/workouts/${encodeURIComponent(workoutId)}`),
        library.names(),
        catalog.byId(),
      ]);
      return {
        workoutId: workout.id,
        title: workout.title,
        coach: names.coaches.get(workout.coachId ?? ""),
        minutes: minutes(workout.duration),
        level: workout.level,
        targetArea: workout.targetArea,
        trainingTypes: trainingTypeNames(workout, names),
        accessories: workout.accessories,
        description: workout.description || workout.shortDescription,
        blocks: describeStoredBlocks(workout.sets ?? [], byId),
      };
    }),
  );
}

function summarize(w: LibraryWorkout): string | undefined {
  const text = (w.shortDescription || w.description || "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length <= SUMMARY_CHARS ? text : `${text.slice(0, SUMMARY_CHARS).replace(/\s+\S*$/, "")}…`;
}

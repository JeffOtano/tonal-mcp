import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { tonal } from "../api-client.js";
import { resolveUserId } from "../user-id.js";
import { getMovementNames } from "./exercises.js";
import type { Activity, WorkoutActivityDetail } from "../types.js";

const userIdParam = z
  .string()
  .uuid()
  .optional()
  .describe("Tonal user UUID (omit to use the authenticated user)");

export function registerAnalyticsTools(server: McpServer) {
  server.tool(
    "list_workout_history",
    "List recent workout activities with summaries (title, duration, volume, target area)",
    {
      userId: userIdParam,
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .default(10)
        .describe("Number of recent workouts to return (default 10, max 50)"),
    },
    async ({ userId, limit }) => {
      const uid = await resolveUserId(userId);
      const activities = await tonal.get<Activity[]>(
        `/v6/users/${uid}/activities?limit=${limit}`
      );
      const summaries = activities.map((a) => ({
        activityId: a.activityId,
        date: a.activityTime,
        title: a.workoutPreview?.workoutTitle,
        type: a.workoutPreview?.workoutType,
        coachName: a.workoutPreview?.coachName,
        level: a.workoutPreview?.level,
        targetArea: a.workoutPreview?.targetArea,
        duration: a.workoutPreview?.totalDuration,
        volume: a.workoutPreview?.totalVolume,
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
    "get_workout_detail",
    "Get full detail for a specific workout activity — sets, reps, volume, duration breakdown",
    {
      userId: userIdParam,
      activityId: z.string().uuid().describe("Workout activity UUID"),
    },
    async ({ userId, activityId }) => {
      const uid = await resolveUserId(userId);
      const [detail, names] = await Promise.all([
        tonal.get<WorkoutActivityDetail>(
          `/v6/users/${uid}/workout-activities/${activityId}`
        ),
        getMovementNames(),
      ]);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                workoutType: detail.workoutType,
                beginTime: detail.beginTime,
                endTime: detail.endTime,
                totalDuration: detail.totalDuration,
                activeDuration: detail.activeDuration,
                restDuration: detail.restDuration,
                totalMovements: detail.totalMovements,
                totalSets: detail.totalSets,
                totalReps: detail.totalReps,
                totalVolume: detail.totalVolume,
                percentCompleted: detail.percentCompleted,
                sets: detail.workoutSetActivity?.map((s) => ({
                  movementId: s.movementId,
                  exerciseName: names.get(s.movementId) ?? "Unknown",
                  reps: s.prescribedReps,
                  block: s.blockNumber,
                  spotter: s.spotter,
                  eccentric: s.eccentric,
                })),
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
    "get_workout_movements",
    "Get per-movement performance data for a specific workout — groups sets by exercise with volume and reps",
    {
      userId: userIdParam,
      activityId: z.string().uuid().describe("Workout activity UUID"),
    },
    async ({ userId, activityId }) => {
      const uid = await resolveUserId(userId);
      const [detail, names] = await Promise.all([
        tonal.get<WorkoutActivityDetail>(
          `/v6/users/${uid}/workout-activities/${activityId}`
        ),
        getMovementNames(),
      ]);

      // Group sets by movementId
      const byMovement = new Map<
        string,
        { sets: typeof detail.workoutSetActivity; movementId: string }
      >();
      for (const set of detail.workoutSetActivity ?? []) {
        const existing = byMovement.get(set.movementId);
        if (existing) {
          existing.sets.push(set);
        } else {
          byMovement.set(set.movementId, {
            movementId: set.movementId,
            sets: [set],
          });
        }
      }

      const movements = Array.from(byMovement.values()).map((m) => ({
        movementId: m.movementId,
        exerciseName: names.get(m.movementId) ?? "Unknown",
        totalSets: m.sets.length,
        totalReps: m.sets.reduce((sum, s) => sum + (s.prescribedReps ?? 0), 0),
        blocks: [...new Set(m.sets.map((s) => s.blockNumber))],
        usedSpotter: m.sets.some((s) => s.spotter),
        usedEccentric: m.sets.some((s) => s.eccentric),
        sets: m.sets.map((s) => ({
          reps: s.prescribedReps,
          block: s.blockNumber,
          repetition: s.repetition,
          repetitionTotal: s.repetitionTotal,
          spotter: s.spotter,
          eccentric: s.eccentric,
          warmUp: s.warmUp,
        })),
      }));

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                activityId,
                totalMovements: movements.length,
                movements,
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
    "get_progress_metrics",
    "Get aggregated workout metrics — volume, frequency, total workouts over time",
    {
      userId: userIdParam,
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Number of recent activities to analyze"),
    },
    async ({ userId, limit }) => {
      const uid = await resolveUserId(userId);
      const activities = await tonal.get<Activity[]>(
        `/v6/users/${uid}/activities?limit=${limit}`
      );

      const totalWorkouts = activities.length;
      const totalVolume = activities.reduce(
        (sum, a) => sum + (a.workoutPreview?.totalVolume ?? 0),
        0
      );
      const totalDuration = activities.reduce(
        (sum, a) => sum + (a.workoutPreview?.totalDuration ?? 0),
        0
      );

      // Group by target area
      const byTargetArea: Record<string, number> = {};
      for (const a of activities) {
        const area = a.workoutPreview?.targetArea ?? "Unknown";
        byTargetArea[area] = (byTargetArea[area] ?? 0) + 1;
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                totalWorkouts,
                totalVolumeLbs: totalVolume,
                totalDurationSeconds: totalDuration,
                avgVolumeLbs: totalWorkouts > 0 ? Math.round(totalVolume / totalWorkouts) : 0,
                avgDurationMinutes:
                  totalWorkouts > 0
                    ? Math.round(totalDuration / totalWorkouts / 60)
                    : 0,
                workoutsByTargetArea: byTargetArea,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}

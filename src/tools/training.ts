import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  fetchPage,
  fetchRecentWorkoutActivities,
  isoWeekNumber,
  movementSessions,
  performedSets,
  weeklyTotals,
} from "../tonal/history.js";
import { resolveMovement } from "../tonal/movements.js";
import { localIsoDate } from "../tonal/schedule.js";
import type {
  DailyMetric,
  ExternalActivity,
  Goal,
  GoalMetric,
  LifetimeStatistics,
  MetricScores,
  MuscleReadiness,
  SetActivity,
  Streak,
  StrengthDistribution,
  StrengthScore,
  StrengthScoreHistoryEntry,
  TargetScores,
  TonalUser,
  WorkoutActivityDetail,
  WorkoutSummary,
} from "../tonal/types.js";
import { handle, minutes, READ_ONLY, round1, tonalId, type ToolContext } from "./shared.js";

function wholeOrUndefined(value: number | undefined): number | undefined {
  return value ? Math.round(value) : undefined;
}

export function registerTrainingTools(server: McpServer, { client, catalog, now }: ToolContext): void {
  server.registerTool(
    "get_profile",
    {
      title: "Get Tonal profile",
      description:
        "The signed-in athlete's Tonal profile: name, height, weight, the goals they picked in Tonal, and preferred workouts per week and session length.",
      annotations: READ_ONLY,
    },
    handle(async () => {
      const [user, goals] = await Promise.all([client.get<TonalUser>(await client.userPath()), client.get<Goal[]>("/v6/goals")]);
      return {
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        gender: user.gender,
        dateOfBirth: user.dateOfBirth,
        heightInches: user.heightInches,
        weightPounds: user.weightPounds,
        goals: goals.filter((g) => g.active).map((g) => g.name),
        preferredWorkoutsPerWeek: user.workoutsPerWeek,
        preferredSessionMinutes: { min: minutes(user.workoutDurationMin), max: minutes(user.workoutDurationMax) },
        memberSince: user.createdAt,
      };
    }),
  );

  server.registerTool(
    "get_strength_scores",
    {
      title: "Get strength scores",
      description:
        "Current Tonal Strength Scores for upper body, lower body and core, plus the overall score and percentile. These are Tonal's own 0-999 metric, not pounds lifted; use get_movement_history for real weights.",
      annotations: READ_ONLY,
    },
    handle(async () => {
      const [scores, distribution] = await Promise.all([
        client.get<StrengthScore[]>(await client.userPath("/strength-scores/current")),
        client.get<StrengthDistribution>(await client.userPath("/strength-scores/distribution")),
      ]);
      return {
        note: "Tonal Strength Scores are a 0-999 index, not weight in pounds.",
        overall: distribution.overallScore,
        percentile: distribution.percentile,
        // Tonal repeats the overall score as a region with an empty name.
        regions: scores.filter((s) => s.bodyRegionDisplay).map((s) => ({ region: s.bodyRegionDisplay, score: s.score })),
      };
    }),
  );

  server.registerTool(
    "get_strength_history",
    {
      title: "Get strength score history",
      description:
        "How the athlete's Tonal Strength Scores changed after each workout, newest first, back to their first workout. For exercise weights use get_movement_history.",
      inputSchema: {
        limit: z.number().int().min(1).max(500).default(30).describe("Entries to return, newest first."),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ limit }: { limit: number }) => {
      const history = await client.get<StrengthScoreHistoryEntry[]>(
        await client.userPath("/strength-scores/history?limit=1000"),
      );
      const sorted = [...history].sort((a, b) => b.activityTime.localeCompare(a.activityTime));
      return {
        total: sorted.length,
        entries: sorted
          .slice(0, limit)
          .map((h) => ({ date: h.activityTime, overall: h.overall, upper: h.upper, lower: h.lower, core: h.core })),
      };
    }),
  );

  server.registerTool(
    "get_muscle_readiness",
    {
      title: "Get muscle readiness",
      description:
        "Tonal's current recovery estimate per muscle group, 0-100 where higher means more recovered. It only knows about Tonal workouts, so weigh it with how the athlete feels and any other training.",
      annotations: READ_ONLY,
    },
    handle(async () => ({
      note: "Tonal's estimate from Tonal workouts only. 100 = fully recovered.",
      readiness: await client.get<MuscleReadiness>(await client.userPath("/muscle-readiness/current")),
    })),
  );

  server.registerTool(
    "list_workout_history",
    {
      title: "List completed workouts",
      description:
        "Completed Tonal workouts, newest first, covering the athlete's whole history. Use the activityId with get_workout_detail for exercises, sets and weights.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0).describe("Skip this many of the newest workouts, for paging."),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ limit, offset }: { limit: number; offset: number }) => {
      const page = await fetchPage<WorkoutSummary>(client, await client.userPath("/workout-summaries"), offset, limit);
      return {
        total: page.total,
        workouts: page.items.map((w) => ({
          activityId: w.id,
          date: w.localTimestamp ?? w.timestamp,
          title: w.name,
          type: w.workoutType,
          guided: w.isGuidedWorkout || undefined,
          inProgram: w.isInProgram || undefined,
          targetArea: w.targetArea || undefined,
          level: w.level || undefined,
          durationMinutes: minutes(w.duration),
          timeUnderTensionMinutes: minutes(w.timeUnderTension),
          totalReps: w.totalReps,
          totalVolumeLbs: w.totalVolume,
          ...(w.completed === false ? { completed: false } : {}),
        })),
      };
    }),
  );

  server.registerTool(
    "get_workout_detail",
    {
      title: "Get completed workout detail",
      description:
        "Exercises, sets, reps and weights for one completed Tonal workout, grouped by movement. Weights are in pounds; single-arm and single-leg sets show the heavier side.",
      inputSchema: { activityId: tonalId("activityId from list_workout_history.") },
      annotations: READ_ONLY,
    },
    handle(async ({ activityId }: { activityId: string }) => {
      const [detail, byId] = await Promise.all([
        client.get<WorkoutActivityDetail>(await client.userPath(`/workout-activities/${encodeURIComponent(activityId)}`)),
        catalog.byId(),
      ]);
      const groups = new Map<string, SetActivity[]>();
      for (const row of detail.workoutSetActivity ?? []) {
        groups.set(row.movementId, [...(groups.get(row.movementId) ?? []), row]);
      }
      return {
        activityId: detail.id,
        workoutId: detail.workoutId,
        startedAt: detail.beginTime,
        durationMinutes: minutes(detail.totalDuration),
        activeMinutes: minutes(detail.activeDuration),
        totalVolumeLbs: detail.totalVolume,
        totalReps: detail.totalReps,
        percentCompleted: detail.percentCompleted,
        movements: [...groups].map(([movementId, rows]) => {
          const movement = byId.get(movementId);
          const sets = performedSets(rows);
          const done = sets.filter((s) => s.reps > 0);
          const weights = done.map((s) => s.avgWeight).filter((w): w is number => w !== undefined);
          return {
            name: movement?.name ?? movementId,
            muscleGroups: movement?.muscleGroups,
            sets: done.length,
            totalReps: done.reduce((n, s) => n + s.reps, 0),
            totalVolumeLbs: Math.round(sets.reduce((n, s) => n + s.volume, 0)),
            topWeightLbs: weights.length ? round1(Math.max(...weights)) : undefined,
            estimatedOneRepMaxLbs: maxOf(done.map((s) => s.oneRepMax)),
            setLog: sets.map((s) => ({
              reps: s.reps,
              avgWeightLbs: s.avgWeight === undefined ? undefined : round1(s.avgWeight),
              ...(s.reps === 0 ? { skipped: true } : {}),
              ...(s.warmUp ? { warmUp: true } : {}),
              ...(s.spotter ? { spotter: true } : {}),
              ...(s.eccentric ? { eccentric: true } : {}),
              ...(s.chains ? { chains: true } : {}),
            })),
          };
        }),
      };
    }),
  );

  server.registerTool(
    "get_movement_history",
    {
      title: "Get progress on one exercise",
      description:
        "How one exercise has gone across recent Tonal workouts: working sets, reps, top weight and Tonal's estimated one-rep max per session, newest first, plus the change over the period. Use for questions like 'is my bench press going up?'. Weights are in pounds.",
      inputSchema: {
        name: z.string().trim().min(1).optional().describe('Exact movement name from search_movements, e.g. "Bench Press".'),
        movementId: tonalId("movementId from search_movements.").optional(),
        workouts: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many of the most recent Tonal workouts to look through."),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ name, movementId, workouts }: { name?: string; movementId?: string; workouts: number }) => {
      if (!name && !movementId) throw new Error("Give the exercise name or movementId.");
      const movements = await catalog.all();
      const outcome = resolveMovement({ name, movementId }, movements);
      if (outcome.status === "not-found") throw new Error(`"${name ?? movementId}" is not in Tonal's catalog. Use search_movements.`);
      if (outcome.status === "ambiguous") {
        throw new Error(
          `"${name}" is not an exact movement name. Closest: ${outcome.candidates.map((c) => `"${c.name}"`).join(", ")}.`,
        );
      }
      const movement = movements.find((m) => m.id === outcome.movementId);
      const activities = await fetchRecentWorkoutActivities(client, workouts);
      const sessions = movementSessions(activities, outcome.movementId);
      const oldest = sessions.at(-1);
      const latest = sessions[0];
      const best = sessions.reduce<(typeof sessions)[number] | undefined>(
        (top, s) => ((s.estimatedOneRepMaxLbs ?? 0) > (top?.estimatedOneRepMaxLbs ?? 0) ? s : top),
        undefined,
      );
      return {
        movement: movement?.name,
        workoutsSearched: activities.length,
        searchedSince: activities.at(-1)?.beginTime,
        sessionCount: sessions.length,
        ...(latest && oldest && sessions.length > 1
          ? {
              change: {
                from: oldest.date,
                to: latest.date,
                estimatedOneRepMaxLbs: difference(oldest.estimatedOneRepMaxLbs, latest.estimatedOneRepMaxLbs),
                topWeightLbs: difference(oldest.topWeightLbs, latest.topWeightLbs),
              },
            }
          : {}),
        ...(best ? { best: { date: best.date, estimatedOneRepMaxLbs: best.estimatedOneRepMaxLbs, topWeightLbs: best.topWeightLbs } } : {}),
        sessions,
      };
    }),
  );

  server.registerTool(
    "get_training_summary",
    {
      title: "Get training summary",
      description:
        "Week-by-week Tonal training totals (workouts, minutes, volume, time under tension, other activities), the weekly streak, and lifetime totals. Use for consistency and workload questions.",
      inputSchema: { weeks: z.number().int().min(1).max(52).default(8).describe("Weeks to include, newest first.") },
      annotations: READ_ONLY,
    },
    handle(async ({ weeks }: { weeks: number }) => {
      const days = weeks * 7 + 6;
      const [daily, stats, streak] = await Promise.all([
        client.get<DailyMetric[]>(await client.userPath(`/metrics/daily?days=${days}`)),
        client.get<LifetimeStatistics>(await client.userPath("/statistics")),
        client.get<Streak>(await client.userPath("/streaks/current")),
      ]);
      return {
        weeks: weeklyTotals(daily).slice(0, weeks),
        streak: {
          currentWeeks: streak.currentStreak,
          currentSince: streak.currentStreakStartDate ?? undefined,
          longestWeeks: streak.maxStreak,
          longestStarted: streak.maxStreakStartDate ?? undefined,
        },
        lifetime: {
          workouts: stats.workouts?.total,
          hours: stats.workouts?.totalDuration === undefined ? undefined : Math.round(stats.workouts.totalDuration / 3600),
          volumeLbs: stats.volume?.total,
          averageWorkoutsPerWeek: stats.workouts?.avgWorkoutsPerWeek,
          mostWorkoutsInAWeek: stats.workouts?.maxWorkoutsPerWeek,
          biggestWorkoutVolumeLbs: stats.volume?.maxVolumeInWorkout,
          biggestWeekVolumeLbs: stats.volume?.maxVolumeInAWeek,
          customWorkouts: stats.workouts?.totalCustomWorkouts,
          freeLiftWorkouts: stats.workouts?.totalFreeliftWorkouts,
          distinctMovements: stats.movements?.total,
          programs: stats.programs?.total,
        },
      };
    }),
  );

  server.registerTool(
    "get_weekly_goals",
    {
      title: "Get weekly goal progress",
      description:
        "Tonal's weekly targets for the athlete (volume, work, strength sets, power reps, endurance sets and quality scores), this week's score against each target range, and recent weeks. Weeks run Monday to Sunday.",
      inputSchema: { weeks: z.number().int().min(1).max(12).default(4).describe("Recent weeks of scores to include.") },
      annotations: READ_ONLY,
    },
    handle(async ({ weeks }: { weeks: number }) => {
      const [metrics, scores, targets, goals] = await Promise.all([
        client.get<GoalMetric[]>("/v6/goal-metrics"),
        client.get<MetricScores>(await client.userPath("/metric-scores")),
        client.get<TargetScores>(await client.userPath("/target-scores")),
        client.get<Goal[]>("/v6/goals"),
      ]);
      const thisWeek = isoWeekNumber(localIsoDate(now()));
      return {
        goals: goals.filter((g) => g.active).map((g) => g.name),
        week: formatWeek(thisWeek),
        metrics: metrics.map((metric) => {
          const history = new Map((scores[metric.id] ?? []).map((s) => [s.weekNumber, s.score]));
          const target = (targets[metric.id] ?? []).find((t) => t.weekNumber === thisWeek);
          const score = Math.round(history.get(thisWeek) ?? 0);
          return {
            metric: metric.name,
            description: metric.description,
            thisWeek: {
              score,
              ...(target
                ? {
                    target: Math.round(target.target),
                    range: [Math.round(target.lowRange), Math.round(target.highRange)],
                    status: score < target.lowRange ? "below" : score > target.highRange ? "above" : "within",
                  }
                : {}),
            },
            recentWeeks: [...history]
              .filter(([week]) => week < thisWeek)
              .sort(([a], [b]) => b - a)
              .slice(0, weeks)
              .map(([week, value]) => ({ week: formatWeek(week), score: Math.round(value) })),
          };
        }),
      };
    }),
  );

  server.registerTool(
    "list_external_activities",
    {
      title: "List non-Tonal activities",
      description:
        "Workouts recorded outside Tonal that Tonal has synced, for example from Apple Health: runs, rides and other cardio, with duration, calories and heart rate. Newest first.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0).describe("Skip this many of the newest activities, for paging."),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ limit, offset }: { limit: number; offset: number }) => {
      const { items } = await fetchPage<ExternalActivity>(client, await client.userPath("/external-activities"), offset, limit);
      return items.map((a) => ({
        id: a.id,
        type: a.workoutType,
        source: a.source,
        startedAt: a.beginTime,
        durationMinutes: minutes(a.totalDuration),
        activeMinutes: minutes(a.activeDuration),
        distance: a.distance || undefined,
        activeCalories: wholeOrUndefined(a.activeCalories),
        totalCalories: wholeOrUndefined(a.totalCalories),
        averageHeartRate: wholeOrUndefined(a.averageHeartRate),
      }));
    }),
  );
}

function maxOf(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length ? round1(Math.max(...defined)) : undefined;
}

function difference(from: number | undefined, to: number | undefined): number | undefined {
  return from === undefined || to === undefined ? undefined : round1(to - from);
}

/** 202649 → "2026-W49" */
function formatWeek(week: number): string {
  return `${Math.floor(week / 100)}-W${String(week % 100).padStart(2, "0")}`;
}

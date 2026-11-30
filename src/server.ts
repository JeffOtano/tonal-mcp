import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerCalendarTools } from "./tools/calendar.js";
import { registerLibraryTools } from "./tools/library.js";
import type { ToolContext } from "./tools/shared.js";
import { registerTrainingTools } from "./tools/training.js";
import { registerWorkoutTools } from "./tools/workouts.js";

export const VERSION: string = createRequire(import.meta.url)("../package.json").version;

const INSTRUCTIONS = `Tools for one athlete's Tonal account (Tonal is a connected strength-training machine).
- Tonal Strength Scores are a 0-999 index, not pounds. Real weights come from get_movement_history and get_workout_detail.
- Completed workouts have an activityId; custom and Tonal library workouts have a workoutId. They are different IDs.
- Tonal's own coach-led workouts come from search_tonal_workouts; custom workouts are the athlete's own.
- Before create_custom_workout, call search_movements and use exact movement names. Movements are counted in reps or in seconds; for alternating movements give reps per side.
- Creating, editing, deleting and scheduling change the athlete's real Tonal account. Confirm the plan with the athlete first.`;

export function createServer(context: ToolContext, options: { readOnly: boolean }): McpServer {
  const server = new McpServer({ name: "tonal", version: VERSION }, { instructions: INSTRUCTIONS });

  registerTrainingTools(server, context);
  registerWorkoutTools(server, context, options);
  registerLibraryTools(server, context);
  registerCalendarTools(server, context, options);

  server.registerPrompt(
    "build_workout",
    {
      title: "Build a Tonal workout",
      description: "Design one custom workout from the athlete's goals and recovery, then save it to Tonal.",
      argsSchema: {
        focus: z.string().describe('What to train, e.g. "chest and triceps" or "full body".'),
        minutes: z.string().describe("Target length in minutes."),
      },
    },
    ({ focus, minutes }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Build me a ${minutes}-minute Tonal workout for ${focus}.
1. Check get_muscle_readiness and the last week of list_workout_history so you don't hit tired muscles.
2. Pick movements with search_movements. Use one exercise per block unless a superset suits the goal.
3. Check the length with estimate_workout and adjust sets or blocks to fit.
4. Show me the plan, and once I agree, save it with create_custom_workout.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "plan_week",
    {
      title: "Plan a training week",
      description: "Review recent Tonal training and lay out a week of workouts.",
      argsSchema: {
        daysPerWeek: z.string().describe("Training days this week."),
        goal: z.string().describe('For example "strength", "muscle", "general fitness".'),
      },
    },
    ({ daysPerWeek, goal }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Plan ${daysPerWeek} Tonal workouts for this week. My goal is ${goal}.
1. Review get_profile, get_strength_scores, get_muscle_readiness and the last two weeks of list_workout_history.
2. Choose a split that gives each muscle group rest between hard sessions.
3. Draft each day with movements from search_movements and check lengths with estimate_workout.
4. Show me the week. After I approve, create each workout with create_custom_workout and put it on the calendar with schedule_workout.`,
          },
        },
      ],
    }),
  );

  return server;
}

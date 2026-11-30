import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  addDays,
  fetchCalendar,
  isIsoDate,
  scheduleWorkout,
  tonalToday,
  unscheduleWorkout,
  type TonalCalendar,
} from "../tonal/schedule.js";
import { handle, minutes, READ_ONLY, tonalId, type ToolContext } from "./shared.js";

const MAX_RANGE_DAYS = 31;
const isoDate = z.string().refine(isIsoDate, "Use a real date in YYYY-MM-DD format");

export function registerCalendarTools(
  server: McpServer,
  { client, now }: ToolContext,
  { readOnly }: { readOnly: boolean },
): void {
  server.registerTool(
    "get_calendar",
    {
      title: "Get Tonal calendar",
      description:
        "The athlete's Tonal calendar day by day: scheduled workouts (scheduled: true), the Daily Lift and Tonal's recommendations. Defaults to the next 7 days. Tonal's calendar follows UTC dates, so in the Americas late in the day 'today' may already be tomorrow.",
      inputSchema: {
        startDate: isoDate.optional().describe("YYYY-MM-DD. Defaults to Tonal's today; earlier dates are treated as today."),
        endDate: isoDate.optional().describe(`YYYY-MM-DD. Defaults to 6 days after startDate; at most ${MAX_RANGE_DAYS} days.`),
      },
      annotations: READ_ONLY,
    },
    handle(async ({ startDate, endDate }: { startDate?: string; endDate?: string }) => {
      const today = tonalToday(now());
      const start = startDate && startDate > today ? startDate : today;
      const end = endDate ?? addDays(start, 6);
      if (end < start) throw new Error("endDate must be on or after startDate.");
      if (end > addDays(start, MAX_RANGE_DAYS - 1)) throw new Error(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
      const calendar = await fetchCalendar(client, start, end, today);
      return calendar.dailySchedules.map((day) => ({ date: day.date, items: day.tiles.map(describeTile) }));
    }),
  );

  if (readOnly) return;

  server.registerTool(
    "schedule_workout",
    {
      title: "Schedule workout on Tonal",
      description:
        "Put a custom or Tonal library workout on the athlete's Tonal calendar for a day. Safe to repeat: if it is already on that day, nothing changes. To move a workout, unschedule it from the old day first.",
      inputSchema: {
        workoutId: tonalId("workoutId from create_custom_workout, list_custom_workouts, search_tonal_workouts or get_calendar."),
        date: isoDate.describe("Day to schedule, YYYY-MM-DD, from Tonal's today (UTC) onward."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(({ workoutId, date }: { workoutId: string; date: string }) =>
      scheduleWorkout(client, workoutId, date, tonalToday(now())),
    ),
  );

  server.registerTool(
    "unschedule_workout",
    {
      title: "Unschedule workout",
      description:
        "Take a workout off the athlete's Tonal calendar, on one day or on every upcoming day. The workout itself is kept.",
      inputSchema: {
        workoutId: tonalId("workoutId of the scheduled workout, from get_calendar."),
        date: isoDate.optional().describe("Day to clear, YYYY-MM-DD. Leave out to clear every upcoming day."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    handle(({ workoutId, date }: { workoutId: string; date?: string }) =>
      unscheduleWorkout(client, workoutId, date, tonalToday(now())),
    ),
  );
}

function describeTile(tile: TonalCalendar["dailySchedules"][number]["tiles"][number]) {
  const text = (key: string) => (typeof tile[key] === "string" && tile[key] !== "" ? (tile[key] as string) : undefined);
  return {
    kind: text("type"),
    title: text("title"),
    workoutId: tile.workoutId ?? undefined,
    ...(tile.workoutSignupId ? { scheduled: true, workoutSignupId: tile.workoutSignupId } : {}),
    durationMinutes: minutes(typeof tile.duration === "number" ? tile.duration : undefined),
    level: text("level"),
    targetArea: text("targetArea"),
    accessories: Array.isArray(tile.accessories) ? tile.accessories : undefined,
  };
}

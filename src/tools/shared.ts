import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { TonalAuthError } from "../tonal/auth.js";
import { TonalApiError, type TonalClient } from "../tonal/client.js";
import type { WorkoutLibrary } from "../tonal/library.js";
import type { MovementCatalog } from "../tonal/movements.js";

export interface ToolContext {
  client: TonalClient;
  catalog: MovementCatalog;
  library: WorkoutLibrary;
  now: () => Date;
}

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tonalId(description: string) {
  return z.string().trim().regex(ID_PATTERN, "Expected a Tonal ID (UUID)").describe(description);
}

export const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

/** Runs a tool body and turns its value or error into an MCP result. */
export function handle<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(await fn(args)) }] };
    } catch (error) {
      return { content: [{ type: "text", text: describeError(error) }], isError: true };
    }
  };
}

export function describeError(error: unknown): string {
  if (error instanceof TonalAuthError) return error.message;
  if (error instanceof TonalApiError) {
    if (error.status === 404) return `Tonal could not find that item (HTTP 404 for ${error.path}).`;
    if (error.status === 403) return `Tonal refused access (HTTP 403 for ${error.path}).`;
    return error.message;
  }
  if (error instanceof Error && error.name === "TimeoutError") return "Tonal did not respond in time. Try again.";
  return error instanceof Error ? error.message : String(error);
}

export function minutes(seconds: number | undefined): number | undefined {
  return typeof seconds === "number" && Number.isFinite(seconds) ? Math.round(seconds / 60) : undefined;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

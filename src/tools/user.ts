import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { tonal } from "../api-client.js";
import { cache, PROFILE_TTL } from "../cache.js";
import type {
  TonalUser,
  StrengthScore,
  StrengthDistribution,
  MuscleReadiness,
} from "../types.js";

export function registerUserTools(server: McpServer) {
  server.tool(
    "get_user_profile",
    "Get Tonal user profile — name, stats, account info",
    { userId: z.string().uuid().describe("Tonal user UUID") },
    async ({ userId }) => {
      const cacheKey = `/v6/users/${userId}`;
      let user = cache.get<TonalUser>(cacheKey);
      if (!user) {
        user = await tonal.get<TonalUser>(cacheKey);
        cache.set(cacheKey, user, PROFILE_TTL);
      }
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(user, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "get_strength_scores",
    "Get current strength scores per body region",
    { userId: z.string().uuid().describe("Tonal user UUID") },
    async ({ userId }) => {
      const scores = await tonal.get<StrengthScore[]>(
        `/v6/users/${userId}/strength-scores/current`
      );
      const distribution = await tonal.get<StrengthDistribution>(
        `/v6/users/${userId}/strength-scores/distribution`
      );
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                overallScore: distribution.overallScore,
                percentile: distribution.percentile,
                bodyRegions: scores.map((s) => ({
                  region: s.bodyRegionDisplay,
                  score: s.score,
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
    "get_muscle_readiness",
    "Get current muscle recovery/readiness status per muscle group (0-100 scale)",
    { userId: z.string().uuid().describe("Tonal user UUID") },
    async ({ userId }) => {
      const readiness = await tonal.get<MuscleReadiness>(
        `/v6/users/${userId}/muscle-readiness/current`
      );
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(readiness, null, 2),
          },
        ],
      };
    }
  );
}

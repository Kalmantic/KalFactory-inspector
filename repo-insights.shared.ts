import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { repoInsightsOutputSchema } from "./repo-insights-schema.ts";

const input = z.object({ cwd: z.string().min(1).max(4096) });

export { repoInsightsOutputSchema } from "./repo-insights-schema.ts";

export const startRepoInsightsRpc = defineRpc({
  name: "profiler.repo_insights.start.request",
  input: input.extend({ refresh: z.boolean().optional() }),
  output: repoInsightsOutputSchema,
});

export const statusRepoInsightsRpc = defineRpc({
  name: "profiler.repo_insights.status.request",
  input,
  output: repoInsightsOutputSchema,
});

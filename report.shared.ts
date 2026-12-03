import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";

const findingSchema = z.object({
  ruleId: z.string(),
  lens: z.string(),
  severity: z.string(),
  title: z.string(),
  recommendation: z.string(),
  costLabel: z.string(),
  disclaimer: z.string().nullable(),
});

export const profilerReportRpc = defineRpc({
  name: "profiler.report",
  input: z.object({
    cwd: z.string().min(1).optional(),
  }),
  output: z.object({
    generatedAt: z.number(),
    sessions: z.number(),
    goal: z.string().nullable(),
    findings: z.array(findingSchema),
    warnings: z.array(z.string()),
    html: z.string(),
  }),
});

import { z } from "zod";

export const repoInsightsOutputSchema = z
  .object({
    state: z.enum(["pending", "ready", "error"]),
    generatedAt: z.number().nullable(),
    coverage: z
      .object({
        sessions: z.number(),
        scannedRepo: z.boolean(),
        windowDays: z.number(),
        maxSessionsPerSource: z.number(),
        sources: z.array(z.string()),
        caveat: z.string(),
      })
      .nullable(),
    readiness: z
      .object({
        score: z.number(),
        checks: z
          .array(
            z.object({ label: z.string().max(280), pass: z.boolean(), note: z.string().max(1200) }),
          )
          .max(50),
      })
      .nullable(),
    findings: z
      .array(
        z.object({
          ruleId: z.string(),
          lens: z.string(),
          severity: z.string(),
          title: z.string().max(280),
          recommendation: z.string().max(280),
          costLabel: z.string(),
          detail: z.string().max(1200).optional(),
          impact: z.string().max(1200).optional(),
          disclaimer: z.string().max(1200).nullable().optional(),
          cost: z
            .object({
              occurrences: z.number().int().nonnegative(),
              sessions: z.number().int().nonnegative(),
              wastedMs: z.number().nonnegative(),
            })
            .optional(),
          lastSeen: z.number().nonnegative().nullable().optional(),
        }),
      )
      .max(50),
    error: z.string().nullable(),
    analysis: z
      .object({
        version: z.literal(1),
        totalFindings: z.number().int().nonnegative(),
        totalReadinessChecks: z.number().int().nonnegative(),
        warningCount: z.number().int().nonnegative(),
        warnings: z
          .array(
            z.object({
              source: z.enum(["claude", "codex", "cursor"]).nullable(),
              kind: z.enum(["unavailable", "truncated", "unreadable", "analysis"]),
              count: z.number().int().positive(),
            }),
          )
          .max(20),
        sourceSessions: z
          .array(
            z.object({
              source: z.enum(["claude", "codex", "cursor"]),
              sessions: z.number().int().nonnegative(),
            }),
          )
          .max(3),
      })
      .optional(),
  })
  .superRefine((value, context) => {
    const analysis = value.analysis;
    if (!analysis) return;
    if (analysis.totalFindings < value.findings.length)
      context.addIssue({
        code: "custom",
        path: ["analysis", "totalFindings"],
        message: "Finding total is below returned count",
      });
    if (analysis.totalReadinessChecks < (value.readiness?.checks.length ?? 0))
      context.addIssue({
        code: "custom",
        path: ["analysis", "totalReadinessChecks"],
        message: "Check total is below returned count",
      });
    if (
      analysis.warningCount !== analysis.warnings.reduce((sum, warning) => sum + warning.count, 0)
    )
      context.addIssue({
        code: "custom",
        path: ["analysis", "warningCount"],
        message: "Warning groups must match total",
      });
    if (
      new Set(analysis.sourceSessions.map((source) => source.source)).size !==
      analysis.sourceSessions.length
    )
      context.addIssue({
        code: "custom",
        path: ["analysis", "sourceSessions"],
        message: "Duplicate session source",
      });
    if (
      value.coverage &&
      analysis.sourceSessions.reduce((sum, source) => sum + source.sessions, 0) >
        value.coverage.sessions
    )
      context.addIssue({
        code: "custom",
        path: ["analysis", "sourceSessions"],
        message: "Known source counts exceed session total",
      });
  });

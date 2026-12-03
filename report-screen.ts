import { HtmlReportWriter, type AnalysisReport, type Scope } from "aidascore";
import { toProfilerReport, type ProfilerReport } from "./report-shape.ts";

export function reportScope(cwd: string | undefined): Scope {
  const path = cwd?.trim() ?? "";
  if (!path) {
    return { kind: "all", path: null };
  }
  return { kind: "project", path };
}

export interface ProfilerScreenReport extends ProfilerReport {
  html: string;
}

/** The settings page gets the nine-page report. Transcript snippets stay out of it. */
export function screenReport(report: AnalysisReport): ProfilerScreenReport {
  const safe: AnalysisReport = {
    ...report,
    findings: report.findings.map((finding) => ({ ...finding, evidence: [] })),
  };
  return {
    ...toProfilerReport({
      generatedAt: safe.generatedAt,
      metrics: { sessions: safe.metrics.sessions },
      goal: safe.goal ? { headline: safe.goal.headline } : null,
      findings: safe.findings,
      warnings: safe.warnings,
    }),
    html: new HtmlReportWriter("app").render(safe),
  };
}

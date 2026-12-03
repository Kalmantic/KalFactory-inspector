export const PROFILER_FINDING_LIMIT = 12;

export interface ProfilerFinding {
  ruleId: string;
  lens: string;
  severity: string;
  title: string;
  recommendation: string;
  costLabel: string;
  disclaimer: string | null;
}

export interface ProfilerReport {
  generatedAt: number;
  sessions: number;
  goal: string | null;
  findings: ProfilerFinding[];
  warnings: string[];
}

interface SourceFinding {
  ruleId: string;
  lens: string;
  severity: string;
  title: string;
  recommendation: string;
  cost: { wastedMs: number; occurrences: number };
  disclaimer: string | null;
  evidence?: unknown;
}

export function formatFindingCost(wastedMs: number, occurrences: number): string {
  const minutes = Math.max(0, Math.round(wastedMs / 60_000));
  if (minutes > 0) return `${minutes} min, ${occurrences} times`;
  return `${occurrences} times`;
}

export function toProfilerReport(report: {
  generatedAt: number;
  metrics: { sessions: number };
  goal: { headline: string } | null;
  findings: SourceFinding[];
  warnings: string[];
}): ProfilerReport {
  return {
    generatedAt: report.generatedAt,
    sessions: report.metrics.sessions,
    goal: report.goal?.headline ?? null,
    findings: report.findings.slice(0, PROFILER_FINDING_LIMIT).map((finding) => ({
      ruleId: finding.ruleId,
      lens: finding.lens,
      severity: finding.severity,
      title: finding.title,
      recommendation: finding.recommendation,
      costLabel: formatFindingCost(finding.cost.wastedMs, finding.cost.occurrences),
      disclaimer: finding.disclaimer,
    })),
    warnings: report.warnings,
  };
}

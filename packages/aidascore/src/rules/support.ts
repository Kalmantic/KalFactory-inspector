import type { Evidence, Finding, Severity, Staleness, Trend } from "../domain/index.js";
import { snippet } from "../shared/redact.js";
import type { Rule, RuleContext } from "../application/registry.js";

const DAY = 86_400_000;

/** Keep enough examples that "show me instances of this" is answerable. */
export const MAX_EVIDENCE = 10;

export interface Occurrence {
  ts: number | null;
  sessionId: string | null;
  project: string;
  /** Redacted before storage by `buildFinding`. */
  snippet: string;
  wastedMs?: number;
  wastedTokens?: number;
}

function trendOf(occurrences: Occurrence[], window: { from: number; to: number }): Trend {
  const dated = occurrences.filter((o) => o.ts !== null);
  // Below this, half-over-half movement is noise rather than signal.
  if (dated.length < 4) return "unknown";

  const mid = window.from + (window.to - window.from) / 2;
  if (!Number.isFinite(mid) || window.to <= window.from) return "unknown";

  let recent = 0;
  let older = 0;
  for (const o of dated) {
    if ((o.ts as number) >= mid) recent++;
    else older++;
  }
  if (older === 0) return recent > 0 ? "worsening" : "unknown";
  const ratio = recent / older;
  if (ratio <= 0.6) return "improving";
  if (ratio >= 1.4) return "worsening";
  return "steady";
}

function stalenessOf(lastSeen: number | null, now: number): Staleness {
  if (lastSeen === null) return "active";
  const age = now - lastSeen;
  if (age <= 7 * DAY) return "active";
  if (age <= 30 * DAY) return "recent";
  return "historical";
}

function disclaimerOf(
  lastSeen: number | null,
  now: number,
  staleness: Staleness,
  trend: Trend,
): string | null {
  if (staleness === "historical" && lastSeen !== null) {
    const days = Math.round((now - lastSeen) / DAY);
    return `Last seen ${days} days ago, you may already have moved past this. Shown because it is still inside the analysis window.`;
  }
  if (trend === "improving") {
    return "Occurrences are down in the recent half of this window, you appear to be moving away from this already.";
  }
  return null;
}

/**
 * Demote a finding that has stopped happening. A habit dropped two months ago
 * should not outrank one costing time this week.
 */
function adjustSeverity(base: Severity, staleness: Staleness): Severity {
  if (staleness !== "historical") return base;
  if (base === "high") return "medium";
  if (base === "medium") return "low";
  return base === "low" ? "info" : base;
}

export interface FindingDraft {
  severity: Severity;
  title: string;
  detail: string;
  recommendation: string;
  impact: string;
  learn: string[];
  occurrences: Occurrence[];
  /** Override the derived occurrence count, e.g. for repo-level facts. */
  countOverride?: number;
}

/**
 * Turn raw occurrences into a finding with cost, trend, staleness, and
 * evidence. Every rule goes through here, so temporal honesty and redaction
 * are structural rather than per-rule discipline.
 */
export function buildFinding(rule: Rule, ctx: RuleContext, draft: FindingDraft): Finding {
  const occ = draft.occurrences;
  const dated = occ.map((o) => o.ts).filter((t): t is number => t !== null);

  const firstSeen = dated.length ? Math.min(...dated) : null;
  const lastSeen = dated.length ? Math.max(...dated) : null;
  const sessions = new Set(occ.map((o) => o.sessionId).filter((s): s is string => s !== null)).size;

  const wastedMs = occ.reduce((n, o) => n + (o.wastedMs ?? 0), 0);
  const wastedTokens = occ.reduce((n, o) => n + (o.wastedTokens ?? 0), 0);

  const trend = trendOf(occ, ctx.window);
  const staleness = stalenessOf(lastSeen, ctx.now);

  // Newest examples first: the most useful answer to "show me one".
  const evidence: Evidence[] = [...occ]
    .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
    .slice(0, MAX_EVIDENCE)
    .map((o) => ({
      sessionId: o.sessionId,
      project: o.project,
      ts: o.ts,
      snippet: snippet(o.snippet),
    }));

  return {
    ruleId: rule.id,
    lens: rule.lens,
    severity: adjustSeverity(draft.severity, staleness),
    title: draft.title,
    detail: draft.detail,
    recommendation: draft.recommendation,
    impact: draft.impact,
    learn: draft.learn,
    cost: {
      occurrences: draft.countOverride ?? occ.length,
      sessions,
      wastedMs,
      wastedTokens: wastedTokens > 0 ? wastedTokens : null,
    },
    firstSeen,
    lastSeen,
    trend,
    staleness,
    disclaimer: disclaimerOf(lastSeen, ctx.now, staleness, trend),
    evidence,
  };
}

export function defineRule(rule: Rule): Rule {
  return rule;
}

export function pct(n: number, d: number): number {
  return d <= 0 ? 0 : n / d;
}

export function minutes(ms: number): number {
  return Math.round(ms / 60_000);
}

/** `plural(1,'file')` → "1 file"; `plural(3,'file')` → "3 files". */
export function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n} ${n === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

/** Human duration for prose, so a title never reads "1343 minutes". */
export function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return plural(m, "minute");
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h} hours`;
}

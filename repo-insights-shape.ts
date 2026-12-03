import type { AnalysisReport } from "aidascore";
import type { z } from "zod";
import type { repoInsightsOutputSchema } from "./repo-insights-schema.ts";
import { formatFindingCost } from "./report-shape.ts";

const FINDING_LIMIT = 50;
const CHECK_LIMIT = 50;
const WINDOW_DAYS = 30;
const MAX_SESSIONS_PER_SOURCE = 80;
const SOURCES = ["Claude Code", "Codex", "Cursor"];
const SOURCE_IDS = ["claude", "codex", "cursor"] as const;
const CAVEAT = "No sessions is not a clean bill of health. OpenCode sessions are not included.";

export type RepoInsightsResponse = z.output<typeof repoInsightsOutputSchema>;
type Analysis = NonNullable<RepoInsightsResponse["analysis"]>;
type Warning = Analysis["warnings"][number];

interface SensitiveTextContext {
  paths: readonly string[];
  repositoryName: string | null;
}
interface TextRange {
  start: number;
  end: number;
}

function sensitiveTextContext(report: AnalysisReport): SensitiveTextContext {
  const repo = report.repo;
  if (!repo) return { paths: [], repositoryName: null };
  // Rules interpolate these fields into prose. Redact exact values before
  // lexical path detection, including bare names and paths containing spaces.
  const paths = [
    repo.root,
    ...(repo.agentContextFiles ?? []),
    ...(repo.vendoredPaths ?? []),
    ...(repo.riskyTrackedFiles ?? []),
    ...(repo.largestFiles ?? []).map((file) => file.path),
  ]
    .filter((value) => typeof value === "string" && value.length > 0)
    .sort((first, second) => second.length - first.length);
  return { paths, repositoryName: repo.name || null };
}

function literalRanges(value: string, literal: string, html: readonly TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  let tagIndex = 0;
  let start = value.indexOf(literal);
  while (start !== -1) {
    const end = start + literal.length;
    // Matches and stripped tags are ordered; each tag is visited once per literal.
    while (tagIndex < html.length && html[tagIndex].end <= start) tagIndex++;
    const tag = html[tagIndex];
    const hidden = tag !== undefined && tag.start <= start && end <= tag.end;
    if (!hidden) ranges.push({ start, end });
    start = value.indexOf(literal, start + 1);
  }
  return ranges;
}

function repositoryNameBoundary(value: string, range: TextRange): boolean {
  const previousUnit = value.charCodeAt(range.start - 1);
  const precedingUnit = value.charCodeAt(range.start - 2);
  const previousPair =
    previousUnit >= 0xdc00 &&
    previousUnit <= 0xdfff &&
    precedingUnit >= 0xd800 &&
    precedingUnit <= 0xdbff;
  const previousStart = previousPair ? range.start - 2 : range.start - 1;
  const previous = value.slice(Math.max(0, previousStart), range.start);
  const nextPoint = value.codePointAt(range.end);
  const next = nextPoint === undefined ? "" : String.fromCodePoint(nextPoint);
  const word = /[\p{L}\p{N}\p{M}\p{Pc}\u200c\u200d]/u;
  return !word.test(previous) && !word.test(next);
}

function safeText(value: string, context: SensitiveTextContext, limit = 280): string {
  const html: TextRange[] = [];
  const visible = value.replace(/<[^>]*>/g, (tag: string, start: number) => {
    html.push({ start, end: start + tag.length });
    return " ".repeat(tag.length);
  });
  // All intervals refer to the input: replacement markers must never become input
  // to another sensitive-name or lexical-path pass.
  const ranges = literalRanges(value, "[local path]", html);
  for (const local of context.paths) {
    for (const range of literalRanges(value, local, html)) ranges.push(range);
  }
  if (context.repositoryName) {
    const names = literalRanges(value, context.repositoryName, html);
    for (const range of names) {
      if (repositoryNameBoundary(value, range)) ranges.push(range);
    }
  }
  for (const match of visible.matchAll(/\S+/g)) {
    if (isPathToken(match[0]))
      ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  ranges.sort((first, second) => first.start - second.start || first.end - second.end);
  const merged: TextRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  let end = 0;
  const parts: string[] = [];
  for (const range of merged) {
    parts.push(visible.slice(end, range.start), "[local path]");
    end = range.end;
  }
  parts.push(visible.slice(end));
  return parts.join("").replace(/\s+/g, " ").trim().slice(0, limit);
}
function isPathToken(token: string): boolean {
  // One linear token pass avoids nested path-regex backtracking on long prose.
  if (token.includes("/") || token.includes("\\")) return true;
  const bare = token.replace(/^[`"'([{]+|[`"')\]},;!?.]+$/g, "");
  if (/^\.[\w-]+/.test(bare)) return true;
  const dot = bare.lastIndexOf(".");
  const prefix = bare.slice(0, dot),
    suffix = bare.slice(dot + 1);
  if (dot > 0 && /^[\w@~+.-]+$/.test(prefix) && /^[a-zA-Z][\w-]*(?::\d+(?::\d+)?)?$/.test(suffix))
    return true;
  return false;
}
function nonnegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}
function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
function warningCategory(value: string): Pick<Warning, "source" | "kind"> {
  const prefix = /^(Claude Code|Codex|Cursor):\s*/.exec(value);
  let source: Warning["source"] = null;
  if (prefix?.[1] === "Claude Code") source = "claude";
  if (prefix?.[1] === "Codex") source = "codex";
  if (prefix?.[1] === "Cursor") source = "cursor";
  const body = prefix ? value.slice(prefix[0].length) : value;
  if (source && /^analysed the \d+ most recent of \d+ transcripts\b/.test(body))
    return { source, kind: "truncated" };
  if (/^unreadable transcript\b/.test(body) || (source && /^locate failed\b/.test(body)))
    return { source, kind: "unreadable" };
  if (
    source &&
    (body.startsWith("no ~/") ||
      body === "unavailable" ||
      /^node:sqlite unavailable, Cursor sessions cannot be read$/.test(body))
  )
    return { source, kind: "unavailable" };
  return { source, kind: "analysis" };
}
function analysisSummary(report: AnalysisReport): Analysis | undefined {
  // Older adapters may omit diagnostics. Unknown is not zero.
  if (!Array.isArray(report.warnings)) return undefined;
  const groups = new Map<string, Warning>();
  for (const value of report.warnings) {
    const category = warningCategory(value),
      key = `${category.source}:${category.kind}`;
    const existing = groups.get(key);
    if (existing) existing.count++;
    else groups.set(key, { ...category, count: 1 });
  }
  const sourceSessions: Analysis["sourceSessions"] = [];
  const agents = report.metrics.agents;
  for (const source of SOURCE_IDS) {
    if (agents && Object.hasOwn(agents, source) && count(agents[source]))
      sourceSessions.push({ source, sessions: agents[source] });
  }
  return {
    version: 1,
    totalFindings: report.findings.length,
    totalReadinessChecks: report.readiness?.checks.length ?? 0,
    warningCount: report.warnings.length,
    warnings: [...groups.values()],
    sourceSessions,
  };
}
function summarizeFinding(
  finding: AnalysisReport["findings"][number],
  context: SensitiveTextContext,
): RepoInsightsResponse["findings"][number] {
  const cost = finding.cost;
  const costAvailable =
    cost && count(cost.occurrences) && count(cost.sessions) && nonnegative(cost.wastedMs);
  const labelAvailable = cost && count(cost.occurrences) && nonnegative(cost.wastedMs);
  const summary: RepoInsightsResponse["findings"][number] = {
    ruleId: finding.ruleId,
    lens: finding.lens,
    severity: finding.severity,
    title: safeText(finding.title, context),
    recommendation: safeText(finding.recommendation, context),
    costLabel: labelAvailable
      ? formatFindingCost(cost.wastedMs, cost.occurrences)
      : "Cost unavailable",
  };
  // Absence in older reports remains absent; do not fabricate zero cost/time.
  if (typeof finding.detail === "string") summary.detail = safeText(finding.detail, context, 1200);
  if (typeof finding.impact === "string") summary.impact = safeText(finding.impact, context, 1200);
  if (finding.disclaimer === null) summary.disclaimer = null;
  else if (typeof finding.disclaimer === "string")
    summary.disclaimer = safeText(finding.disclaimer, context, 1200);
  if (costAvailable)
    summary.cost = {
      occurrences: cost.occurrences,
      sessions: cost.sessions,
      wastedMs: cost.wastedMs,
    };
  if (finding.lastSeen === null) summary.lastSeen = null;
  else if (nonnegative(finding.lastSeen)) summary.lastSeen = finding.lastSeen;
  return summary;
}

export function pendingRepoInsights(): RepoInsightsResponse {
  return {
    state: "pending",
    generatedAt: null,
    coverage: null,
    readiness: null,
    findings: [],
    error: null,
  };
}
export function errorRepoInsights(message: string): RepoInsightsResponse {
  return { ...pendingRepoInsights(), state: "error", error: message };
}

/** Send bounded sanitized facts; never transcript evidence, raw warnings or HTML. */
export function summarizeRepoInsights(report: AnalysisReport): RepoInsightsResponse {
  const context = sensitiveTextContext(report),
    analysis = analysisSummary(report);
  return {
    state: "ready",
    generatedAt: report.generatedAt,
    coverage: {
      sessions: report.metrics.sessions,
      scannedRepo: report.repo !== null,
      windowDays: WINDOW_DAYS,
      maxSessionsPerSource: MAX_SESSIONS_PER_SOURCE,
      sources: [...SOURCES],
      caveat: CAVEAT,
    },
    readiness: report.readiness
      ? {
          score: report.readiness.score,
          checks: report.readiness.checks.slice(0, CHECK_LIMIT).map((check) => ({
            label: safeText(check.label, context),
            pass: check.pass,
            note: safeText(check.note, context, 1200),
          })),
        }
      : null,
    findings: report.findings
      .slice(0, FINDING_LIMIT)
      .map((finding) => summarizeFinding(finding, context)),
    ...(analysis ? { analysis } : {}),
    error: null,
  };
}

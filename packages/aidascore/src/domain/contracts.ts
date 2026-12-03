/**
 * Domain contracts.
 *
 * Per V3 rule §4 this file imports nothing, no Node APIs, no adapters, no
 * provider SDKs. Everything here must be testable without touching a disk.
 */

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

/** Not a closed allowlist (V3 §6), adapters self-register under an id. */
export type AgentId = string;

export interface AgentDescriptor {
  id: AgentId;
  /** Display name, e.g. "Claude Code". */
  label: string;
}

// ---------------------------------------------------------------------------
// Normalized session events
// ---------------------------------------------------------------------------

export interface ToolCallEvent {
  k: "tool_call";
  ts: number;
  id: string;
  tool: string;
  /** Primary operand: a shell command, a file path, a glob. */
  arg: string;
  input: Readonly<Record<string, unknown>>;
}

export interface ToolResultEvent {
  k: "tool_result";
  ts: number;
  id: string;
  ok: boolean;
  text: string;
  exitCode: number | null;
}

export interface UserPromptEvent {
  k: "user_prompt";
  ts: number;
  text: string;
  /** 'typed' for a human keystroke, 'sdk' for programmatic. */
  source: string | null;
}

export interface AssistantTextEvent {
  k: "assistant_text";
  ts: number;
  text: string;
}

export interface DenialEvent {
  k: "denial";
  ts: number;
  /** user-rejected | automode-blocked | permission-rule | … */
  kind: string;
}

export interface InterruptEvent {
  k: "interrupt";
  ts: number;
  duringToolUse: boolean;
}

export interface ApiErrorEvent {
  k: "api_error";
  ts: number;
  text: string;
}

export interface UsageEvent {
  k: "usage";
  ts: number;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Context window size when the agent reports it. */
  contextWindow: number | null;
  /**
   * Total tokens occupying the context window for this turn.
   *
   * Computed by each adapter because providers disagree: Codex's
   * `input_tokens` already includes cached input, while Claude reports cache
   * reads and creations separately. Summing the fields uniformly would
   * double-count and yield impossible percentages.
   */
  contextUsed: number;
}

/** A sandbox/approval posture the runtime declared for a turn. */
export interface PolicyEvent {
  k: "policy";
  ts: number;
  name: string;
  value: string;
}

export type SessionEvent =
  | ToolCallEvent
  | ToolResultEvent
  | UserPromptEvent
  | AssistantTextEvent
  | DenialEvent
  | InterruptEvent
  | ApiErrorEvent
  | UsageEvent
  | PolicyEvent;

export type SessionEventKind = SessionEvent["k"];

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface Session {
  id: string;
  agent: AgentId;
  /** Absolute path of the source transcript. Never leaves the machine. */
  source: string;
  cwd: string | null;
  gitBranch: string | null;
  /** Directory basename of cwd; a label, not a path. */
  project: string;
  startedAt: number;
  endedAt: number;
  models: string[];
  events: SessionEvent[];
  /**
   * True when this transcript was produced by Bottleneck Inspector's own intelligence
   * adapter. Excluded from analysis so the tool never measures itself.
   */
  selfGenerated: boolean;
}

// ---------------------------------------------------------------------------
// Repository readiness
// ---------------------------------------------------------------------------

export interface RepoFile {
  /** Path relative to the repo root. */
  path: string;
  bytes: number;
  lines: number;
  ext: string;
  depth: number;
}

export interface RepoProfile {
  root: string;
  /** Repo directory basename. A label, not a path. */
  name: string;
  isGitRepo: boolean;
  fileCount: number;
  totalBytes: number;
  totalLines: number;
  maxDepth: number;
  /** Files over the oversized threshold, largest first. */
  largestFiles: RepoFile[];
  byExtension: Record<string, { files: number; lines: number }>;
  /** Directories holding an outsized share of files. */
  hotDirectories: Array<{ dir: string; files: number }>;

  hasTests: boolean;
  testFileCount: number;
  testCommands: string[];
  buildCommands: string[];
  lintCommands: string[];

  hasReadme: boolean;
  hasLockfile: boolean;
  hasIgnoreFile: boolean;
  /** CLAUDE.md, AGENTS.md, .cursorrules … */
  agentContextFiles: string[];
  /** Workspace/package manifests found, for monorepo detection. */
  packageManifests: string[];
  /** Tracked paths that look generated or vendored. */
  vendoredPaths: string[];
  /** Committed files whose names imply secrets (.env and friends). */
  riskyTrackedFiles: string[];
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export type LensId = "security" | "practices" | "effectiveness" | "repo" | "learning";

export const LENS_IDS: LensId[] = ["security", "practices", "effectiveness", "repo", "learning"];

export type Severity = "high" | "medium" | "low" | "info";

export const SEVERITY_RANK: Record<Severity, number> = {
  high: 0,
  medium: 1,
  low: 2,
  info: 3,
};

export interface Evidence {
  sessionId: string | null;
  project: string;
  ts: number | null;
  /** Redacted, human-readable proof. Never raw file contents. */
  snippet: string;
}

/**
 * Whether a pattern is still happening.
 *
 * A finding drawn from a 90-day window may describe a habit the developer
 * already dropped. Reporting that as a current problem is both wrong and
 * annoying, so every finding states when it was last observed and which way
 * it is moving.
 */
export type Trend = "improving" | "worsening" | "steady" | "unknown";

export type Staleness = "active" | "recent" | "historical";

/**
 * Every finding must carry a cost. A recommendation that cannot state what it
 * costs in wasted minutes or repeat count is not falsifiable, and does not
 * ship. See Requirements §11.
 */
export interface Cost {
  /** Times the pattern occurred. */
  occurrences: number;
  /** Distinct sessions affected. */
  sessions: number;
  /** Estimated wasted wall-clock, derived from real event timestamps. */
  wastedMs: number;
  /** Tokens attributable to the pattern, when measurable. */
  wastedTokens: number | null;
}

export interface Finding {
  ruleId: string;
  lens: LensId;
  severity: Severity;
  title: string;
  /** What was observed, factually. */
  detail: string;
  /** What to do about it. */
  recommendation: string;
  /** Why this harms agent performance specifically. */
  impact: string;
  learn: string[];
  cost: Cost;

  /** Epoch ms of the earliest and latest occurrence. */
  firstSeen: number | null;
  lastSeen: number | null;
  /** Occurrences in the recent half of the window vs the older half. */
  trend: Trend;
  staleness: Staleness;
  /**
   * Set when the pattern has stopped or is fading, e.g. "Last seen 41 days
   * ago, you may already have moved past this." Rendered verbatim.
   */
  disclaimer: string | null;

  /**
   * Retained so a user can ask for examples on demand. Capped, redacted, and
   * never raw file contents.
   */
  evidence: Evidence[];
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export interface Metrics {
  sessions: number;
  agents: Record<AgentId, number>;
  projects: number;
  /**
   * Sum of session spans. Not "time spent": a session left open overnight
   * counts its idle hours, and parallel agents double-count wall clock.
   * Kept for completeness, but never presented as time worked.
   */
  totalDurationMs: number;
  /** Median session span, robust to both of the distortions above. */
  medianSessionMs: number;
  userPrompts: number;
  toolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  denials: number;
  interrupts: number;
  apiErrors: number;
  /** Mean assistant turns between human interventions. Higher is better. */
  turnsPerIntervention: number;
  /** 0–100. Deterministic, not a personality score. */
  automationIndex: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    /**
     * cacheRead / (cacheRead + cacheWrite), computed only over agents that
     * actually report cache writes.
     *
     * Null when no agent in the set reports them, Codex always sends
     * `cache_write_input_tokens: 0`, which would otherwise render as a
     * flattering and entirely fictional 100% reuse.
     */
    cacheHitRate: number | null;
  };
  topTools: Array<{ tool: string; count: number }>;
  /** Wall-clock hour histogram, 0–23, local time. */
  hourHistogram: number[];
}

// ---------------------------------------------------------------------------
// Analysis input / output
// ---------------------------------------------------------------------------

export type AnalysisMode = "light" | "analysis" | "deep";

export interface Scope {
  /** 'project' restricts to sessions whose cwd is under path. */
  kind: "project" | "all";
  path: string | null;
}

export interface AnalyzeInput {
  scope: Scope;
  mode: AnalysisMode;
  /** Epoch ms lower bound. */
  since: number | null;
  agents: AgentId[] | null;
  lenses: LensId[] | null;
  /** Cap on sessions parsed, newest first. Guards an 11 GB corpus. */
  maxSessions: number | null;
}

/**
 * A concrete file change that resolves one or more findings.
 *
 * Findings describe a problem; artifacts are the fix, expressed as something
 * that can actually be applied and then re-measured on the next run. Generated
 * deterministically from findings, never by an LLM, so applying one is
 * reviewable and reproducible.
 */
export interface Artifact {
  /** Path relative to the repository root. */
  path: string;
  kind: "agent-context" | "permissions" | "ignore";
  action: "create" | "update";
  /** What is added, rendered for review before anything is written. */
  preview: string;
  /** Why this change, in one line. */
  rationale: string;
  /** Findings this resolves. */
  ruleIds: string[];
}

/**
 * Something the data shows is going well.
 *
 * A report that only lists problems reads as an indictment. Strengths are
 * earned the same way findings are, each carries the number behind it, and
 * they are computed from the same thresholds the rules use, so a metric is
 * either a strength or a gap and never both.
 */
export interface Strength {
  id: string;
  title: string;
  /** The number that earned it. */
  stat: string;
  detail: string;
}

/**
 * One goal, derived from the single most expensive finding.
 *
 * Deliberately one: a list of twelve improvements is a list nobody acts on.
 */
export interface Goal {
  ruleId: string;
  headline: string;
  current: string;
  target: string;
  why: string;
  firstStep: string;
  /** Epoch ms. When re-running would show whether it moved. */
  remeasureOn: number;
  command: string;
}

/**
 * A descriptive trait of how someone works with agents.
 *
 * Descriptive, never an archetype: it states what the data shows and the
 * number behind it. "You work in long sessions, median 34m" is an
 * observation; "You are an Architect" is a horoscope.
 */
export interface StyleTrait {
  label: string;
  stat: string;
  detail: string;
}

/** A true, cheerful number. No judgement attached. */
export interface FunFact {
  headline: string;
  stat: string;
  detail: string;
}

/** One yes/no property of a repo, with the number behind it. */
export interface ReadinessCheck {
  label: string;
  pass: boolean;
  note: string;
}

/**
 * How ready a repository is for an agent to work in it autonomously.
 * Score is the weighted share of checks passed, reproducible, not a grade.
 */
export interface RepoReadiness {
  score: number;
  checks: ReadinessCheck[];
}

/**
 * Where authority currently sits.
 *
 * The question this answers is not "did you build an AI setup" but "do you
 * own it", what runs without asking you, what still comes back for a
 * decision, and which levers are yours to move.
 */
export interface Ownership {
  /** Authority you have handed to the agent. */
  delegated: StyleTrait[];
  /** Authority you kept, and how often you exercised it. */
  retained: StyleTrait[];
}

/** Per-model usage, aggregated across the window. */
export interface ModelStat {
  model: string;
  /** Vendor inferred from the model id, for grouping and colour. */
  vendor: string;
  sessions: number;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  /** Share of total tokens, 0–1. */
  share: number;
}

/** One bucket of a stacked time series. */
export interface SeriesBucket {
  /** Bucket start, epoch ms. */
  at: number;
  /** Value per series key. */
  values: Record<string, number>;
}

export interface StackedSeries {
  /** Series keys in fixed order, colour follows the key, never the rank. */
  keys: string[];
  buckets: SeriesBucket[];
}

export interface ModelStats {
  models: ModelStat[];
  totalTokens: number;
  /** Weekly token usage per model. */
  overTime: StackedSeries;
  /** Weekly tool-call share per tool. */
  toolsOverTime: StackedSeries;
}

/**
 * Token-usage tier over the trailing 30 days.
 *
 * A ladder people can place themselves on and share. It measures volume only,
 * and volume is not skill, the copy says so, because a tier that implies
 * seniority would be both wrong and obnoxious.
 */
export interface Tier {
  id: string;
  label: string;
  /** Lower bound in tokens. */
  min: number;
  max: number | null;
  blurb: string;
  /** Tokens actually used in the trailing 30 days. */
  tokens: number;
  /** Progress toward the next tier, 0–1. Null at the top. */
  progress: number | null;
  next: string | null;
}

/** An achievement, earned or still open. */
export interface Badge {
  id: string;
  label: string;
  description: string;
  earned: boolean;
  /** The number behind it, whether earned or not. */
  stat: string;
}

/**
 * A descriptive summary of how someone works, chosen from measured axes.
 *
 * Explicitly not a personality test: the evidence that selected it is shown
 * alongside, and it describes the working pattern rather than the person.
 */
export interface Archetype {
  name: string;
  tagline: string;
  /** The measurements that selected this over the alternatives. */
  evidence: string[];
  /** Inline SVG id for the illustration. */
  art: string;
}

/** Re-exported from application/failure-modes so the report type is complete. */
export interface FailureMode {
  n: number;
  group: "repo" | "practice" | "articulation";
  title: string;
  why: string;
  present: boolean;
  stat: string;
  opens: string;
}

export interface CurriculumItem {
  topic: string;
  /** The finding that put this on the list. */
  because: string;
}

export interface AnalysisReport {
  schemaVersion: 1;
  mode: AnalysisMode;
  scope: Scope;
  generatedAt: number;
  window: { from: number | null; to: number | null };
  metrics: Metrics;
  repo: RepoProfile | null;
  findings: Finding[];
  /** Proposed file changes. Never written unless the user passes --fix. */
  artifacts: Artifact[];
  /** What the data shows is working. */
  strengths: Strength[];
  /** How this person works with agents, descriptively. */
  style: StyleTrait[];
  funFacts: FunFact[];
  readiness: RepoReadiness | null;
  ownership: Ownership;
  modelStats: ModelStats;
  tier: Tier | null;
  badges: Badge[];
  archetype: Archetype | null;
  failureModes: FailureMode[];
  /** The single highest-value thing to change, or null if nothing stands out. */
  goal: Goal | null;
  curriculum: CurriculumItem[];
  /** Present only for modes that ran an intelligence adapter. */
  guidance: Guidance | null;
  /** Non-fatal problems: unreadable transcripts, skipped adapters. */
  warnings: string[];
}

export interface GuidanceItem {
  title: string;
  why: string;
  /** Rule ids this interpretation is grounded in. */
  groundedIn: string[];
}

export interface Guidance {
  producedBy: string;
  summary: string;
  priorities: GuidanceItem[];
  curriculum: GuidanceItem[];
}

/**
 * Ports owned by the application (V3 §6).
 *
 * Adapters implement these. Provider admission is capability- and
 * conformance-based: any CLI or transcript format that satisfies the contract
 * and passes the shared conformance suite may participate. No agent brand is a
 * mandatory core dependency.
 */

import type {
  AgentDescriptor,
  AnalysisReport,
  Finding,
  Guidance,
  Metrics,
  RepoProfile,
  Scope,
  Session,
  SessionEvent,
} from "../domain/index.js";

export interface Availability {
  available: boolean;
  /** Version string when the adapter can determine one. */
  version: string | null;
  /** Why it is unavailable, for the warnings channel. */
  reason: string | null;
}

export interface TranscriptRef {
  /** Absolute path to the transcript file. */
  path: string;
  /** Last modified, epoch ms. Drives incremental indexing. */
  mtime: number;
  bytes: number;
}

export interface LocateOptions {
  scope: Scope;
  since: number | null;
}

/**
 * Reads one agent's on-disk transcripts and normalizes them.
 * Parsing is streamed: single transcripts reach 200 MB+.
 */
export interface TranscriptAdapter {
  readonly descriptor: AgentDescriptor;
  detect(): Promise<Availability>;
  locate(opts: LocateOptions): Promise<TranscriptRef[]>;
  /** Returns null when the file holds no usable session. */
  parse(ref: TranscriptRef): Promise<Session | null>;
}

/**
 * Static analysis of a working tree, used by the repo-readiness lens.
 * Reads metadata and line counts only, never file contents into a report.
 */
export interface RepoScanner {
  scan(root: string): Promise<RepoProfile | null>;
}

export interface GitFacts {
  isRepo: boolean;
  commitsInWindow: number;
  filesTouched: number;
  /** Commits whose changes were reverted or rewritten within the window. */
  revertedCommits: number;
}

export interface GitReader {
  facts(root: string, from: number, to: number): Promise<GitFacts>;
}

/**
 * Repository *shape*, the numeric profile with every name removed.
 *
 * Deliberately not `Omit<RepoProfile, 'root'>`: the repo's own directory name
 * is usually a product or client name, and script names like `deploy:acme` leak
 * the same way. Only counts and fixed, well-known filenames survive.
 */
export interface RepoShape {
  isGitRepo: boolean;
  fileCount: number;
  totalBytes: number;
  totalLines: number;
  maxDepth: number;
  /** Line counts of the largest files, without their paths. */
  largestFileLines: number[];
  byExtension: Record<string, { files: number; lines: number }>;
  /** File counts of the most crowded directories, without their names. */
  hotDirectoryCounts: number[];
  hasTests: boolean;
  testFileCount: number;
  testCommandCount: number;
  buildCommandCount: number;
  lintCommandCount: number;
  hasReadme: boolean;
  hasLockfile: boolean;
  hasIgnoreFile: boolean;
  /** Fixed, well-known filenames only (CLAUDE.md, AGENTS.md …). */
  agentContextFiles: string[];
  packageManifests: string[];
  vendoredPathCount: number;
  riskyTrackedFileCount: number;
}

/**
 * The bounded evidence capsule (V3 §5): the only thing an intelligence
 * adapter ever sees. Contains derived signals, never transcripts, file
 * contents, paths, prompts, or diffs.
 */
export interface EvidenceCapsule {
  mode: string;
  window: { from: number | null; to: number | null };
  metrics: Metrics;
  repo: RepoShape | null;
  findings: Array<Pick<Finding, "ruleId" | "lens" | "severity" | "title" | "cost">>;
  /** Redacted command shapes, e.g. "git push --force". Deep mode only. */
  commandShapes: Array<{ shape: string; count: number; failed: number }>;
}

export interface CompletionRequest {
  /** System framing for the CLI adapter. */
  system: string;
  /** The capsule, serialized. Nothing else is sent. */
  capsule: EvidenceCapsule;
  /** JSON Schema the response must satisfy. */
  schema: Record<string, unknown>;
  timeoutMs: number;
}

/**
 * Runs inference through a locally installed, already-authenticated agent CLI.
 * Bottleneck Inspector never holds an API key and never opens a network socket itself.
 *
 * Adapters MUST invoke their CLI at minimum authority (no tools, read-only
 * sandbox) and MUST mark their runs so the discovery layer can exclude the
 * transcripts they generate.
 */
export interface IntelligenceAdapter {
  readonly id: string;
  readonly label: string;
  detect(): Promise<Availability>;
  complete(req: CompletionRequest): Promise<Guidance>;
}

/** Incremental index. A disposable projection (V3 §7), never authoritative. */
export interface IndexStore {
  get(key: string): Promise<{ mtime: number; value: unknown } | null>;
  put(key: string, mtime: number, value: unknown): Promise<void>;
  flush(): Promise<void>;
}

export interface ReportWriter {
  readonly id: string;
  render(report: AnalysisReport): string;
}

export interface Clock {
  now(): number;
}

export interface Logger {
  debug(msg: string): void;
  warn(msg: string): void;
  progress(msg: string): void;
}

export interface SessionSource {
  adapters: TranscriptAdapter[];
}

/** Everything the application needs, injected by the composition root. */
export interface AnalysisDependencies {
  transcripts: TranscriptAdapter[];
  repo: RepoScanner;
  git: GitReader;
  intelligence: IntelligenceAdapter[];
  index: IndexStore | null;
  clock: Clock;
  logger: Logger;
}

export type { SessionEvent };

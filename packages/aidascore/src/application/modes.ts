import type { AnalysisMode } from "../domain/index.js";
import { SELF_MARKER } from "../adapters/intelligence/marker.js";

/**
 * The egress contract.
 *
 * This table is the single authority on what may leave the machine in each
 * mode, and it is printable (`aidascore egress`) so the claim is auditable
 * rather than asserted. Comparable tools have promised "your code never leaves
 * your machine" while uploading code excerpts, file paths, and commit
 * messages; the guard against that here is that no code path can send
 * anything the capsule builder did not construct.
 *
 * In every mode, inference runs through a locally installed, already
 * authenticated agent CLI. Bottleneck Inspector holds no API key and opens no socket.
 */
export interface ModePolicy {
  mode: AnalysisMode;
  label: string;
  /** Run an intelligence adapter at all. */
  intelligence: boolean;
  /** Read local git commit counts for aggregate correlation. */
  gitCorrelation: boolean;
  /** Include redacted command shapes in the capsule. */
  commandShapes: boolean;
  /** Requires a signed-in account. Light never does. */
  requiresAccount: boolean;
  system: string;
  timeoutMs: number;
  /** Plain-language description of what leaves the machine. */
  egress: string[];
}

const SYSTEM_BASE = `${SELF_MARKER}
You are analysing a developer's AI coding sessions for Bottleneck Inspector.

You are given a bounded evidence capsule: aggregate metrics and deterministic
rule findings. You will not receive source code, file contents, file paths,
prompts, diffs, or commit messages, and you must not ask for them.

Rules you must follow:
- Never restate or recompute a number. All arithmetic is already done and is
  authoritative. Your job is interpretation, prioritisation, and tradeoffs.
- Ground every point in the ruleId values you were given. If a claim is not
  supported by a finding in the capsule, do not make it.
- Do not infer personality, character, or a developer archetype. Describe the
  work, not the worker.
- Respect the staleness field. A finding marked historical describes something
  the developer may already have stopped doing; say so rather than presenting
  it as current.
- Be specific and brief. No filler, no praise.

Return only the JSON object required by the schema.`;

export const MODE_POLICY: Record<AnalysisMode, ModePolicy> = {
  light: {
    mode: "light",
    label: "Light",
    intelligence: false,
    gitCorrelation: false,
    commandShapes: false,
    requiresAccount: false,
    system: "",
    timeoutMs: 0,
    egress: ["Nothing. No network call is made in this mode."],
  },
  analysis: {
    mode: "analysis",
    label: "Analysis",
    intelligence: true,
    gitCorrelation: true,
    commandShapes: false,
    requiresAccount: true,
    system: SYSTEM_BASE,
    timeoutMs: 120_000,
    egress: [
      "Aggregate metrics: counts, rates, durations, token totals.",
      "Rule findings: rule id, lens, severity, title, and cost.",
      "Repository shape: file counts, line counts, extension mix.",
      "Sent only to the local agent CLI you are already signed in to.",
    ],
  },
  deep: {
    mode: "deep",
    label: "Deep",
    intelligence: true,
    gitCorrelation: true,
    commandShapes: true,
    requiresAccount: true,
    system: SYSTEM_BASE,
    timeoutMs: 240_000,
    egress: [
      "Everything in Analysis mode.",
      "Redacted command shapes: program and flags only, operands removed.",
      "Aggregate git counts: commits and files touched in the window.",
      "Sent only to the local agent CLI you are already signed in to.",
    ],
  },
};

/** Fields that must never appear in a capsule, in any mode. */
export const NEVER_SENT: string[] = [
  "file contents or code excerpts",
  "file paths or directory names",
  "prompt or message text",
  "commit messages, diffs, or author identities",
  "credentials, environment values, or tokens",
  "transcript files of any kind",
];

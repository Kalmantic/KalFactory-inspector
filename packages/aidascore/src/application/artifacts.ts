/**
 * Turns findings into applyable file changes.
 *
 * Deterministic by design: no LLM writes a line of this. A config change the
 * user is asked to apply must be reviewable, reproducible, and identical on
 * every run, which a generated one is not.
 *
 * Everything emitted here is idempotent, Bottleneck Inspector writes inside a marked
 * block it owns, so applying twice changes nothing and hand-edits outside the
 * block always survive.
 */

import type { Artifact, Finding, RepoProfile } from "../domain/index.js";

export const BLOCK_BEGIN = "<!-- aidascore:begin -->";
export const BLOCK_END = "<!-- aidascore:end -->";

/**
 * Marker pairs written by earlier releases.
 *
 * Idempotence is a promise about files that already exist, so it has to survive
 * a rename: a repo fixed under the old name carries the old markers, and a
 * writer that only recognises the new ones would append a second block instead
 * of replacing the first. Written with the current pair, matched against every
 * pair we have ever written.
 */
export const LEGACY_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ["<!-- proaicoder:begin -->", "<!-- proaicoder:end -->"],
];

/** The ignore-file header, and the headers earlier releases wrote. */
export const IGNORE_HEADER = "# aidascore: generated and vendored paths";
export const LEGACY_IGNORE_HEADERS = ["# proaicoder: generated and vendored paths"];

/** A guidance line for the agent context file, keyed by the rule it fixes. */
interface ContextLine {
  ruleId: string;
  line: string;
}

const CONTEXT_LINES: ContextLine[] = [
  {
    ruleId: "practices/write-before-read",
    line: "Read a file before editing it. Edits to unread files are rejected and cost a full round trip.",
  },
  {
    ruleId: "effectiveness/shell-over-native-tools",
    line: "Use the built-in search and read tools rather than shelling out to `find`, `grep`, `cat`, or `ls`. Reserve the shell for running things.",
  },
  {
    ruleId: "practices/unverified-changes",
    line: "Run the verification command after making edits. Do not report work as done without it.",
  },
  {
    ruleId: "practices/repeated-failure-loop",
    line: "If a command fails twice the same way, stop and diagnose instead of retrying. Report what is missing rather than guessing.",
  },
  {
    ruleId: "practices/file-thrash",
    line: "Plan an edit before making it. If a file needs a fourth revision in one session, stop and re-state the approach first.",
  },
  {
    ruleId: "repo/oversized-files",
    line: "Read specific line ranges in large files rather than loading whole files into context.",
  },
  {
    ruleId: "effectiveness/context-window-pressure",
    line: "Keep large command output out of context: filter, head, or count rather than printing everything.",
  },
  {
    ruleId: "security/environment-dumped",
    line: "Never print secret values. To check configuration, list key names only (`cut -d= -f1 .env`).",
  },
];

/** Deny rules, keyed by the finding that justifies them. */
const DENY_RULES: Array<{ ruleId: string; deny: string[] }> = [
  {
    ruleId: "security/destructive-commands",
    deny: [
      "Bash(git push:*--force*)",
      "Bash(git reset:*--hard*)",
      "Bash(rm:*-rf*)",
      "Bash(chmod:*777*)",
    ],
  },
  {
    ruleId: "security/unverified-remote-code",
    deny: ["Bash(curl:*|*sh*)", "Bash(wget:*|*sh*)"],
  },
  {
    ruleId: "security/environment-dumped",
    deny: ["Read(./.env)", "Read(./.env.*)", "Bash(printenv:*)"],
  },
  {
    ruleId: "repo/secrets-in-working-tree",
    deny: ["Read(./.env)", "Read(./*.pem)", "Read(./credentials.json)"],
  },
];

function firedRules(findings: Finding[]): Set<string> {
  // A finding that has stopped happening does not justify a config change.
  return new Set(findings.filter((f) => f.staleness !== "historical").map((f) => f.ruleId));
}

function contextArtifact(findings: Finding[], repo: RepoProfile): Artifact | null {
  const fired = firedRules(findings);
  const lines = CONTEXT_LINES.filter((l) => fired.has(l.ruleId));

  // Only document verification when something actually went wrong for want of
  // it. Emitting it unconditionally would produce a "fix" with no finding
  // behind it, which is the horoscope failure this tool exists to avoid.
  const needsVerify = fired.has("repo/not-independently-verifiable");
  const skippedVerify = fired.has("practices/unverified-changes");
  const verifyCommand = skippedVerify
    ? (repo.testCommands[0] ?? repo.buildCommands[0] ?? null)
    : null;
  const ruleIds = lines.map((l) => l.ruleId);

  const body: string[] = [];

  if (verifyCommand) {
    body.push(`## Verification`, ``, `Run \`npm run ${verifyCommand}\` after making changes.`, ``);
    ruleIds.push("practices/unverified-changes");
  } else if (needsVerify) {
    body.push(
      `## Verification`,
      ``,
      `<!-- TODO: this repo has no test or build command. Add one that exits`,
      `     non-zero on failure and finishes in under a minute, then name it`,
      `     here. Agents cannot self-correct without it. -->`,
      ``,
    );
    ruleIds.push("repo/not-independently-verifiable");
  }

  if (lines.length > 0) {
    body.push(`## Working agreements`, ``);
    for (const l of lines) body.push(`- ${l.line}`);
    body.push("");
  }

  if (fired.has("repo/unnavigable-structure")) {
    const top = repo.hotDirectories.slice(0, 6);
    body.push(`## Directory map`, ``);
    for (const d of top) body.push(`- \`${d.dir}/\`, ${d.files} files`);
    body.push(
      ``,
      `<!-- TODO: replace the file counts above with what each`,
      `     directory is for. -->`,
      ``,
    );
    ruleIds.push("repo/unnavigable-structure");
  }

  if (body.length === 0) return null;

  const existing = repo.agentContextFiles[0];
  const path = existing ?? "CLAUDE.md";
  const preview = [
    BLOCK_BEGIN,
    `<!-- Generated by Bottleneck Inspector. Edit freely; this block is rewritten on`,
    `     each --fix run. Content outside it is never touched. -->`,
    "",
    ...body,
    BLOCK_END,
  ].join("\n");

  return {
    path,
    kind: "agent-context",
    action: existing ? "update" : "create",
    preview,
    rationale: existing
      ? "Records the corrections you are currently repeating by hand, so they stop recurring."
      : "This repo has no agent context file, so every session rediscovers its conventions.",
    ruleIds: [...new Set(ruleIds)],
  };
}

function permissionsArtifact(findings: Finding[]): Artifact | null {
  const fired = firedRules(findings);
  const deny = new Set<string>();
  const ruleIds: string[] = [];

  for (const rule of DENY_RULES) {
    if (!fired.has(rule.ruleId)) continue;
    for (const d of rule.deny) deny.add(d);
    ruleIds.push(rule.ruleId);
  }
  if (deny.size === 0) return null;

  const preview = JSON.stringify({ permissions: { deny: [...deny].sort() } }, null, 2);

  return {
    path: ".claude/settings.json",
    kind: "permissions",
    action: "update",
    preview,
    rationale:
      "Blocks the irreversible and credential-exposing operations observed in your sessions, while leaving the safe forms allowed.",
    ruleIds,
  };
}

function ignoreArtifact(findings: Finding[], repo: RepoProfile): Artifact | null {
  const fired = firedRules(findings);
  if (!fired.has("repo/generated-content-tracked")) return null;
  if (repo.vendoredPaths.length === 0) return null;

  const entries = repo.vendoredPaths.map((p) => `${p.replace(/\/$/, "")}/`);
  const preview = [
    "# aidascore: generated and vendored paths, kept out of agent search",
    ...entries,
  ].join("\n");

  return {
    path: ".gitignore",
    kind: "ignore",
    action: repo.hasIgnoreFile ? "update" : "create",
    preview,
    rationale:
      "Keeps build output out of code search, so the agent stops matching and editing generated files.",
    ruleIds: ["repo/generated-content-tracked"],
  };
}

/**
 * Build the full set of proposed changes.
 * Returns empty when the analysis was not scoped to a single repository —
 * there is no unambiguous place to write.
 */
export function buildArtifacts(findings: Finding[], repo: RepoProfile | null): Artifact[] {
  if (!repo) return [];
  return [
    contextArtifact(findings, repo),
    permissionsArtifact(findings),
    ignoreArtifact(findings, repo),
  ].filter((a): a is Artifact => a !== null);
}

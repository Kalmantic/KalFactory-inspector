/**
 * Why agents fail you, 25 checks in three groups.
 *
 * Not a listicle. Every point is evaluated against this machine's transcripts
 * and reports which side of the line you are on, with the number. A point that
 * cannot be measured is not in the list.
 *
 * The three groups are the three places it goes wrong, in the order they cost
 * you most: the repository the agent works in, the practices around the work,
 * and how the work is asked for.
 */

import type { FailureMode, Metrics, RepoProfile, Session } from "../domain/index.js";

export type { FailureMode };

export type FailureGroup = FailureMode["group"];

export const GROUP_LABEL: Record<FailureGroup, string> = {
  repo: "The repository is working against them",
  practice: "The practices around the work",
  articulation: "How the work is asked for",
};

export const GROUP_BLURB: Record<FailureGroup, string> = {
  repo: "An agent can only be as autonomous as the codebase lets it be. These are properties of the repo, not of you.",
  practice:
    "What happens around the edit: whether it gets checked, whether failure gets diagnosed, whether anything is remembered.",
  articulation:
    "The cheapest fixes on this page. Most corrections are constraints that arrived after the work instead of before it.",
};

/** Measured shape of how work is asked for. */
interface PromptShape {
  prompts: number;
  avgPromptChars: number;
  correctionShare: number;
  followUpShare: number;
  oneLineShare: number;
  /** Requests naming a file, path, or symbol. */
  anchoredShare: number;
  /** Requests stating how the result will be judged. */
  acceptanceShare: number;
}

const CORRECTION =
  /\b(?:no,|nope|not that|instead|actually|i said|i meant|revert|undo|don't|do not|stop|wrong|that's not)\b/i;

/** A prompt that names a file, a path, or a symbol has an anchor to work from. */
const HAS_ANCHOR =
  /[\w-]+\.(?:ts|tsx|js|jsx|py|go|rs|java|rb|md|json|yaml|yml|sql|css|html)\b|\/[\w.-]+\/|`[^`]+`/;

/** A prompt that says how it will be judged. */
const HAS_ACCEPTANCE =
  /\b(?:so that|should|must|expect|acceptance|verify|test passes|until|make sure|ensure)\b/i;

function measurePrompts(sessions: Session[]): PromptShape {
  let prompts = 0;
  let chars = 0;
  let corrections = 0;
  let followUps = 0;
  let oneLine = 0;
  let anchored = 0;
  let accepted = 0;

  for (const s of sessions) {
    let sawAssistant = false;
    for (const e of s.events) {
      if (e.k === "assistant_text") {
        sawAssistant = true;
        continue;
      }
      if (e.k !== "user_prompt") continue;

      const t = e.text.trim();
      if (!t) continue;
      prompts++;
      chars += t.length;
      if (!t.includes("\n")) oneLine++;
      if (CORRECTION.test(t)) corrections++;
      if (sawAssistant) followUps++;
      if (HAS_ANCHOR.test(t)) anchored++;
      if (HAS_ACCEPTANCE.test(t)) accepted++;
      sawAssistant = false;
    }
  }

  const denom = Math.max(prompts, 1);
  return {
    prompts,
    avgPromptChars: Math.round(chars / denom),
    correctionShare: corrections / denom,
    followUpShare: followUps / denom,
    oneLineShare: oneLine / denom,
    anchoredShare: anchored / denom,
    acceptanceShare: accepted / denom,
  };
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function buildFailureModes(
  m: Metrics,
  sessions: Session[],
  repo: RepoProfile | null,
  firedRules: Set<string>,
): FailureMode[] {
  const p = measurePrompts(sessions);
  const fired = firedRules;
  const out: FailureMode[] = [];
  let n = 0;

  const add = (
    group: FailureGroup,
    title: string,
    why: string,
    present: boolean,
    stat: string,
    opens: string,
  ): void => {
    out.push({ n: ++n, group, title, why, present, stat, opens });
  };

  // ---- The repository ----------------------------------------------------
  add(
    "repo",
    "Nothing proves a change worked",
    "Without one command that passes or fails, an agent cannot check its own work. It either guesses or hands you something unverified.",
    fired.has("repo/not-independently-verifiable") ||
      (repo !== null && repo.testCommands.length === 0),
    repo
      ? `${repo.testCommands.length} verification commands, ${repo.testFileCount} test files`
      : "scope a project to measure",
    "Add one command that exits non-zero on failure and finishes in under a minute.",
  );

  add(
    "repo",
    "Conventions live only in your head",
    "Every session rediscovers how the project is built and pays for that discovery again in tokens.",
    fired.has("repo/no-agent-context"),
    repo ? repo.agentContextFiles.join(", ") || "no context file" : "scope a project to measure",
    "Write the verification command, the directory map, and your repeated corrections into a context file.",
  );

  add(
    "repo",
    "Files are too big to hold",
    "A 3,000-line file is read whole for a ten-line change, and read again after each edit. It crowds out the task.",
    fired.has("repo/oversized-files"),
    repo
      ? `${repo.largestFiles.filter((f) => f.lines >= 800).length} files over 800 lines`
      : "scope a project to measure",
    "Split the files the agent touches most, largest first.",
  );

  add(
    "repo",
    "The tree cannot be navigated",
    "With no map, the agent finds code by repeated search, and each search returns results it must read to evaluate.",
    fired.has("repo/unnavigable-structure"),
    repo
      ? `${repo.fileCount.toLocaleString()} files, nested ${repo.maxDepth} deep`
      : "scope a project to measure",
    "Document what each top-level directory is for.",
  );

  add(
    "repo",
    "Generated output sits in the search path",
    "Matches inside build output send the agent editing artefacts that the next build overwrites.",
    fired.has("repo/generated-content-tracked"),
    repo
      ? `${repo.vendoredPaths.length} generated paths in the tree`
      : "scope a project to measure",
    "Ignore build output, and confirm the ignore file actually covers it.",
  );

  add(
    "repo",
    "Credential files are readable",
    "An agent exploring a repo reads config as a matter of course, and everything it reads reaches the model.",
    fired.has("repo/secrets-in-working-tree"),
    repo ? `${repo.riskyTrackedFiles.length} secret-bearing files` : "scope a project to measure",
    "Add a deny rule for .env and key files.",
  );

  add(
    "repo",
    "Setup is not reproducible",
    "Without a lockfile the agent may install versions that differ from yours, producing failures that reproduce for it and not for you.",
    repo !== null && (!repo.hasLockfile || !repo.hasReadme),
    repo
      ? `${repo.hasReadme ? "README" : "no README"}, ${repo.hasLockfile ? "lockfile" : "no lockfile"}`
      : "scope a project to measure",
    "Commit a lockfile and a README covering install, run, and test.",
  );

  // ---- The practices -----------------------------------------------------
  add(
    "practice",
    "Code changes without ever being run",
    "Unverified edits are where agent work quietly diverges from working code. The failure surfaces later, when the context is gone.",
    fired.has("practices/unverified-changes"),
    `${m.sessions} sessions analysed`,
    "Require a test or build run after edits, in the context file.",
  );

  add(
    "practice",
    "The same command fails on repeat",
    "Every retry re-sends the full context while information gained stays at zero. This is the most expensive pattern measured.",
    fired.has("practices/repeated-failure-loop"),
    fired.has("practices/repeated-failure-loop") ? "stuck loops observed" : "no stuck loops",
    "Interrupt on the second identical failure and supply the missing fact yourself.",
  );

  add(
    "practice",
    "One file is rewritten again and again",
    "Converging by trial and error rather than from a settled plan. Cost grows with file size while the useful diff stays small.",
    fired.has("practices/file-thrash"),
    fired.has("practices/file-thrash")
      ? "files rewritten 5+ times in a session"
      : "no thrash observed",
    "Stop at the third revision and re-state the approach before continuing.",
  );

  add(
    "practice",
    "Edits are attempted before reading",
    "Each rejection costs a full turn: the failed call, the recovery read, then the retry.",
    fired.has("practices/write-before-read"),
    fired.has("practices/write-before-read") ? "blocked edits observed" : "none observed",
    "State in the context file that files must be read before being edited.",
  );

  add(
    "practice",
    "Search goes through the shell",
    "Shell output arrives unbounded, so one wide search can flood the context window. Native tools page and cap.",
    fired.has("effectiveness/shell-over-native-tools"),
    `${m.toolCalls.toLocaleString()} actions analysed`,
    "Reserve the shell for running things; use the built-in search and read tools.",
  );

  add(
    "practice",
    "Sessions run to the context ceiling",
    "Near the limit, compaction silently drops earlier detail. Quality degrades before any error is raised.",
    fired.has("effectiveness/context-window-pressure"),
    fired.has("effectiveness/context-window-pressure")
      ? "sessions past 80% of the window"
      : "clear of the ceiling",
    "Split work at natural boundaries and keep large dumps out of context.",
  );

  add(
    "practice",
    "Tool calls fail often",
    "A failed call costs the same context as a successful one and returns nothing.",
    m.toolErrorRate >= 0.12,
    `${pct(m.toolErrorRate)} of tool calls fail`,
    "Read the failures as a group. They usually collapse into two or three causes.",
  );

  add(
    "practice",
    "The sandbox is switched off",
    "The sandbox is what bounds the blast radius when an agent misreads a command. Without it the boundary is your machine.",
    fired.has("security/sandbox-disabled"),
    fired.has("security/sandbox-disabled") ? "full-access sessions observed" : "no escapes",
    "Allow the one command that needs host access rather than the whole session.",
  );

  add(
    "practice",
    "Approvals were removed to stop the prompting",
    "Prompt fatigue is an allowlist problem. Removing the gate solves the symptom and loses the last check before an irreversible act.",
    fired.has("security/approval-bypassed"),
    fired.has("security/approval-bypassed") ? "sessions with approvals off" : "approvals kept",
    "Allowlist the specific commands you repeat, and keep the gate.",
  );

  add(
    "practice",
    "Credentials reach the transcript",
    "Transcripts are plaintext, long-lived, and often synced. A value that passes through one persists where no scanner is watching.",
    fired.has("security/secret-exposed-to-agent") || fired.has("security/secret-written-to-source"),
    fired.has("security/secret-exposed-to-agent") ? "credential-shaped values found" : "none found",
    "Reference secrets by environment variable name so the value never enters the conversation.",
  );

  add(
    "practice",
    "Nothing durable records the correction",
    "The same guidance is retyped every session because no file remembers it.",
    fired.has("repo/no-agent-context") || fired.has("practices/rejected-work"),
    `${m.denials} blocked actions across the window`,
    "Move any correction you have made twice into the context file.",
  );

  // ---- The articulation --------------------------------------------------
  add(
    "articulation",
    "The request arrives without a target",
    "With no file, path, or symbol to anchor on, the agent spends its first turns guessing where you meant.",
    p.anchoredShare < 0.3,
    `${pct(p.anchoredShare)} of requests name a file or symbol`,
    "Name the file or the function in the first sentence.",
  );

  add(
    "articulation",
    "No definition of done",
    "Without a stated acceptance condition, the agent decides for itself when it is finished. It decides generously.",
    p.acceptanceShare < 0.3,
    `${pct(p.acceptanceShare)} of requests state a condition to satisfy`,
    "Say how you will judge it: the test that passes, the behaviour you expect.",
  );

  add(
    "articulation",
    "Constraints arrive after the work",
    "A rejected attempt wastes the whole generation that produced it, and it stays in context afterwards.",
    p.correctionShare >= 0.1,
    `${pct(p.correctionShare)} of requests are corrections`,
    "Front-load the constraint you keep enforcing by rejection.",
  );

  add(
    "articulation",
    "Requests are one line",
    "A single line carries the task and nothing else: no constraints, no context, no acceptance.",
    p.oneLineShare >= 0.6,
    `${pct(p.oneLineShare)} of requests are a single line`,
    "Add the two lines that would have prevented your last correction.",
  );

  add(
    "articulation",
    "Briefs are too thin to act on",
    "Detail up front is the cheapest way to avoid a correction later.",
    p.avgPromptChars < 200,
    `${p.avgPromptChars} characters per request on average`,
    "State the constraint and the shape of the answer, not just the task.",
  );

  add(
    "articulation",
    "Course corrections replace planning",
    "Steering mid-flight costs a full turn each time and leaves the abandoned attempt in context.",
    m.interrupts > 0 && m.turnsPerIntervention < 20,
    `one intervention every ${m.turnsPerIntervention.toFixed(0)} turns`,
    "Ask for the plan first, confirm it, then let it run.",
  );

  add(
    "articulation",
    "Follow-ups clarify what the first ask should have said",
    "The clarification loop is the same cost as the original request, paid twice.",
    p.followUpShare >= 0.4,
    `${pct(p.followUpShare)} of requests immediately follow a reply`,
    "Put the clarification in the first message; you already know what it will be.",
  );

  return out;
}

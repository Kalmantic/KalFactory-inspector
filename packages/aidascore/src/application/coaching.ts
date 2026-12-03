/**
 * Strengths, one goal, and a curriculum.
 *
 * Two principles shape this file.
 *
 * **Nothing overlaps.** A metric is claimed by exactly one place. Strength
 * thresholds are the inverse of the rule thresholds that produce findings, so
 * a number is either something working or something to improve, never both,
 * and never restated on two pages.
 *
 * **One goal, not twelve.** A list of everything worth improving is a list
 * nobody acts on. The goal is derived from the single most expensive finding,
 * with a target and a date to re-measure.
 */

import type {
  CurriculumItem,
  Finding,
  Goal,
  Metrics,
  RepoProfile,
  Session,
  Strength,
} from "../domain/index.js";

const DAY = 86_400_000;

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return plural(m, "minute");
  return plural(Math.floor(m / 60), "hour");
}

/**
 * What the data shows is working.
 *
 * Every threshold mirrors the rule that would have produced the opposite
 * finding, so the two can never both fire. `firedRules` is passed in to make
 * that guarantee explicit rather than implied by matching constants.
 */
export function buildStrengths(
  metrics: Metrics,
  findings: Finding[],
  sessions: Session[],
  repo: RepoProfile | null,
): Strength[] {
  const fired = new Set(findings.map((f) => f.ruleId));
  const out: Strength[] = [];

  if (metrics.sessions === 0) return out;

  // Inverse of effectiveness/low-autonomy.
  if (!fired.has("effectiveness/low-autonomy") && metrics.automationIndex >= 70) {
    out.push({
      id: "autonomy",
      title: "Your agents run a long way on their own",
      stat: `one intervention every ${metrics.turnsPerIntervention.toFixed(1)} turns`,
      detail:
        "You are not babysitting. Most of the work completes without you stepping in to correct or stop it, which is the hardest part of working with agents to get right.",
    });
  }

  // Inverse of effectiveness/tool-error-rate.
  if (!fired.has("effectiveness/tool-error-rate") && metrics.toolCalls >= 50) {
    out.push({
      id: "tool-accuracy",
      title: "Commands land the first time",
      stat: `${pct(metrics.toolErrorRate)} of ${metrics.toolCalls.toLocaleString()} tool calls failed`,
      detail:
        "A low failure rate means the agent is working with accurate assumptions about your environment. Nothing here is being spent generating errors.",
    });
  }

  // Inverse of effectiveness/context-cache-thrash.
  const hitRate = metrics.tokens.cacheHitRate;
  if (!fired.has("effectiveness/context-cache-thrash") && hitRate !== null && hitRate >= 0.7) {
    out.push({
      id: "context-reuse",
      title: "Context is being reused, not rebuilt",
      stat: `${pct(hitRate)} cache reuse`,
      detail:
        "Your sessions get cheaper and faster the longer they run, because the stable part of the context stays stable.",
    });
  }

  // Inverse of security/secret-exposed-to-agent.
  if (!fired.has("security/secret-exposed-to-agent")) {
    out.push({
      id: "no-secrets",
      title: "No credentials turned up in your transcripts",
      stat: `${plural(metrics.sessions, "session")} scanned, none matched`,
      detail:
        "Nothing credential-shaped appeared in a prompt or a command. Transcripts are plaintext and long-lived, so keeping them clean matters more than it looks.",
    });
  }

  // Inverse of security/sandbox-disabled.
  if (!fired.has("security/sandbox-disabled")) {
    out.push({
      id: "sandboxed",
      title: "Agents stayed inside the sandbox",
      stat: "no full-access escapes observed",
      detail:
        "Every command ran with its blast radius bounded. When something goes wrong, it goes wrong inside a box.",
    });
  }

  // Verification is worth crediting when it is the norm rather than the exception.
  const editTools = new Set(["Edit", "Write", "NotebookEdit", "apply_patch"]);
  const verifyRe =
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|lint|typecheck|build)\b|\b(?:pytest|jest|vitest|go\s+test|cargo\s+test|tsc|ruff|eslint|mypy)\b/;
  let editing = 0;
  let verified = 0;
  for (const s of sessions) {
    let edits = 0;
    let ran = false;
    for (const e of s.events) {
      if (e.k !== "tool_call") continue;
      if (editTools.has(e.tool)) edits++;
      else if (verifyRe.test(e.arg)) ran = true;
    }
    if (edits >= 3) {
      editing++;
      if (ran) verified++;
    }
  }
  if (editing >= 5 && verified / editing >= 0.8) {
    out.push({
      id: "verification",
      title: "You check your work",
      stat: `${verified} of ${plural(editing, "code-changing session")} ran a test or build`,
      detail:
        "The agent can tell whether its own edit worked, which is the single biggest input to it self-correcting instead of guessing.",
    });
  }

  if (repo) {
    if (!fired.has("repo/no-agent-context") && repo.agentContextFiles.length > 0) {
      out.push({
        id: "agent-context",
        title: "This repo explains itself to agents",
        stat: repo.agentContextFiles.join(", "),
        detail:
          "Sessions start knowing your conventions instead of rediscovering them, which saves the same tokens every single time.",
      });
    }
    if (!fired.has("repo/not-independently-verifiable") && repo.testCommands.length > 0) {
      out.push({
        id: "verifiable-repo",
        title: "A change here can be proven",
        stat: `${plural(repo.testFileCount, "test file")}, ${plural(repo.testCommands.length, "verification command")}`,
        detail:
          'There is one command that answers "did that work". Agents can close their own loop in this repo.',
      });
    }
  }

  return out;
}

/** Rank findings the way a person would: by what they actually cost. */
function mostExpensive(findings: Finding[]): Finding | null {
  const live = findings.filter((f) => f.staleness !== "historical");
  if (live.length === 0) return null;

  const timed = live.filter((f) => f.cost.wastedMs > 0);
  if (timed.length > 0) {
    return timed.reduce((a, b) => (b.cost.wastedMs > a.cost.wastedMs ? b : a));
  }
  return live.reduce((a, b) => (b.cost.occurrences > a.cost.occurrences ? b : a));
}

export function buildGoal(findings: Finding[], now: number): Goal | null {
  const target = mostExpensive(findings);
  if (!target) return null;

  const halved = Math.max(1, Math.floor(target.cost.occurrences / 2));
  const cost =
    target.cost.wastedMs > 0
      ? `about ${duration(target.cost.wastedMs)} across ${plural(target.cost.sessions, "session")}`
      : `${plural(target.cost.occurrences, "time")} across ${plural(target.cost.sessions, "session")}`;

  // The first sentence of the recommendation is the concrete first move.
  const firstStep = (target.recommendation.split(". ")[0] ?? target.recommendation).trim();

  return {
    ruleId: target.ruleId,
    headline: `Halve this one thing over the next 30 days`,
    current: `${target.title}, ${cost}`,
    target: `Get it under ${plural(halved, "occurrence")} by the next run`,
    why: target.impact,
    firstStep: firstStep.endsWith(".") ? firstStep : `${firstStep}.`,
    remeasureOn: now + 30 * DAY,
    command: "npx aidascore --since 30d",
  };
}

/**
 * A short reading list, ordered by what it would save.
 * Deduplicated, because the same lesson is attached to several rules.
 */
export function buildCurriculum(findings: Finding[]): CurriculumItem[] {
  const ranked = [...findings]
    .filter((f) => f.staleness !== "historical")
    .sort((a, b) => {
      const byTime = b.cost.wastedMs - a.cost.wastedMs;
      return byTime !== 0 ? byTime : b.cost.occurrences - a.cost.occurrences;
    });

  const seen = new Set<string>();
  const out: CurriculumItem[] = [];

  for (const f of ranked) {
    for (const topic of f.learn) {
      const key = topic.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ topic, because: f.title });
      if (out.length >= 6) return out;
    }
  }
  return out;
}

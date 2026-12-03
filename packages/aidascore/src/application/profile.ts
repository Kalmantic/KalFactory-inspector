/**
 * Style traits, repo readiness, and fun facts.
 *
 * All three are descriptive. A trait states what the data shows and the number
 * behind it, "you work in long sessions, median 34m", and never resolves
 * into an archetype. The moment this file starts saying what kind of *person*
 * someone is, it has become the thing we set out not to build.
 */

import type {
  FunFact,
  Ownership,
  Metrics,
  ReadinessCheck,
  RepoProfile,
  RepoReadiness,
  Session,
  StyleTrait,
} from "../domain/index.js";
import { durationMs } from "../domain/index.js";

function mins(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function hourLabel(h: number): string {
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function buildStyle(metrics: Metrics, sessions: Session[]): StyleTrait[] {
  const out: StyleTrait[] = [];
  if (sessions.length === 0) return out;

  // Session length.
  const median = metrics.medianSessionMs;
  out.push(
    median >= 20 * 60_000
      ? {
          label: "You settle in",
          stat: `median session ${mins(median)}`,
          detail:
            "Long sessions build up context that gets cheaper to reuse as they run, and they also drift closer to the context ceiling. The two effects pull against each other.",
        }
      : {
          label: "You work in bursts",
          stat: `median session ${mins(median)}`,
          detail:
            "Short sessions stay well clear of the context limit. The trade is that each one re-establishes context from scratch.",
        },
  );

  // Breadth. Meaningless when the run is scoped to a single project, so it is
  // only reported when there is actually a spread to describe.
  if (metrics.projects > 1) {
    const perProject = sessions.length / metrics.projects;
    out.push({
      label: metrics.projects > 20 ? "You context-switch a lot" : "You go deep on a few things",
      stat: `${plural(metrics.projects, "project")}, ${perProject.toFixed(1)} sessions each`,
      detail:
        metrics.projects > 20
          ? "Spreading across many repos means the per-repo setup, context file, verification command, pays off in more places than usual."
          : "Concentrated work means investment in a repo’s agent setup compounds quickly.",
    });
  }

  // Agent mix.
  const agents = Object.entries(metrics.agents).sort((a, b) => b[1] - a[1]);
  if (agents.length > 1) {
    out.push({
      label: "You run more than one agent",
      stat: agents.map(([a, n]) => `${a} ${n}`).join(" · "),
      detail:
        "Different agents have different defaults for sandboxing and approvals, so habits formed in one carry over into the other whether or not they should.",
    });
  }

  // Brief length.
  let promptChars = 0;
  let prompts = 0;
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k !== "user_prompt") continue;
      promptChars += e.text.length;
      prompts++;
    }
  }
  if (prompts > 10) {
    const avg = Math.round(promptChars / prompts);
    out.push({
      label: avg > 400 ? "You write detailed briefs" : "You keep instructions short",
      stat: `${avg} characters per request on average`,
      detail:
        avg > 400
          ? "Detail up front is the cheapest way to avoid a correction later, since a rejected attempt costs the whole generation that produced it."
          : "Short prompts are fast to write and lean on the agent inferring intent, which works well right up until it does not.",
    });
  }

  // Delegation shape.
  const top = metrics.topTools[0];
  if (top && metrics.toolCalls > 0) {
    const share = Math.round((top.count / metrics.toolCalls) * 100);
    out.push({
      label: "How you delegate",
      stat: `${top.tool} is ${share}% of every action`,
      detail: `Across ${metrics.toolCalls.toLocaleString()} tool calls, ${top.tool} does most of the work. The mix of tools an agent reaches for is the clearest signal of how it has learned to operate in your projects.`,
    });
  }

  return out;
}

interface Weighted extends ReadinessCheck {
  weight: number;
}

/**
 * Readiness for autonomous agent work.
 *
 * Weighted by how much each property actually affects an agent's ability to
 * finish work unsupervised: being able to verify a change matters far more
 * than having a README.
 */
export function buildReadiness(repo: RepoProfile | null): RepoReadiness | null {
  if (!repo) return null;

  const bigFiles = repo.largestFiles.filter((f) => f.lines >= 800).length;

  const checks: Weighted[] = [
    {
      label: "A change can be verified",
      pass: repo.testCommands.length > 0,
      note:
        repo.testCommands.length > 0
          ? `${repo.testCommands.length} verification commands, ${repo.testFileCount} test files`
          : "no test or build command found",
      weight: 30,
    },
    {
      label: "Conventions are written down",
      pass: repo.agentContextFiles.length > 0,
      note:
        repo.agentContextFiles.length > 0
          ? repo.agentContextFiles.join(", ")
          : "no CLAUDE.md, AGENTS.md or equivalent",
      weight: 25,
    },
    {
      label: "Files fit in context",
      pass: bigFiles === 0,
      note:
        bigFiles === 0
          ? "no authored file over 800 lines"
          : `${plural(bigFiles, "file")} over 800 lines`,
      weight: 15,
    },
    {
      label: "The tree is navigable",
      pass: repo.maxDepth < 8 && repo.fileCount < 5000,
      note: `${repo.fileCount.toLocaleString()} files, nested ${repo.maxDepth} deep`,
      weight: 10,
    },
    {
      label: "Generated content is ignored",
      pass: repo.vendoredPaths.length === 0,
      note:
        repo.vendoredPaths.length === 0
          ? "build output stays out of search"
          : `${repo.vendoredPaths.length} generated paths in the tree`,
      weight: 8,
    },
    {
      label: "No secret files in reach",
      pass: repo.riskyTrackedFiles.length === 0,
      note:
        repo.riskyTrackedFiles.length === 0
          ? "nothing credential-shaped in the working tree"
          : `${repo.riskyTrackedFiles.length} files an agent could read`,
      weight: 7,
    },
    {
      label: "Setup is reproducible",
      pass: repo.hasLockfile && repo.hasReadme,
      note: `${repo.hasReadme ? "README" : "no README"}, ${repo.hasLockfile ? "lockfile" : "no lockfile"}`,
      weight: 5,
    },
  ];

  const total = checks.reduce((n, c) => n + c.weight, 0);
  const earned = checks.reduce((n, c) => n + (c.pass ? c.weight : 0), 0);

  return {
    score: Math.round((earned / total) * 100),
    checks: checks.map(({ label, pass, note }) => ({ label, pass, note })),
  };
}

export function buildFunFacts(metrics: Metrics, sessions: Session[]): FunFact[] {
  const out: FunFact[] = [];
  if (sessions.length === 0) return out;

  // Peak hour.
  const peak = metrics.hourHistogram.indexOf(Math.max(...metrics.hourHistogram));
  const peakCount = metrics.hourHistogram[peak] ?? 0;
  out.push({
    headline: "Your hour",
    stat: hourLabel(peak),
    detail: `${plural(peakCount, "session")} started around ${hourLabel(peak)}, more than any other hour of the day.`,
  });

  // Night owl share.
  const night = metrics.hourHistogram
    .slice(0, 6)
    .concat(metrics.hourHistogram.slice(22))
    .reduce((n, v) => n + v, 0);
  const nightShare = Math.round((night / Math.max(sessions.length, 1)) * 100);
  if (nightShare >= 5) {
    out.push({
      headline: "After hours",
      stat: `${nightShare}%`,
      detail: `${plural(night, "session")} started between 10pm and 6am.`,
    });
  }

  // Longest session.
  const longest = sessions.reduce((a, b) => (durationMs(b) > durationMs(a) ? b : a));
  out.push({
    headline: "Longest run",
    stat: mins(durationMs(longest)),
    detail: `Your longest single session, in ${longest.project}.`,
  });

  // Busiest project.
  const perProject = new Map<string, number>();
  for (const s of sessions) perProject.set(s.project, (perProject.get(s.project) ?? 0) + 1);
  const busiest = [...perProject.entries()].sort((a, b) => b[1] - a[1])[0];
  if (busiest) {
    out.push({
      headline: "Most visited",
      stat: String(busiest[1]),
      detail: `sessions in ${busiest[0]}, your most worked-on project.`,
    });
  }

  // Volume.
  out.push({
    headline: "Things you asked for",
    stat: metrics.userPrompts.toLocaleString(),
    detail: `requests, which turned into ${metrics.toolCalls.toLocaleString()} actions. That is ${(metrics.toolCalls / Math.max(metrics.userPrompts, 1)).toFixed(1)} actions per request.`,
  });

  // Tokens.
  const totalTokens = metrics.tokens.input + metrics.tokens.output + metrics.tokens.cacheRead;
  if (totalTokens > 0) {
    out.push({
      headline: "Words exchanged",
      stat: `${(totalTokens / 1e6).toFixed(0)}M`,
      detail: `tokens in and out. Roughly ${Math.round(totalTokens / 750_000).toLocaleString()} novels’ worth of text.`,
    });
  }

  // Longest unbroken run.
  let bestRun = 0;
  for (const s of sessions) {
    let run = 0;
    for (const e of s.events) {
      if (e.k === "assistant_text") run++;
      else if (e.k === "interrupt" || (e.k === "denial" && e.kind === "user-rejected")) {
        bestRun = Math.max(bestRun, run);
        run = 0;
      }
    }
    bestRun = Math.max(bestRun, run);
  }
  if (bestRun > 0) {
    out.push({
      headline: "Longest solo stretch",
      stat: String(bestRun),
      detail: "consecutive agent turns without you stepping in once.",
    });
  }

  return out;
}

/**
 * Where authority sits between you and your agents.
 *
 * Deliberately two-sided. A report that only counts what you delegated reads
 * as a risk register; one that only counts what you kept reads as a brake.
 * Ownership is knowing which is which, on purpose.
 */
export function buildOwnership(
  metrics: Metrics,
  sessions: Session[],
  repo: RepoProfile | null,
): Ownership {
  const delegated: StyleTrait[] = [];
  const retained: StyleTrait[] = [];
  if (sessions.length === 0) return { delegated, retained };

  let approvalsOff = 0;
  let sandboxOff = 0;
  for (const s of sessions) {
    let noApproval = false;
    let noSandbox = false;
    for (const e of s.events) {
      if (e.k !== "policy") continue;
      if (
        (e.name === "approval_policy" && e.value === "never") ||
        (e.name === "permissionMode" && e.value === "bypassPermissions")
      ) {
        noApproval = true;
      }
      if (e.name === "sandbox_policy" && e.value === "danger-full-access") noSandbox = true;
    }
    if (noApproval) approvalsOff++;
    if (noSandbox) sandboxOff++;
  }

  const share = (n: number): number => Math.round((n / sessions.length) * 100);

  delegated.push({
    label: "Acting without asking",
    stat: `${share(approvalsOff)}% of sessions`,
    detail:
      approvalsOff === 0
        ? "Every session kept a confirmation step before acting. Nothing ran unattended."
        : `${approvalsOff} of ${plural(sessions.length, "session")} ran with approval prompts off, so the agent acted without checking in first.`,
  });

  delegated.push({
    label: "Running unbounded",
    stat: `${share(sandboxOff)}% of sessions`,
    detail:
      sandboxOff === 0
        ? "Every command ran inside the sandbox, so mistakes stayed contained."
        : `${plural(sandboxOff, "session")} had full host access. That is a deliberate trade in a throwaway workspace and a costly one in a repo holding real credentials.`,
  });

  delegated.push({
    label: "Work done on your behalf",
    stat: metrics.toolCalls.toLocaleString(),
    detail: `actions taken by agents across ${plural(sessions.length, "session")}, reads, edits, and commands you did not run yourself.`,
  });

  retained.push({
    label: "Times you stepped in",
    stat: `${metrics.interrupts + metrics.denials}`,
    detail: `${plural(metrics.interrupts, "interruption")} and ${plural(metrics.denials, "blocked action")}. This is your veto, and how often you used it.`,
  });

  retained.push({
    label: "Your reach",
    stat: `1 in ${metrics.turnsPerIntervention.toFixed(0)} turns`,
    detail:
      "How often a human decision enters the loop. Lower means more supervision; higher means more trust already extended.",
  });

  if (repo) {
    retained.push({
      label: "Standing instructions",
      stat: repo.agentContextFiles.length > 0 ? repo.agentContextFiles.join(", ") : "none written",
      detail:
        repo.agentContextFiles.length > 0
          ? "Rules that apply to every session in this repo without you restating them. This is the cheapest lever you own."
          : "Nothing durable tells agents how this project works, so each session is governed only by what you type that day.",
    });
  }

  retained.push({
    label: "Your record",
    stat: plural(sessions.length, "transcript"),
    detail:
      "Every session is on your disk, in full. Nothing was uploaded to produce this report, the evidence behind every number here stays yours.",
  });

  return { delegated, retained };
}

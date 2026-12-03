/**
 * Tier, badges, and archetype, the shareable layer.
 *
 * The line this file walks: it should be fun without becoming a personality
 * test. So the tier measures volume and says outright that volume is not
 * skill; badges are earned by a stated number and show that number whether
 * earned or not; and the archetype ships with the measurements that selected
 * it, so it reads as a summary rather than a verdict.
 */

import type { Archetype, Badge, Metrics, Session, Tier } from "../domain/index.js";
import { durationMs } from "../domain/index.js";

const B = 1_000_000_000;

interface TierSpec {
  id: string;
  label: string;
  min: number;
  max: number | null;
  blurb: string;
}

/** The ladder. Volume over the trailing 30 days, nothing else. */
export const TIERS: TierSpec[] = [
  {
    id: "beginner",
    label: "Beginner",
    min: 0,
    max: 1 * B,
    blurb: "Getting a feel for what agents can carry.",
  },
  {
    id: "explorer",
    label: "Explorer",
    min: 1 * B,
    max: 5 * B,
    blurb: "Past the experiment. Agents are part of the day now.",
  },
  {
    id: "practitioner",
    label: "Practitioner",
    min: 5 * B,
    max: 10 * B,
    blurb: "Steady, habitual use across real work.",
  },
  {
    id: "pro",
    label: "Pro",
    min: 10 * B,
    max: 25 * B,
    blurb: "Agents carry a serious share of the workload.",
  },
  {
    id: "token-maxer",
    label: "Token Maxer",
    min: 25 * B,
    max: 50 * B,
    blurb: "Running hot. Most of the building goes through agents.",
  },
  {
    id: "agent-master",
    label: "Agent Master",
    min: 50 * B,
    max: 100 * B,
    blurb: "Operating at a scale most teams have not reached.",
  },
  {
    id: "trend-setter",
    label: "Trend Setter",
    min: 100 * B,
    max: null,
    blurb: "Out past where the road is paved. Very few people work like this.",
  },
];

export function buildTier(tokens30d: number): Tier {
  const index = TIERS.findIndex((t) => tokens30d >= t.min && (t.max === null || tokens30d < t.max));
  const spec = TIERS[Math.max(0, index)] ?? TIERS[0];
  if (!spec) throw new Error("tier table is empty");

  const next = TIERS[Math.max(0, index) + 1] ?? null;
  const progress =
    spec.max === null ? null : Math.min(1, (tokens30d - spec.min) / (spec.max - spec.min));

  return {
    id: spec.id,
    label: spec.label,
    min: spec.min,
    max: spec.max,
    blurb: spec.blurb,
    tokens: tokens30d,
    progress,
    next: next?.label ?? null,
  };
}

function badge(
  id: string,
  label: string,
  description: string,
  earned: boolean,
  stat: string,
): Badge {
  return { id, label, description, earned, stat };
}

export function buildBadges(
  metrics: Metrics,
  sessions: Session[],
  firedRules: Set<string>,
): Badge[] {
  const hist = metrics.hourHistogram;
  const total = Math.max(sessions.length, 1);

  const night = hist
    .slice(0, 6)
    .concat(hist.slice(22))
    .reduce((n, v) => n + v, 0);
  const early = hist.slice(5, 9).reduce((n, v) => n + v, 0);
  const weekend = sessions.filter((s) => {
    const d = new Date(s.startedAt).getDay();
    return d === 0 || d === 6;
  }).length;

  const longest = sessions.reduce((n, s) => Math.max(n, durationMs(s)), 0);
  const distinctTools = new Set<string>();
  for (const s of sessions) {
    for (const e of s.events) if (e.k === "tool_call") distinctTools.add(e.tool);
  }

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

  const agents = Object.keys(metrics.agents).length;
  const hitRate = metrics.tokens.cacheHitRate;

  return [
    badge(
      "century",
      "Century",
      "Ran 100 or more sessions in this window.",
      sessions.length >= 100,
      `${sessions.length} sessions`,
    ),
    badge(
      "night-owl",
      "Night Owl",
      "A fifth of your sessions start between 10pm and 6am.",
      night / total >= 0.2,
      `${Math.round((night / total) * 100)}% after hours`,
    ),
    badge(
      "early-bird",
      "Early Bird",
      "A fifth of your sessions start between 5am and 9am.",
      early / total >= 0.2,
      `${Math.round((early / total) * 100)}% early morning`,
    ),
    badge(
      "weekend-warrior",
      "Weekend Warrior",
      "A fifth of your sessions land on a weekend.",
      weekend / total >= 0.2,
      `${Math.round((weekend / total) * 100)}% on weekends`,
    ),
    badge(
      "marathoner",
      "Marathoner",
      "Ran a single session longer than three hours.",
      longest >= 3 * 3_600_000,
      `longest ${Math.round(longest / 60_000)}m`,
    ),
    badge(
      "polyglot",
      "Polyglot",
      "Used three or more different coding agents.",
      agents >= 3,
      `${agents} agents`,
    ),
    badge(
      "trailblazer",
      "Trailblazer",
      "Worked across 25 or more projects.",
      metrics.projects >= 25,
      `${metrics.projects} projects`,
    ),
    badge(
      "tool-smith",
      "Tool Smith",
      "Reached for 10 or more distinct tools.",
      distinctTools.size >= 10,
      `${distinctTools.size} distinct tools`,
    ),
    badge(
      "unbroken",
      "Unbroken",
      "An agent ran 50+ turns without you stepping in.",
      bestRun >= 50,
      `${bestRun} turn streak`,
    ),
    badge(
      "clean-hands",
      "Clean Hands",
      "No credentials appeared anywhere in your transcripts.",
      !firedRules.has("security/secret-exposed-to-agent") &&
        !firedRules.has("security/secret-written-to-source"),
      firedRules.has("security/secret-exposed-to-agent") ? "credentials found" : "none found",
    ),
    badge(
      "contained",
      "Contained",
      "Every command ran inside the sandbox.",
      !firedRules.has("security/sandbox-disabled"),
      firedRules.has("security/sandbox-disabled") ? "escapes observed" : "no escapes",
    ),
    badge(
      "proof-driven",
      "Proof Driven",
      "Code changes are backed by a test or build run.",
      !firedRules.has("practices/unverified-changes"),
      firedRules.has("practices/unverified-changes")
        ? "unverified sessions found"
        : "changes verified",
    ),
    badge(
      "context-keeper",
      "Context Keeper",
      "Reused 90% or more of your context.",
      hitRate !== null && hitRate >= 0.9,
      hitRate === null ? "not reported" : `${Math.round(hitRate * 100)}% reuse`,
    ),
    badge(
      "deep-delegator",
      "Deep Delegator",
      "Handed 10,000 or more actions to agents.",
      metrics.toolCalls >= 10_000,
      `${metrics.toolCalls.toLocaleString()} actions`,
    ),
  ];
}

interface Candidate {
  name: string;
  tagline: string;
  art: string;
  score: number;
  evidence: string[];
}

/**
 * Pick the archetype the measurements most support.
 *
 * Every candidate scores on observable ratios and carries the evidence that
 * scored it. Ties break toward the more specific description.
 */
export function buildArchetype(metrics: Metrics, sessions: Session[]): Archetype | null {
  if (sessions.length < 5) return null;

  let reads = 0;
  let writes = 0;
  let runs = 0;
  let failures = 0;
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k === "tool_result" && !e.ok) failures++;
      if (e.k !== "tool_call") continue;
      if (/^(Read|Glob|Grep|Search|WebFetch|WebSearch)$/i.test(e.tool)) reads++;
      else if (/^(Edit|Write|NotebookEdit|apply_patch)$/i.test(e.tool)) writes++;
      else runs++;
    }
  }

  const totalActions = Math.max(reads + writes + runs, 1);
  const readShare = reads / totalActions;
  const writeShare = writes / totalActions;
  const failShare = failures / Math.max(metrics.toolCalls, 1);
  const medianMin = metrics.medianSessionMs / 60_000;
  const agents = Object.keys(metrics.agents).length;

  const pct = (n: number): string => `${Math.round(n * 100)}%`;

  const candidates: Candidate[] = [
    {
      name: "The Conductor",
      tagline: "You direct several agents and stay out of their way.",
      art: "conductor",
      score:
        (agents >= 2 ? 1 : 0) + metrics.automationIndex / 100 + (metrics.projects > 20 ? 0.5 : 0),
      evidence: [
        `${agents} different agents in rotation`,
        `one intervention every ${metrics.turnsPerIntervention.toFixed(0)} turns`,
        `${metrics.projects} projects in play`,
      ],
    },
    {
      name: "The Deep Diver",
      tagline: "Long sessions, few projects, one problem at a time.",
      art: "diver",
      score: (medianMin > 30 ? 1.5 : 0) + (metrics.projects <= 10 ? 1 : 0),
      evidence: [
        `median session ${Math.round(medianMin)} minutes`,
        `${metrics.projects} projects across the window`,
      ],
    },
    {
      name: "The Surveyor",
      tagline: "You look before you leap, reading far outweighs writing.",
      art: "surveyor",
      score: readShare > 0.5 ? 1.5 + readShare : readShare,
      evidence: [
        `${pct(readShare)} of actions are reads and searches`,
        `${pct(writeShare)} are edits`,
      ],
    },
    {
      name: "The Shipper",
      tagline: "Edit, run, repeat. You move straight at the change.",
      art: "shipper",
      score: writeShare > 0.25 ? 1.5 + writeShare : writeShare,
      evidence: [
        `${pct(writeShare)} of actions are edits`,
        `median session ${Math.round(medianMin)} minutes`,
      ],
    },
    {
      name: "The Troubleshooter",
      tagline: "You spend your time where things are breaking.",
      art: "troubleshooter",
      score: failShare > 0.1 ? 1.5 + failShare * 3 : failShare,
      evidence: [
        `${pct(failShare)} of tool calls fail and get worked through`,
        `${metrics.toolCalls.toLocaleString()} actions total`,
      ],
    },
    {
      name: "The Operator",
      tagline: "High volume, high delegation, machinery running at scale.",
      art: "operator",
      score: (metrics.toolCalls > 20_000 ? 1.5 : 0) + (sessions.length > 200 ? 1 : 0),
      evidence: [`${metrics.toolCalls.toLocaleString()} actions`, `${sessions.length} sessions`],
    },
  ];

  const winner = candidates.reduce((a, b) => (b.score > a.score ? b : a));
  return {
    name: winner.name,
    tagline: winner.tagline,
    evidence: winner.evidence,
    art: winner.art,
  };
}

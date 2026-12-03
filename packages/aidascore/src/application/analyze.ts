import type { AnalysisReport, AnalyzeInput, Finding, Session } from "../domain/index.js";
import { SEVERITY_RANK, computeMetrics } from "../domain/index.js";
import type { AnalysisDependencies, TranscriptRef } from "../ports/index.js";
import { installBuiltinRules } from "../rules/index.js";
import { type RuleContext, rulesForLenses } from "./registry.js";
import { buildArtifacts } from "./artifacts.js";
import { buildCurriculum, buildGoal, buildStrengths } from "./coaching.js";
import { buildFunFacts, buildOwnership, buildReadiness, buildStyle } from "./profile.js";
import { buildModelStats, tokensLast30Days } from "./models.js";
import { buildArchetype, buildBadges, buildTier } from "./gamification.js";
import { buildFailureModes } from "./failure-modes.js";
import { buildCapsule } from "./capsule.js";
import { MODE_POLICY } from "./modes.js";

function isUnder(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

/** Rank by severity, then by measured cost. Never alphabetically. */
function rankFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (bySeverity !== 0) return bySeverity;
    const byWaste = b.cost.wastedMs - a.cost.wastedMs;
    if (byWaste !== 0) return byWaste;
    return b.cost.occurrences - a.cost.occurrences;
  });
}

async function collectSessions(
  input: AnalyzeInput,
  deps: AnalysisDependencies,
  warnings: string[],
): Promise<Session[]> {
  const wanted = input.agents ? new Set(input.agents) : null;
  const sessions: Session[] = [];

  for (const adapter of deps.transcripts) {
    const id = adapter.descriptor.id;
    if (wanted && !wanted.has(id)) continue;

    const availability = await adapter.detect();
    if (!availability.available) {
      warnings.push(`${adapter.descriptor.label}: ${availability.reason ?? "unavailable"}`);
      continue;
    }

    let refs: TranscriptRef[];
    try {
      refs = await adapter.locate({ scope: input.scope, since: input.since });
    } catch (err) {
      warnings.push(`${adapter.descriptor.label}: locate failed (${String(err)})`);
      continue;
    }

    if (input.maxSessions !== null && refs.length > input.maxSessions) {
      warnings.push(
        `${adapter.descriptor.label}: analysed the ${input.maxSessions} most recent of ${refs.length} transcripts (raise --max-sessions for the full set)`,
      );
      refs = refs.slice(0, input.maxSessions);
    }

    deps.logger.progress(`${adapter.descriptor.label}: parsing ${refs.length} transcripts`);

    let skippedSelf = 0;
    for (const ref of refs) {
      try {
        const session = await adapter.parse(ref);
        if (!session) continue;

        // Never measure our own inference runs (see adapters/intelligence/marker).
        if (session.selfGenerated) {
          skippedSelf++;
          continue;
        }

        // Claude's path encoding is lossy, so scope is confirmed against cwd.
        if (input.scope.kind === "project" && input.scope.path) {
          if (!session.cwd || !isUnder(session.cwd, input.scope.path)) continue;
        }
        if (input.since !== null && session.endedAt < input.since) continue;

        sessions.push(session);
      } catch (err) {
        warnings.push(`unreadable transcript ${ref.path}: ${String(err)}`);
      }
    }
    if (skippedSelf > 0) {
      deps.logger.debug(
        `${adapter.descriptor.label}: skipped ${skippedSelf} self-generated sessions`,
      );
    }
  }

  return sessions.sort((a, b) => b.startedAt - a.startedAt);
}

export async function analyze(
  input: AnalyzeInput,
  deps: AnalysisDependencies,
): Promise<AnalysisReport> {
  installBuiltinRules();

  const warnings: string[] = [];
  const now = deps.clock.now();
  const policy = MODE_POLICY[input.mode];

  const sessions = await collectSessions(input, deps, warnings);

  const from =
    input.since ?? (sessions.length ? Math.min(...sessions.map((s) => s.startedAt)) : now);
  const to = sessions.length ? Math.max(...sessions.map((s) => s.endedAt)) : now;

  const repoRoot = input.scope.kind === "project" ? input.scope.path : null;
  const repo = repoRoot ? await deps.repo.scan(repoRoot) : null;
  if (repoRoot && !repo) warnings.push(`could not scan repository at ${repoRoot}`);

  const git = policy.gitCorrelation && repoRoot ? await deps.git.facts(repoRoot, from, to) : null;

  const ctx: RuleContext = {
    sessions,
    repo,
    git,
    scope: input.scope,
    window: { from, to },
    now,
  };

  const findings: Finding[] = [];
  for (const rule of rulesForLenses(input.lenses)) {
    try {
      findings.push(...rule.run(ctx));
    } catch (err) {
      warnings.push(`rule ${rule.id} failed: ${String(err)}`);
    }
  }

  const ranked = rankFindings(findings);
  const metrics = computeMetrics(sessions);

  const report: AnalysisReport = {
    schemaVersion: 1,
    mode: input.mode,
    scope: input.scope,
    generatedAt: now,
    window: { from: sessions.length ? from : null, to: sessions.length ? to : null },
    metrics,
    repo,
    findings: ranked,
    artifacts: buildArtifacts(ranked, repo),
    strengths: buildStrengths(metrics, ranked, sessions, repo),
    style: buildStyle(metrics, sessions),
    funFacts: buildFunFacts(metrics, sessions),
    readiness: buildReadiness(repo),
    ownership: buildOwnership(metrics, sessions, repo),
    modelStats: buildModelStats(sessions, { from, to }),
    tier: sessions.length > 0 ? buildTier(tokensLast30Days(sessions, now)) : null,
    badges: buildBadges(metrics, sessions, new Set(ranked.map((f) => f.ruleId))),
    archetype: buildArchetype(metrics, sessions),
    failureModes: buildFailureModes(metrics, sessions, repo, new Set(ranked.map((f) => f.ruleId))),
    goal: buildGoal(ranked, now),
    curriculum: buildCurriculum(ranked),
    guidance: null,
    warnings,
  };

  if (policy.intelligence) {
    let chosen = null;
    const rejected: string[] = [];
    for (const candidate of deps.intelligence) {
      const availability = await candidate.detect();
      if (availability.available) {
        chosen = candidate;
        break;
      }
      rejected.push(`${candidate.label}: ${availability.reason ?? "unavailable"}`);
    }

    if (!chosen) {
      warnings.push(
        `${input.mode} mode needs a local agent CLI. ${rejected.join("; ") || "No adapters registered."}`,
      );
    } else {
      deps.logger.progress(`asking ${chosen.label} to interpret the findings`);
      try {
        report.guidance = await chosen.complete({
          system: policy.system,
          capsule: buildCapsule(report, policy),
          schema: GUIDANCE_SCHEMA,
          timeoutMs: policy.timeoutMs,
        });
      } catch (err) {
        warnings.push(`guidance unavailable: ${String(err)}`);
      }
    }
  }

  return report;
}

export const GUIDANCE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "priorities", "curriculum"],
  properties: {
    summary: { type: "string" },
    priorities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "why", "groundedIn"],
        properties: {
          title: { type: "string" },
          why: { type: "string" },
          groundedIn: { type: "array", items: { type: "string" } },
        },
      },
    },
    curriculum: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "why", "groundedIn"],
        properties: {
          title: { type: "string" },
          why: { type: "string" },
          groundedIn: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

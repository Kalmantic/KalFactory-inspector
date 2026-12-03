/**
 * Repo readiness.
 *
 * The other lenses ask how the developer works. This one asks whether the
 * repository is a place an agent can work *well*, because an untestable,
 * oversized, or unnavigable codebase degrades agent output no matter how
 * skilled the operator is. Every rule here must state the mechanism by which
 * the property harms LLM usage.
 */

import type { Finding, RepoProfile } from "../domain/index.js";
import type { Rule, RuleContext } from "../application/registry.js";
import { buildFinding, defineRule, plural, type Occurrence } from "./support.js";

/** Matches the V3 architecture ceiling: 800 lines is a build failure there. */
const OVERSIZED_LINES = 800;
const HUGE_FILE_COUNT = 5000;
const DEEP_NESTING = 8;

function repoOcc(repo: RepoProfile, snippet: string): Occurrence {
  return { ts: null, sessionId: null, project: repo.name, snippet };
}

const notVerifiable = defineRule({
  id: "repo/not-independently-verifiable",
  lens: "repo",
  what: "No single command proves a change is sound",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo) return [];
    const hasCommand = repo.testCommands.length > 0;
    if (hasCommand && repo.hasTests) return [];

    const occurrences: Occurrence[] = [];
    if (!hasCommand) occurrences.push(repoOcc(repo, "no test command in project manifest"));
    if (!repo.hasTests) occurrences.push(repoOcc(repo, "no test files detected"));
    if (repo.buildCommands.length === 0) {
      occurrences.push(repoOcc(repo, "no build or typecheck command"));
    }

    return [
      buildFinding(notVerifiable, ctx, {
        severity: "high",
        title: "This repo cannot verify its own changes",
        detail: `${repo.name} exposes ${repo.testCommands.length} test commands and ${repo.testFileCount} test files. There is no single command an agent can run to find out whether an edit worked.`,
        recommendation:
          "Add one command that returns non-zero on failure and finishes in under a minute, then name it in your agent context file. It does not need broad coverage to be useful, it needs to exist and to be fast.",
        impact:
          "This is the highest-leverage repo property for agent quality. Without a verification command the agent cannot close its own loop: it edits, cannot check, and either declares success speculatively or hands you unverified work. Every correction then has to come from you, which is exactly what drives supervision cost up.",
        learn: [
          "Making a repository verifiable in one command",
          "Fast feedback loops as the precondition for agent autonomy",
        ],
        occurrences,
      }),
    ];
  },
});

const oversizedFiles = defineRule({
  id: "repo/oversized-files",
  lens: "repo",
  what: "Files too large to read without flooding the context window",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo) return [];
    const big = repo.largestFiles.filter((f) => f.lines >= OVERSIZED_LINES);
    if (big.length === 0) return [];

    const worst = big[0];
    const totalLines = big.reduce((n, f) => n + f.lines, 0);

    return [
      buildFinding(oversizedFiles, ctx, {
        severity: big.length >= 10 ? "high" : "medium",
        title: `${plural(big.length, "authored file")} over ${OVERSIZED_LINES} lines`,
        detail: `The largest is ${worst?.path} at ${worst?.lines.toLocaleString()} lines. Together these files hold ${totalLines.toLocaleString()} lines that an agent must often load whole to change safely.`,
        recommendation:
          "Split the files the agent touches most, starting with the largest. Where splitting is not yet possible, keep edits range-scoped so the whole file never has to enter context.",
        impact:
          "An agent editing a 3,000-line file usually reads all of it, and re-reads it after each change. That single file can consume a large share of the context window and crowd out the rest of the task, which is why big files correlate with both higher token spend and more rework.",
        learn: [
          "Module size as a constraint on agent effectiveness",
          "Range-scoped reads and edits in large files",
        ],
        occurrences: big
          .slice(0, 10)
          .map((f) => repoOcc(repo, `${f.path}, ${f.lines.toLocaleString()} lines`)),
        countOverride: big.length,
      }),
    ];
  },
});

const noAgentContext = defineRule({
  id: "repo/no-agent-context",
  lens: "repo",
  what: "No context file, so conventions are re-derived every session",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo || repo.agentContextFiles.length > 0) return [];

    return [
      buildFinding(noAgentContext, ctx, {
        severity: "high",
        title: "No agent context file in this repo",
        detail: `${repo.name} has no CLAUDE.md, AGENTS.md, or equivalent, so every session starts with no knowledge of how this project is built, tested, or structured.`,
        recommendation:
          "Create one and keep it short. The highest-value contents are the verification command, the directory map, and the corrections you find yourself repeating. Most of the practice findings in this report are fixed by lines in this file.",
        impact:
          "Without it the agent rediscovers your conventions by trial and error at the start of every session, and pays for that discovery in tokens each time. It is also why the same correction recurs: nothing durable ever records it.",
        learn: [
          "What belongs in an agent context file, and what does not",
          "Converting recurring corrections into durable project context",
        ],
        occurrences: [repoOcc(repo, "no CLAUDE.md / AGENTS.md / .cursorrules")],
      }),
    ];
  },
});

const unnavigable = defineRule({
  id: "repo/unnavigable-structure",
  lens: "repo",
  what: "Scale or nesting that makes the codebase expensive to search",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo) return [];

    const reasons: string[] = [];
    if (repo.fileCount >= HUGE_FILE_COUNT) {
      reasons.push(`${repo.fileCount.toLocaleString()} source files`);
    }
    if (repo.maxDepth >= DEEP_NESTING) {
      reasons.push(`directories nested ${repo.maxDepth} deep`);
    }
    const crowded = repo.hotDirectories.filter((d) => d.files >= 100);
    if (crowded.length > 0) {
      const worst = crowded[0];
      reasons.push(`${worst?.dir}/ holds ${worst?.files} files`);
    }
    if (reasons.length === 0) return [];

    return [
      buildFinding(unnavigable, ctx, {
        severity: reasons.length >= 2 ? "high" : "medium",
        title: "Repository is hard for an agent to navigate",
        detail: `${repo.name} is difficult to search efficiently: ${reasons.join("; ")}.`,
        recommendation:
          "Give the agent a map instead of making it explore: document the directory layout and where each kind of change belongs in your context file. Flat directories holding hundreds of files are the most expensive case, group them.",
        impact:
          "With no map the agent finds code by repeated search, and each search returns results it must read to evaluate. On a large flat tree that discovery phase can cost more context than the edit itself, and it repeats every session because nothing is remembered.",
        learn: [
          "Documenting a directory map for agent navigation",
          "Structuring large repositories for machine readability",
        ],
        occurrences: reasons.map((r) => repoOcc(repo, r)),
      }),
    ];
  },
});

const untrackedNoise = defineRule({
  id: "repo/generated-content-tracked",
  lens: "repo",
  what: "Generated or vendored content sitting in the searchable tree",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo || repo.vendoredPaths.length === 0) return [];

    return [
      buildFinding(untrackedNoise, ctx, {
        severity: "medium",
        title: `${plural(repo.vendoredPaths.length, "generated or vendored path")} in the working tree`,
        detail: `Build output, dependencies, or vendored code sit alongside source: ${repo.vendoredPaths.slice(0, 5).join(", ")}${repo.vendoredPaths.length > 5 ? ", …" : ""}.`,
        recommendation:
          "Ignore these paths so they stay out of search results, and confirm the ignore file actually covers them. If vendored code must remain tracked, keep it under one clearly named directory an agent can be told to skip.",
        impact:
          "Every search the agent runs has to wade through generated files, and matches inside build output send it editing artifacts that are overwritten on the next build. That failure is confusing to diagnose because the edit really was applied.",
        learn: [
          "Ignore hygiene and its effect on code search quality",
          "Separating vendored code from authored code",
        ],
        occurrences: repo.vendoredPaths.slice(0, 10).map((p) => repoOcc(repo, p)),
        countOverride: repo.vendoredPaths.length,
      }),
    ];
  },
});

const trackedSecrets = defineRule({
  id: "repo/secrets-in-working-tree",
  lens: "repo",
  what: "Secret-bearing files an agent can read",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo || repo.riskyTrackedFiles.length === 0) return [];

    return [
      buildFinding(trackedSecrets, ctx, {
        severity: "high",
        title: `${plural(repo.riskyTrackedFiles.length, "secret-bearing file")} in the working tree`,
        detail: `Files that conventionally hold credentials are present and readable: ${repo.riskyTrackedFiles.slice(0, 5).join(", ")}.`,
        recommendation:
          "Confirm these are ignored by git, and add a deny rule so the agent cannot read them at all. If any are committed, treat the credentials as disclosed and rotate them.",
        impact:
          "An agent exploring a repo reads config files as a matter of course, and everything it reads goes to the model and into a plaintext transcript. Nothing malicious has to happen for the secret to leave the machine.",
        learn: [
          "Deny rules that keep agents out of credential files",
          "Handling secrets that have already been committed",
        ],
        occurrences: repo.riskyTrackedFiles.slice(0, 10).map((p) => repoOcc(repo, p)),
        countOverride: repo.riskyTrackedFiles.length,
      }),
    ];
  },
});

const undocumented = defineRule({
  id: "repo/no-entry-point-docs",
  lens: "repo",
  what: "No README or lockfile to establish how the project runs",
  run(ctx: RuleContext): Finding[] {
    const repo = ctx.repo;
    if (!repo) return [];
    const missing: string[] = [];
    if (!repo.hasReadme) missing.push("no README");
    if (!repo.hasLockfile && repo.packageManifests.length > 0) {
      missing.push("no dependency lockfile");
    }
    if (!repo.hasIgnoreFile) missing.push("no ignore file");
    if (missing.length === 0) return [];

    return [
      buildFinding(undocumented, ctx, {
        severity: "low",
        title: `Project basics missing: ${missing.join(", ")}`,
        detail: `${repo.name} lacks the files an agent checks first to work out how the project is installed, run, and bounded.`,
        recommendation:
          "A short README covering install, run, and test answers the questions an agent otherwise resolves by guessing. A lockfile makes dependency behaviour reproducible between your machine and any sandbox the agent uses.",
        impact:
          "Without a lockfile the agent may install versions that differ from yours, producing failures that reproduce for it and not for you, an expensive class of confusion, because the transcript looks correct.",
        learn: [
          "The minimum documentation an agent needs to be productive",
          "Reproducible dependency installation",
        ],
        occurrences: missing.map((m) => repoOcc(repo, m)),
      }),
    ];
  },
});

export const repoRules: Rule[] = [
  notVerifiable,
  oversizedFiles,
  noAgentContext,
  unnavigable,
  untrackedNoise,
  trackedSecrets,
  undocumented,
];

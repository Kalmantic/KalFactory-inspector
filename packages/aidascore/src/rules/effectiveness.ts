import type { Finding } from "../domain/index.js";
import { computeMetrics, toolPairs } from "../domain/index.js";
import type { Rule, RuleContext } from "../application/registry.js";
import { buildFinding, defineRule, pct, plural, type Occurrence } from "./support.js";

/** Shell invocations that duplicate a first-class tool the agent already has. */
const NATIVE_EQUIVALENT: Array<{ re: RegExp; instead: string }> = [
  { re: /^\s*(?:sudo\s+)?find\s+/, instead: "Glob" },
  { re: /^\s*(?:sudo\s+)?(?:grep|rg|ag|ack)\s+/, instead: "Grep" },
  { re: /^\s*(?:sudo\s+)?(?:cat|head|tail|less|bat)\s+/, instead: "Read" },
  { re: /^\s*(?:sudo\s+)?ls\s+/, instead: "Glob" },
  { re: /^\s*(?:sudo\s+)?sed\s+-i\b/, instead: "Edit" },
];

const toolErrorRate = defineRule({
  id: "effectiveness/tool-error-rate",
  lens: "effectiveness",
  what: "Share of agent tool calls that fail",
  run(ctx: RuleContext): Finding[] {
    const m = computeMetrics(ctx.sessions);
    if (m.toolCalls < 50 || m.toolErrorRate < 0.12) return [];

    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      for (const { call, result } of toolPairs(s)) {
        if (result.ok) continue;
        occurrences.push({
          ts: result.ts,
          sessionId: s.id,
          project: s.project,
          snippet: `${call.tool}: ${call.arg}`,
        });
      }
    }

    return [
      buildFinding(toolErrorRate, ctx, {
        severity: m.toolErrorRate >= 0.25 ? "high" : "medium",
        title: `${Math.round(m.toolErrorRate * 100)}% of tool calls fail`,
        detail: `${m.toolErrors} of ${m.toolCalls} tool calls returned an error. A healthy rate sits under 10%.`,
        recommendation:
          "Read the failures as a group rather than one at a time. They usually collapse into two or three causes, most often a missing environment precondition or a command that needs a different working directory. Fix the cause and the whole cluster disappears.",
        impact:
          "A failed call costs the same context as a successful one and returns nothing. At this rate a measurable fraction of every session is spent producing errors.",
        learn: [
          "Reading agent failure clusters by root cause instead of individually",
          "Declaring environment preconditions agents cannot infer",
        ],
        occurrences,
        countOverride: m.toolErrors,
      }),
    ];
  },
});

const bashOverNative = defineRule({
  id: "effectiveness/shell-over-native-tools",
  lens: "effectiveness",
  what: "Shelling out for work a purpose-built tool already handles",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const swaps = new Map<string, number>();

    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k !== "tool_call") continue;
        if (e.tool !== "Bash" && e.tool !== "exec" && e.tool !== "shell") continue;
        for (const n of NATIVE_EQUIVALENT) {
          if (!n.re.test(e.arg)) continue;
          swaps.set(n.instead, (swaps.get(n.instead) ?? 0) + 1);
          occurrences.push({
            ts: e.ts,
            sessionId: s.id,
            project: s.project,
            snippet: `${e.arg} → use ${n.instead}`,
          });
          break;
        }
      }
    }
    if (occurrences.length < 20) return [];

    const breakdown = [...swaps.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tool, n]) => `${tool} ×${n}`)
      .join(", ");

    return [
      buildFinding(bashOverNative, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "shell command")} duplicated a built-in tool`,
        detail: `Searching and reading were done through the shell where a native tool exists (${breakdown}).`,
        recommendation:
          "Say in your context file that search and read should use the built-in tools and reserve the shell for actually running things. Native tools return structured, truncation-aware output and usually need no permission prompt.",
        impact:
          "Shell output arrives as an unbounded blob, so a wide search can flood the context window in one call. Native tools page and cap their results, and each avoided shell call is one fewer permission interrupt.",
        learn: [
          "When native agent tools beat shell equivalents",
          "Controlling context growth from tool output",
        ],
        occurrences,
      }),
    ];
  },
});

const cacheThrash = defineRule({
  id: "effectiveness/context-cache-thrash",
  lens: "effectiveness",
  what: "Context repeatedly rebuilt instead of reused",
  run(ctx: RuleContext): Finding[] {
    const m = computeMetrics(ctx.sessions);
    const rate = m.tokens.cacheHitRate;
    // Skip entirely when no agent reported cache writes: the rate is unknown,
    // not good and not bad.
    if (rate === null) return [];
    const total = m.tokens.cacheRead + m.tokens.cacheWrite;
    if (total < 1_000_000 || rate >= 0.7) return [];

    return [
      buildFinding(cacheThrash, ctx, {
        severity: "medium",
        title: `Context cache hit rate is ${Math.round(rate * 100)}%`,
        detail: `${(m.tokens.cacheWrite / 1e6).toFixed(1)}M tokens were spent building context versus ${(m.tokens.cacheRead / 1e6).toFixed(1)}M reused. Above roughly 70% reuse, sessions get cheaper and faster as they run.`,
        recommendation:
          "Keep the stable part of context stable: put durable instructions in the context file rather than pasting them per session, and avoid switching models mid-session, which invalidates the cache outright. Many short sessions instead of one continuous one also prevents reuse from ever building up.",
        impact:
          "Rebuilt context is billed at full rate and adds latency to the first response of every turn. This is the largest avoidable cost in most transcripts.",
        learn: [
          "How prompt caching works and what invalidates it",
          "Structuring context so the stable prefix stays stable",
        ],
        occurrences: [],
        countOverride: Math.round(m.tokens.cacheWrite / 1000),
      }),
    ];
  },
});

const lowAutonomy = defineRule({
  id: "effectiveness/low-autonomy",
  lens: "effectiveness",
  what: "How far the agent gets before a human has to step in",
  run(ctx: RuleContext): Finding[] {
    const m = computeMetrics(ctx.sessions);
    if (m.sessions < 5) return [];
    if (m.automationIndex >= 70) return [];

    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k === "interrupt") {
          occurrences.push({
            ts: e.ts,
            sessionId: s.id,
            project: s.project,
            snippet: e.duringToolUse ? "interrupted mid tool call" : "interrupted mid response",
          });
        }
      }
    }

    return [
      buildFinding(lowAutonomy, ctx, {
        severity: m.automationIndex < 50 ? "high" : "medium",
        title: `Automation Index ${m.automationIndex}/100`,
        detail: `Across ${m.sessions} sessions there were ${m.interrupts} interruptions and ${m.denials} blocked actions, roughly one intervention every ${m.turnsPerIntervention.toFixed(1)} assistant turns.`,
        recommendation:
          "Interventions cluster: a few recurring causes produce most of them. Work down the specific findings in this report, permission friction, stuck loops, and unverified edits are the usual three, rather than trying to raise the index directly.",
        impact:
          "This is the headline number to move. It measures how much of the work you still have to supervise, and unlike an archetype it is reproducible from the transcripts and can be re-measured after a change.",
        learn: [
          "Identifying which intervention class costs you the most",
          "Reducing supervision without reducing safety",
        ],
        occurrences,
        countOverride: m.interrupts + m.denials,
      }),
    ];
  },
});

const contextPressure = defineRule({
  id: "effectiveness/context-window-pressure",
  lens: "effectiveness",
  what: "Sessions running near the context limit",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      let peak = 0;
      let window = 0;
      let ts = s.endedAt;
      for (const e of s.events) {
        if (e.k !== "usage" || !e.contextWindow) continue;
        window = e.contextWindow;
        if (e.contextUsed > peak) {
          peak = e.contextUsed;
          ts = e.ts;
        }
      }
      const ratio = pct(peak, window);
      if (window > 0 && ratio >= 0.8) {
        occurrences.push({
          ts,
          sessionId: s.id,
          project: s.project,
          // Compaction can carry a turn slightly past the nominal window;
          // clamp so the report never prints an impossible percentage.
          snippet: `peaked at ${Math.min(100, Math.round(ratio * 100))}% of a ${Math.round(window / 1000)}k window`,
        });
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(contextPressure, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "session")} ran past 80% of the context window`,
        detail:
          "These sessions approached the model context limit, where compaction starts dropping earlier detail and answer quality degrades before any error is raised.",
        recommendation:
          "Split work at natural boundaries instead of running one long session, and keep large file dumps out of context, read the specific range rather than the whole file. The repo readiness findings matter here: oversized files are the usual cause.",
        impact:
          "Degradation near the limit is silent. The agent keeps answering while quietly losing the earlier context, so the failure looks like the model getting worse rather than the window filling up.",
        learn: [
          "Context budgeting and when to split a session",
          "Reading file ranges instead of whole files",
        ],
        occurrences,
      }),
    ];
  },
});

export const effectivenessRules: Rule[] = [
  toolErrorRate,
  bashOverNative,
  cacheThrash,
  lowAutonomy,
  contextPressure,
];

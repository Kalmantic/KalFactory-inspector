/** Pure derivations over sessions. No I/O (V3 §4). */

import type { Metrics, Session, SessionEvent, SessionEventKind } from "./contracts.js";

export function eventsOf<K extends SessionEventKind>(
  s: Session,
  k: K,
): Extract<SessionEvent, { k: K }>[] {
  return s.events.filter((e): e is Extract<SessionEvent, { k: K }> => e.k === k);
}

export function durationMs(s: Session): number {
  return Math.max(0, s.endedAt - s.startedAt);
}

/** Pair tool calls with their results by id. Unmatched calls are dropped. */
export function toolPairs(s: Session): Array<{
  call: Extract<SessionEvent, { k: "tool_call" }>;
  result: Extract<SessionEvent, { k: "tool_result" }>;
}> {
  const results = new Map<string, Extract<SessionEvent, { k: "tool_result" }>>();
  for (const e of s.events) if (e.k === "tool_result") results.set(e.id, e);

  const pairs = [];
  for (const e of s.events) {
    if (e.k !== "tool_call") continue;
    const result = results.get(e.id);
    if (result) pairs.push({ call: e, result });
  }
  return pairs;
}

/**
 * A human intervention is any point where the person had to step in and
 * correct, stop, or refuse the agent. This is the reward signal: fewer
 * interventions per unit of work means more autonomy.
 */
export function interventions(s: Session): number {
  let n = 0;
  for (const e of s.events) {
    if (e.k === "interrupt") n++;
    else if (e.k === "denial" && e.kind === "user-rejected") n++;
  }
  return n;
}

/** Assistant turns, used as the denominator for autonomy. */
export function assistantTurns(s: Session): number {
  return s.events.reduce((n, e) => n + (e.k === "assistant_text" ? 1 : 0), 0);
}

function pct(n: number, d: number): number {
  return d <= 0 ? 0 : n / d;
}

/**
 * Automation Index, 0–100.
 *
 * Deliberately a weighted blend of four *observable* penalties rather than a
 * personality inference: interventions, tool failure, permission friction, and
 * rework. Every input is countable and reproducible from the transcript.
 */
export function automationIndex(sessions: Session[]): number {
  let turns = 0;
  let interv = 0;
  let calls = 0;
  let errors = 0;
  let denials = 0;

  for (const s of sessions) {
    turns += assistantTurns(s);
    interv += interventions(s);
    for (const e of s.events) {
      if (e.k === "tool_call") calls++;
      else if (e.k === "tool_result" && !e.ok) errors++;
      else if (e.k === "denial") denials++;
    }
  }
  if (turns === 0 && calls === 0) return 0;

  const interventionRate = pct(interv, Math.max(turns, 1));
  const errorRate = pct(errors, Math.max(calls, 1));
  const denialRate = pct(denials, Math.max(calls, 1));

  const penalty =
    0.5 * Math.min(1, interventionRate * 4) +
    0.3 * Math.min(1, errorRate * 3) +
    0.2 * Math.min(1, denialRate * 6);

  return Math.round(Math.max(0, 1 - penalty) * 100);
}

export function computeMetrics(sessions: Session[]): Metrics {
  const agents: Record<string, number> = {};
  const projects = new Set<string>();
  const toolCounts = new Map<string, number>();
  const hourHistogram = new Array<number>(24).fill(0);

  let totalDurationMs = 0;
  let userPrompts = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let denials = 0;
  let interrupts = 0;
  let apiErrors = 0;
  let turns = 0;
  let interv = 0;

  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  // Cache reuse is only computable for agents that report cache writes.
  const perAgentCache = new Map<string, { read: number; write: number }>();

  for (const s of sessions) {
    agents[s.agent] = (agents[s.agent] ?? 0) + 1;
    projects.add(s.project);
    totalDurationMs += durationMs(s);
    turns += assistantTurns(s);
    interv += interventions(s);

    if (s.startedAt > 0) {
      const h = new Date(s.startedAt).getHours();
      hourHistogram[h] = (hourHistogram[h] ?? 0) + 1;
    }

    for (const e of s.events) {
      switch (e.k) {
        case "user_prompt":
          userPrompts++;
          break;
        case "tool_call":
          toolCalls++;
          toolCounts.set(e.tool, (toolCounts.get(e.tool) ?? 0) + 1);
          break;
        case "tool_result":
          if (!e.ok) toolErrors++;
          break;
        case "denial":
          denials++;
          break;
        case "interrupt":
          interrupts++;
          break;
        case "api_error":
          apiErrors++;
          break;
        case "usage": {
          tokens.input += e.input;
          tokens.output += e.output;
          tokens.cacheRead += e.cacheRead;
          tokens.cacheWrite += e.cacheWrite;
          const bucket = perAgentCache.get(s.agent) ?? { read: 0, write: 0 };
          bucket.read += e.cacheRead;
          bucket.write += e.cacheWrite;
          perAgentCache.set(s.agent, bucket);
          break;
        }
        default:
          break;
      }
    }
  }

  // Only agents that report cache writes can contribute a reuse rate.
  let reportedRead = 0;
  let reportedWrite = 0;
  for (const bucket of perAgentCache.values()) {
    if (bucket.write <= 0) continue;
    reportedRead += bucket.read;
    reportedWrite += bucket.write;
  }
  const cacheHitRate = reportedWrite > 0 ? reportedRead / (reportedRead + reportedWrite) : null;

  const spans = sessions.map(durationMs).sort((a, b) => a - b);
  const mid = Math.floor(spans.length / 2);
  const medianSessionMs =
    spans.length === 0
      ? 0
      : spans.length % 2 === 1
        ? (spans[mid] ?? 0)
        : Math.round(((spans[mid - 1] ?? 0) + (spans[mid] ?? 0)) / 2);

  const topTools = [...toolCounts.entries()]
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  return {
    sessions: sessions.length,
    agents,
    projects: projects.size,
    totalDurationMs,
    medianSessionMs,
    userPrompts,
    toolCalls,
    toolErrors,
    toolErrorRate: pct(toolErrors, toolCalls),
    denials,
    interrupts,
    apiErrors,
    turnsPerIntervention: interv === 0 ? turns : turns / interv,
    automationIndex: automationIndex(sessions),
    tokens: { ...tokens, cacheHitRate },
    topTools,
    hourHistogram,
  };
}

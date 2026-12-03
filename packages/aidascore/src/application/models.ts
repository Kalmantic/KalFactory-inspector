/**
 * Per-model and per-tool aggregation.
 *
 * Series keys are held in a fixed order and colour follows the key, never the
 * rank, so filtering or a quiet week cannot repaint the survivors. Anything
 * past the top slots folds into "Other" rather than generating a new hue,
 * because a categorical palette runs out of separable colours long before a
 * model list does.
 */

import type { ModelStat, ModelStats, Session, StackedSeries } from "../domain/index.js";

const WEEK = 7 * 86_400_000;

/** Distinct series a stacked chart can carry before hues stop separating. */
const MAX_SERIES = 7;

/** Vendor inferred from the model id, for grouping and display. */
export function vendorOf(model: string): string {
  const m = model.toLowerCase();
  if (m.includes("claude") || m.includes("anthropic")) return "Anthropic";
  if (m.includes("gpt") || m.includes("o1") || m.includes("o3") || m.includes("codex"))
    return "OpenAI";
  if (m.includes("gemini")) return "Google";
  if (m.includes("grok")) return "xAI";
  if (m.includes("llama")) return "Meta";
  if (m.includes("composer") || m.includes("cursor")) return "Cursor";
  if (m.includes("deepseek")) return "DeepSeek";
  if (m.includes("qwen")) return "Alibaba";
  return "Other";
}

/** Trim provider prefixes and date suffixes so a legend stays readable. */
function displayModel(model: string): string {
  return model
    .replace(/^[a-z-]+\//, "")
    .replace(/-\d{8}$/, "")
    .replace(/-latest$/, "");
}

function bucketStart(ts: number, origin: number): number {
  return origin + Math.floor((ts - origin) / WEEK) * WEEK;
}

/**
 * Build a stacked weekly series from per-event contributions.
 * Keys beyond MAX_SERIES fold into "Other".
 */
function buildSeries(
  points: Array<{ ts: number; key: string; value: number }>,
  from: number,
  to: number,
): StackedSeries {
  if (points.length === 0) return { keys: [], buckets: [] };

  const totals = new Map<string, number>();
  for (const p of points) totals.set(p.key, (totals.get(p.key) ?? 0) + p.value);

  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, MAX_SERIES).map(([k]) => k);
  const keySet = new Set(top);
  const hasOther = ranked.length > MAX_SERIES;
  const keys = hasOther ? [...top, "Other"] : top;

  const buckets = new Map<number, Record<string, number>>();
  // Seed every week in the window so gaps render as gaps, not as missing bars.
  for (let at = bucketStart(from, from); at <= to; at += WEEK) {
    buckets.set(at, Object.fromEntries(keys.map((k) => [k, 0])));
  }

  for (const p of points) {
    const at = bucketStart(p.ts, from);
    const slot = buckets.get(at);
    if (!slot) continue;
    const key = keySet.has(p.key) ? p.key : "Other";
    slot[key] = (slot[key] ?? 0) + p.value;
  }

  return {
    keys,
    buckets: [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([at, values]) => ({ at, values })),
  };
}

export function buildModelStats(
  sessions: Session[],
  window: { from: number; to: number },
): ModelStats {
  const per = new Map<
    string,
    { sessions: Set<string>; tokensIn: number; tokensOut: number; cacheRead: number }
  >();
  const tokenPoints: Array<{ ts: number; key: string; value: number }> = [];
  const toolPoints: Array<{ ts: number; key: string; value: number }> = [];

  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k === "tool_call") {
        toolPoints.push({ ts: e.ts, key: e.tool, value: 1 });
        continue;
      }
      if (e.k !== "usage") continue;

      // Fall back to the session's declared model when a turn omits it.
      const raw = e.model || s.models[0] || "";
      if (!raw) continue;
      const model = displayModel(raw);

      const slot = per.get(model) ?? {
        sessions: new Set<string>(),
        tokensIn: 0,
        tokensOut: 0,
        cacheRead: 0,
      };
      slot.sessions.add(s.id);
      slot.tokensIn += e.input;
      slot.tokensOut += e.output;
      slot.cacheRead += e.cacheRead;
      per.set(model, slot);

      const total = e.input + e.output + e.cacheRead;
      if (total > 0) tokenPoints.push({ ts: e.ts, key: model, value: total });
    }
  }

  const totalTokens = [...per.values()].reduce(
    (n, v) => n + v.tokensIn + v.tokensOut + v.cacheRead,
    0,
  );

  const models: ModelStat[] = [...per.entries()]
    .map(([model, v]) => ({
      model,
      vendor: vendorOf(model),
      sessions: v.sessions.size,
      tokensIn: v.tokensIn,
      tokensOut: v.tokensOut,
      cacheRead: v.cacheRead,
      share: totalTokens > 0 ? (v.tokensIn + v.tokensOut + v.cacheRead) / totalTokens : 0,
    }))
    .sort((a, b) => b.share - a.share);

  return {
    models,
    totalTokens,
    overTime: buildSeries(tokenPoints, window.from, window.to),
    toolsOverTime: buildSeries(toolPoints, window.from, window.to),
  };
}

/** Tokens used in the trailing 30 days, independent of the report window. */
export function tokensLast30Days(sessions: Session[], now: number): number {
  const since = now - 30 * 86_400_000;
  let total = 0;
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k !== "usage" || e.ts < since) continue;
      total += e.input + e.output + e.cacheRead;
    }
  }
  return total;
}

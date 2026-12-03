/**
 * Chart primitives.
 *
 * Stacked bars carry magnitude over time; hue is assigned by series *key* in a
 * fixed order, so a quiet week or a dropped series never repaints the ones
 * that remain. A legend is always present for two or more series, since colour
 * alone can never carry identity.
 */

import type { StackedSeries } from "../../domain/index.js";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function compact(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(Math.round(n));
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  return `${d.toLocaleString("en", { month: "short" })} ${d.getDate()}`;
}

/** Colour by key position in the fixed series order. */
function hue(index: number): string {
  return `var(--s${(index % 8) + 1})`;
}

function legend(keys: string[]): string {
  if (keys.length < 2) return "";
  return `<div class="legend">${keys
    .map((k, i) => `<span><i style="background:${hue(i)}"></i>${esc(k)}</span>`)
    .join("")}</div>`;
}

export interface StackOptions {
  title: string;
  subtitle: string;
  /** Normalise every column to 100%. */
  percent?: boolean;
  /** Format for the tooltip value. */
  unit?: string;
}

/**
 * Stacked column chart. Empty buckets render as a gap rather than being
 * dropped, so a quiet week reads as quiet rather than as missing.
 */
export function stackedChart(series: StackedSeries, opts: StackOptions): string {
  if (series.keys.length === 0 || series.buckets.length === 0) {
    return `<div class="chart"><div class="ct">${esc(opts.title)}</div>
      <div class="cs">${esc(opts.subtitle)}</div>
      <div class="empty">Not enough data in this window.</div></div>`;
  }

  const totals = series.buckets.map((b) => series.keys.reduce((n, k) => n + (b.values[k] ?? 0), 0));
  const peak = Math.max(...totals, 1);

  const columns = series.buckets
    .map((b, bi) => {
      const total = totals[bi] ?? 0;
      // Percent mode gives every non-empty column full height.
      const columnHeight = opts.percent ? (total > 0 ? 100 : 0) : Math.round((total / peak) * 100);

      const segments = series.keys
        .map((k, ki) => {
          const v = b.values[k] ?? 0;
          if (v <= 0) return "";
          const share = total > 0 ? v / total : 0;
          const title = `${k} · ${compact(v)}${opts.unit ? ` ${opts.unit}` : ""} · ${dayLabel(b.at)}`;
          return `<i style="height:${(share * 100).toFixed(2)}%;background:${hue(ki)}" title="${esc(title)}"></i>`;
        })
        .join("");

      return `<div class="col" style="height:${columnHeight}%">${segments}</div>`;
    })
    .join("");

  // Label roughly six ticks so the axis never collides with itself.
  const step = Math.max(1, Math.ceil(series.buckets.length / 6));
  const ticks = series.buckets
    .map((b, i) => `<div>${i % step === 0 ? dayLabel(b.at) : ""}</div>`)
    .join("");

  return `<div class="chart">
  <div class="ct">${esc(opts.title)}</div>
  <div class="cs">${esc(opts.subtitle)}</div>
  <div class="stack">${columns}</div>
  <div class="xaxis">${ticks}</div>
  ${legend(series.keys)}
</div>`;
}

/** Single-series histogram. One series, so the heading names it, no legend. */
export function histogram(
  values: number[],
  opts: { title: string; subtitle: string; label: (i: number) => string },
): string {
  const peak = Math.max(...values, 1);
  const peakAt = values.indexOf(peak);

  const bars = values
    .map((n, i) => {
      const h = Math.max(2, Math.round((n / peak) * 100));
      const tag = i === peakAt && n > 0 ? `<span>${n}</span>` : "";
      return `<div style="height:${h}%" title="${esc(opts.label(i))} · ${n}">${tag}</div>`;
    })
    .join("");

  const ticks = values.map((_, i) => `<div>${i % 6 === 0 ? opts.label(i) : ""}</div>`).join("");

  return `<div class="chart">
  <div class="ct">${esc(opts.title)}</div>
  <div class="cs">${esc(opts.subtitle)}</div>
  <div class="bars">${bars}</div>
  <div class="xaxis">${ticks}</div>
</div>`;
}

export { compact, esc, hue };

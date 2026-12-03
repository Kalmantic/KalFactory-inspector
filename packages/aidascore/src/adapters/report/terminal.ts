import type { AnalysisReport, Finding, Severity } from "../../domain/index.js";
import { SEVERITY_RANK } from "../../domain/index.js";
import { REPORT_DISCLAIMERS } from "../../application/disclaimer.js";
import type { ReportWriter } from "../../ports/index.js";

const useColor = !process.env["NO_COLOR"] && process.stdout.isTTY !== false;

const c = {
  reset: useColor ? "\x1b[0m" : "",
  dim: useColor ? "\x1b[2m" : "",
  bold: useColor ? "\x1b[1m" : "",
  red: useColor ? "\x1b[31m" : "",
  yellow: useColor ? "\x1b[33m" : "",
  blue: useColor ? "\x1b[34m" : "",
  green: useColor ? "\x1b[32m" : "",
  cyan: useColor ? "\x1b[36m" : "",
};

const SEVERITY_MARK: Record<Severity, string> = {
  high: `${c.red}✖${c.reset}`,
  medium: `${c.yellow}▲${c.reset}`,
  low: `${c.blue}●${c.reset}`,
  info: `${c.dim}·${c.reset}`,
};

function minutes(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function wrap(text: string, width: number, indent: string): string {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line.length + w.length + 1 > width) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => indent + l).join("\n");
}

function costLabel(f: Finding): string {
  const bits: string[] = [`${f.cost.occurrences}×`];
  if (f.cost.sessions > 0) bits.push(`${f.cost.sessions} sessions`);
  if (f.cost.wastedMs > 0) bits.push(`~${minutes(f.cost.wastedMs)} lost`);
  return bits.join(" · ");
}

const TREND_MARK: Record<string, string> = {
  improving: `${c.green}↓ improving${c.reset}`,
  worsening: `${c.red}↑ worsening${c.reset}`,
  steady: `${c.dim}→ steady${c.reset}`,
  unknown: "",
};

export class TerminalReportWriter implements ReportWriter {
  readonly id = "terminal";

  render(report: AnalysisReport): string {
    const out: string[] = [];
    const m = report.metrics;

    const scope =
      report.scope.kind === "project" ? (report.scope.path ?? "").split("/").pop() : "all projects";

    out.push("");
    out.push(
      `${c.bold}Bottleneck Inspector${c.reset} ${c.dim}·${c.reset} ${report.mode} mode ${c.dim}·${c.reset} ${scope}`,
    );

    if (m.sessions === 0) {
      out.push("");
      out.push(`  ${c.dim}No sessions matched. Try --scope all, or widen --since.${c.reset}`);
      out.push("");
      for (const w of report.warnings) out.push(`  ${c.dim}${w}${c.reset}`);
      out.push("");
      return out.join("\n");
    }

    const days =
      report.window.from && report.window.to
        ? Math.max(1, Math.round((report.window.to - report.window.from) / 86_400_000))
        : 0;
    const agents = Object.entries(m.agents)
      .map(([a, n]) => `${a} ${n}`)
      .join(", ");

    out.push(
      `${c.dim}${m.sessions} sessions · ${m.projects} projects · ${days}d window · ${agents}${c.reset}`,
    );
    out.push("");

    // Headline number.
    const idx = m.automationIndex;
    const idxColor = idx >= 70 ? c.green : idx >= 50 ? c.yellow : c.red;
    const filled = Math.round(idx / 5);
    out.push(
      `  ${c.bold}Automation Index${c.reset}  ${idxColor}${idx}/100${c.reset}  ${c.dim}${"█".repeat(filled)}${"░".repeat(20 - filled)}${c.reset}`,
    );
    out.push(
      `  ${c.dim}one intervention every ${m.turnsPerIntervention.toFixed(1)} turns · ${Math.round(m.toolErrorRate * 100)}% tool errors · ${m.tokens.cacheHitRate === null ? "context reuse n/a" : `${Math.round(m.tokens.cacheHitRate * 100)}% context reuse`}${c.reset}`,
    );
    out.push("");

    const bySeverity = { high: 0, medium: 0, low: 0, info: 0 };
    for (const f of report.findings) bySeverity[f.severity]++;
    out.push(
      `  ${c.red}${bySeverity.high} high${c.reset}  ${c.yellow}${bySeverity.medium} medium${c.reset}  ${c.blue}${bySeverity.low} low${c.reset}  ${c.dim}${bySeverity.info} info${c.reset}`,
    );
    out.push("");

    // Group by lens, ordering lenses by their most severe finding, so a lens
    // heading is printed exactly once.
    const byLens = new Map<string, Finding[]>();
    for (const f of report.findings) {
      const list = byLens.get(f.lens) ?? [];
      list.push(f);
      byLens.set(f.lens, list);
    }
    const lenses = [...byLens.entries()].sort((a, b) => {
      const worst = (fs: Finding[]) => Math.min(...fs.map((f) => SEVERITY_RANK[f.severity]));
      return worst(a[1]) - worst(b[1]);
    });

    for (const [lens, findings] of lenses) {
      out.push(`${c.cyan}${lens.toUpperCase()}${c.reset}`);
      for (const f of findings) {
        out.push(`  ${SEVERITY_MARK[f.severity]} ${c.bold}${f.title}${c.reset}`);
        out.push(
          `    ${c.dim}${f.ruleId} · ${costLabel(f)}${TREND_MARK[f.trend] ? ` · ${TREND_MARK[f.trend]}` : ""}${c.reset}`,
        );
        out.push(wrap(f.detail, 76, "    "));
        out.push(`${c.green}    → ${c.reset}${wrap(f.recommendation, 72, "      ").trimStart()}`);
        if (f.disclaimer) {
          out.push(`${c.dim}${wrap(`Note: ${f.disclaimer}`, 76, "    ")}${c.reset}`);
        }
        if (f.evidence.length > 0) {
          const first = f.evidence[0];
          out.push(`    ${c.dim}e.g. ${first?.snippet}${c.reset}`);
          if (f.cost.occurrences > 1) {
            out.push(`    ${c.dim}     see all, aidascore examples ${f.ruleId}${c.reset}`);
          }
        }
        out.push("");
      }
    }

    if (report.guidance) {
      out.push(`${c.cyan}GUIDANCE${c.reset} ${c.dim}(${report.guidance.producedBy})${c.reset}`);
      out.push(wrap(report.guidance.summary, 76, "  "));
      out.push("");
      for (const p of report.guidance.priorities.slice(0, 5)) {
        out.push(`  ${c.bold}${p.title}${c.reset}`);
        out.push(wrap(p.why, 74, "    "));
        out.push(`    ${c.dim}grounded in: ${p.groundedIn.join(", ")}${c.reset}`);
      }
      out.push("");
    }

    if (report.warnings.length > 0) {
      out.push(`${c.dim}warnings${c.reset}`);
      for (const w of report.warnings.slice(0, 8)) out.push(`  ${c.dim}${w}${c.reset}`);
      if (report.warnings.length > 8) {
        out.push(`  ${c.dim}+${report.warnings.length - 8} more${c.reset}`);
      }
      out.push("");
    }

    out.push(`${c.dim}${"─".repeat(60)}${c.reset}`);
    for (const line of REPORT_DISCLAIMERS) {
      out.push(`${c.dim}${wrap(line, 74, "  ")}${c.reset}`);
      out.push("");
    }

    return out.join("\n");
  }
}

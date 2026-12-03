#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { analyze } from "./application/analyze.js";
import { allRules } from "./application/registry.js";
import { MODE_POLICY, NEVER_SENT } from "./application/modes.js";
import { installBuiltinRules } from "./rules/index.js";
import { createDependencies } from "./composition/node.js";
import { TerminalReportWriter } from "./adapters/report/terminal.js";
import { HtmlReportWriter } from "./adapters/report/html.js";
import { FsArtifactWriter } from "./adapters/fs/artifact-writer.js";
import type { AgentId, AnalysisMode, AnalyzeInput, LensId, Scope } from "./domain/index.js";
import { LENS_IDS } from "./domain/index.js";

interface Args {
  command: string;
  positional: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | boolean>();
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const eq = key.indexOf("=");
    if (eq !== -1) {
      flags.set(key.slice(0, eq), key.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(key, next);
      i++;
    } else {
      flags.set(key, true);
    }
  }

  const known = new Set(["rules", "egress", "examples", "doctor", "analyze"]);
  const command = positional[0] && known.has(positional[0]) ? positional.shift()! : "analyze";
  return { command, positional, flags };
}

/** "30d", "12h", "8w" → epoch ms lower bound. */
function parseSince(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^(\d+)\s*([hdwm])$/i.exec(value.trim());
  if (!m || m[1] === undefined || m[2] === undefined) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const ms =
    unit === "h"
      ? 3_600_000
      : unit === "d"
        ? 86_400_000
        : unit === "w"
          ? 604_800_000
          : 2_592_000_000;
  return Date.now() - n * ms;
}

function str(flags: Args["flags"], key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function list(flags: Args["flags"], key: string): string[] | null {
  const v = str(flags, key);
  return v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
}

function resolveScope(flags: Args["flags"]): Scope {
  const explicit = str(flags, "scope");
  const path = resolve(str(flags, "path") ?? process.cwd());

  if (explicit === "all") return { kind: "all", path: null };
  if (explicit === "project") return { kind: "project", path };

  // Default: scope to the project when run inside a repository.
  return existsSync(resolve(path, ".git"))
    ? { kind: "project", path }
    : { kind: "all", path: null };
}

const HELP = `Bottleneck Inspector, analyse your AI coding sessions, locally.

USAGE
  aidascore [options]              analyse and print a report
  aidascore examples <rule-id>     show every recorded example for a rule
  aidascore rules                  list the rule set
  aidascore egress [mode]          print exactly what leaves this machine
  aidascore doctor [--json]        what this machine can and cannot read

OPTIONS
  --scope project|all      default: project when inside a git repo, else all
  --path <dir>             project root to scope to (default: cwd)
  --since <30d|12h|4w>     only sessions in this window
  --mode light|analysis|deep
                           light is fully local and needs no account
  --agents claude,codex,cursor
  --lenses security,practices,effectiveness,repo
  --max-sessions <n>       cap transcripts parsed, newest first (default 400)
  --fix                    apply the suggested config changes (default: preview)
  --html <file>            write an HTML report
  --json <file>            write the raw report as JSON
  --verbose | --quiet

EXAMPLES
  bottleneck-inspector --since 30d
  bottleneck-inspector --scope all --html report.html
  bottleneck-inspector --lenses security --since 90d
  aidascore examples practices/repeated-failure-loop
  bottleneck-inspector --fix                  apply the suggested changes
`;

/**
 * `node:sqlite` is how the Cursor adapter reads session stores without adding
 * a runtime dependency. Node prints an experimental warning for it on every
 * run, which is our choice and not something the user can act on, so that one
 * warning is suppressed and every other warning still surfaces.
 */
function silenceExpectedWarnings(): void {
  // Adding a listener does not replace Node's default printer, it has to be
  // removed first, then the ones worth showing re-emitted by hand.
  process.removeAllListeners("warning");
  process.on("warning", (warning) => {
    const expected = warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message);
    if (!expected) process.stderr.write(`${warning.name}: ${warning.message}\n`);
  });
}

async function main(): Promise<number> {
  silenceExpectedWarnings();
  const args = parseArgs(process.argv.slice(2));

  if (args.flags.has("help") || args.flags.has("h")) {
    process.stdout.write(HELP);
    return 0;
  }

  installBuiltinRules();

  if (args.command === "rules") {
    const rules = allRules().sort((a, b) => a.id.localeCompare(b.id));
    process.stdout.write(`\n${rules.length} rules\n\n`);
    for (const lens of LENS_IDS) {
      const inLens = rules.filter((r) => r.lens === lens);
      if (inLens.length === 0) continue;
      process.stdout.write(`${lens}\n`);
      for (const r of inLens) {
        process.stdout.write(`  ${r.id.padEnd(42)} ${r.what}\n`);
      }
      process.stdout.write("\n");
    }
    return 0;
  }

  /**
   * What this machine can and cannot do, before anything is analysed.
   *
   * The app has no terminal to print a warning into, and a desktop user has no
   * reason to know that Cursor needs a SQLite module or that an agent CLI has
   * to be on PATH. So readiness is reported as data the app can render, rather
   * than as warnings buried in a report the user may never reach.
   */
  if (args.command === "doctor") {
    const deps = createDependencies({ quiet: true });

    const agents = await Promise.all(
      deps.transcripts.map(async (a) => {
        const availability = await a.detect();
        return {
          id: a.descriptor.id,
          label: a.descriptor.label,
          available: availability.available,
          reason: availability.reason,
        };
      }),
    );

    const engines = await Promise.all(
      deps.intelligence.map(async (i) => {
        const availability = await i.detect();
        return {
          id: i.id,
          label: i.label,
          available: availability.available,
          version: availability.version,
          reason: availability.reason,
        };
      }),
    );

    const readable = agents.filter((a) => a.available);
    const doctor = {
      ok: readable.length > 0,
      // Light mode is entirely local and needs nothing installed. The engines
      // only matter for the modes that ask an agent CLI to interpret results.
      lightMode: readable.length > 0,
      interpretation: engines.some((e) => e.available),
      agents,
      engines,
    };

    if (args.flags.has("json")) {
      process.stdout.write(`${JSON.stringify(doctor, null, 2)}\n`);
      return doctor.ok ? 0 : 1;
    }

    process.stdout.write("\nAgent transcripts\n");
    for (const a of agents) {
      process.stdout.write(
        `  ${a.available ? "✓" : "×"} ${a.label.padEnd(14)} ${a.reason ?? "found"}\n`,
      );
    }
    process.stdout.write("\nInterpretation engines, for analysis and deep modes\n");
    for (const e of engines) {
      process.stdout.write(
        `  ${e.available ? "✓" : "×"} ${e.label.padEnd(14)} ${e.reason ?? e.version ?? "found"}\n`,
      );
    }
    process.stdout.write(
      `\n${doctor.ok ? "Ready. Light mode needs nothing else installed." : "No agent transcripts found on this machine."}\n\n`,
    );
    return doctor.ok ? 0 : 1;
  }

  if (args.command === "egress") {
    const mode = (args.positional[0] ?? "deep") as AnalysisMode;
    const policy = MODE_POLICY[mode];
    if (!policy) {
      process.stderr.write(`unknown mode: ${mode}\n`);
      return 2;
    }
    process.stdout.write(`\n${policy.label} mode, what leaves this machine\n\n`);
    for (const e of policy.egress) process.stdout.write(`  • ${e}\n`);
    process.stdout.write("\nNever sent, in any mode\n\n");
    for (const e of NEVER_SENT) process.stdout.write(`  × ${e}\n`);
    process.stdout.write(
      "\nInference runs through an agent CLI you already installed and signed in to.\nBottleneck Inspector holds no API key and opens no network connection of its own.\n\n",
    );
    return 0;
  }

  const mode = (str(args.flags, "mode") ?? "light") as AnalysisMode;
  if (!MODE_POLICY[mode]) {
    process.stderr.write(`unknown mode: ${mode}\n`);
    return 2;
  }

  const maxRaw = str(args.flags, "max-sessions");
  const input: AnalyzeInput = {
    scope: resolveScope(args.flags),
    mode,
    since: parseSince(str(args.flags, "since")),
    agents: list(args.flags, "agents") as AgentId[] | null,
    lenses: list(args.flags, "lenses") as LensId[] | null,
    maxSessions: maxRaw ? Number(maxRaw) : 400,
  };

  const deps = createDependencies({
    verbose: args.flags.has("verbose"),
    quiet: args.flags.has("quiet"),
  });

  const started = Date.now();
  const report = await analyze(input, deps);
  const elapsed = Date.now() - started;

  if (args.command === "examples") {
    const ruleId = args.positional[0];
    if (!ruleId) {
      process.stderr.write("usage: aidascore examples <rule-id>\n");
      return 2;
    }
    const finding = report.findings.find((f) => f.ruleId === ruleId);
    if (!finding) {
      process.stderr.write(`no finding for ${ruleId} in this scope\n`);
      return 1;
    }
    process.stdout.write(`\n${finding.title}\n${finding.ruleId}\n\n`);
    if (finding.disclaimer) process.stdout.write(`  Note: ${finding.disclaimer}\n\n`);
    for (const e of finding.evidence) {
      const when = e.ts ? new Date(e.ts).toISOString().slice(0, 16).replace("T", " ") : "—";
      process.stdout.write(`  ${when}  ${e.project}\n    ${e.snippet}\n\n`);
    }
    const shown = finding.evidence.length;
    if (finding.cost.occurrences > shown) {
      process.stdout.write(
        `  showing ${shown} of ${finding.cost.occurrences} occurrences (examples are capped)\n\n`,
      );
    }
    return 0;
  }

  const htmlPath = str(args.flags, "html");
  if (htmlPath) {
    const surface = str(args.flags, "surface") === "app" ? "app" : "cli";
    await writeFile(htmlPath, new HtmlReportWriter(surface).render(report), "utf8");
  }
  const jsonPath = str(args.flags, "json");
  if (jsonPath) {
    await writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");
  }

  process.stdout.write(new TerminalReportWriter().render(report));

  // Proposed fixes come last: they are the action to take after reading the
  // findings. Written only on an explicit --fix.
  if (report.artifacts.length > 0) {
    const root = report.scope.path;
    const write = args.flags.has("fix") && root !== null;

    process.stdout.write(`\x1b[36m${write ? "APPLYING CHANGES" : "SUGGESTED CHANGES"}\x1b[0m\n`);

    for (const a of report.artifacts) {
      process.stdout.write(
        `\n  \x1b[1m${a.path}\x1b[0m \x1b[2m(${a.action}) · addresses ${a.ruleIds.join(", ")}\x1b[0m\n`,
      );
      process.stdout.write(`  \x1b[2m${a.rationale}\x1b[0m\n\n`);
      for (const line of a.preview.split("\n")) {
        process.stdout.write(`  \x1b[32m+\x1b[0m ${line}\n`);
      }
    }

    if (write) {
      const writer = new FsArtifactWriter();
      process.stdout.write("\n");
      for (const a of report.artifacts) {
        const result = await writer.apply(root, a);
        const mark = result.status === "unchanged" ? "·" : "✓";
        process.stdout.write(
          `  ${mark} ${result.path} ${result.status}${result.note ? `, ${result.note}` : ""}\n`,
        );
      }
      process.stdout.write("\n  Re-run in a week to see whether these findings have dropped.\n");
    } else {
      process.stdout.write(
        root === null
          ? "\n  Fixes apply to a single repo, re-run with --scope project.\n"
          : "\n  Nothing was written. Apply with --fix.\n",
      );
    }
    process.stdout.write("\n");
  }

  if (htmlPath) process.stdout.write(`  HTML report → ${resolve(htmlPath)}\n`);
  if (jsonPath) process.stdout.write(`  JSON report → ${resolve(jsonPath)}\n`);
  process.stdout.write(`  ${(elapsed / 1000).toFixed(1)}s\n\n`);

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    process.stderr.write(`\naidascore failed: ${String(err)}\n`);
    process.exit(1);
  });

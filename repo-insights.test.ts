import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyze,
  type AnalysisReport,
  type AnalysisDependencies,
  type RepoProfile,
} from "aidascore";
import { createRepoInsightsJobs } from "./repo-insights.server.ts";
import { summarizeRepoInsights } from "./repo-insights-shape.ts";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import type { z } from "zod";

function report(): AnalysisReport {
  return {
    generatedAt: 1_700_000_000_000,
    metrics: { sessions: 0 },
    repo: { root: "/private/sensitive-repo" },
    readiness: {
      score: 70,
      checks: [
        {
          label: "Context at /private/sensitive-repo/AGENTS.md",
          pass: true,
          note: "/private/sensitive-repo/AGENTS.md",
        },
      ],
    },
    findings: [
      {
        ruleId: "repo/test",
        lens: "repo",
        severity: "high",
        title: "Review /private/sensitive-repo/src/secret.ts",
        recommendation: "Inspect /private/sensitive-repo/src/secret.ts",
        cost: { wastedMs: 60_000, occurrences: 2 },
        evidence: [{ snippet: "secret transcript" }],
      },
    ],
    warnings: ["unreadable transcript /private/sensitive-repo/secret.json"],
  } as unknown as AnalysisReport;
}

async function flushJobs(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("repo insights summary", () => {
  it("redacts the repository pr without corrupting prose in every projected text field", () => {
    const input = report();
    assert.ok(input.repo);
    assert.ok(input.readiness);
    input.repo.name = "pr";
    const text = "Improve project progress and preserve precise promises; inspect pr.";
    const expected =
      "Improve project progress and preserve precise promises; inspect [local path].";
    Object.assign(input.findings[0], {
      title: text,
      recommendation: text,
      detail: text,
      impact: text,
      disclaimer: text,
    });
    input.readiness.checks = [{ label: text, pass: true, note: text }];
    const result = summarizeRepoInsights(input);
    assert.deepEqual(
      [
        result.findings[0].title,
        result.findings[0].recommendation,
        result.findings[0].detail,
        result.findings[0].impact,
        result.findings[0].disclaimer,
        result.readiness?.checks[0].label,
        result.readiness?.checks[0].note,
      ],
      Array(7).fill(expected),
    );
  });

  it("uses exact case and Unicode code-point word boundaries only for repository names", () => {
    const input = report();
    assert.ok(input.repo);
    input.repo.name = "pr";
    const adjacent = ["A", "é", "私", "7", "\u0301", "_", "\u203f", "\u200c", "\u200d", "𐐀", "𝟙"];
    for (const neighbor of adjacent) {
      const text = `${neighbor}pr pr${neighbor}`;
      input.findings[0].detail = text;
      assert.equal(summarizeRepoInsights(input).findings[0].detail, text, JSON.stringify(neighbor));
    }
    input.findings[0].detail = "pr (pr) pr! x-pr-y PR Pr improve progress";
    assert.equal(
      summarizeRepoInsights(input).findings[0].detail,
      "[local path] ([local path]) [local path]! x-[local path]-y PR Pr improve progress",
    );
    input.findings[0].detail = "A\udc00pr pr\ud800A";
    assert.equal(
      summarizeRepoInsights(input).findings[0].detail,
      "A\udc00[local path] [local path]\ud800A",
    );
  });

  it("keeps every known path unconditional, including slashless and literal metacharacter paths", () => {
    const input = report();
    assert.ok(input.repo);
    Object.assign(input.repo, {
      root: "pr",
      name: "unrelated-repository",
      agentContextFiles: ["a+b[0]", "vault key"],
      vendoredPaths: ["bare", "relative/secret"],
      riskyTrackedFiles: ["C:\\private\\secret", "私密"],
      largestFiles: [{ path: "bulk", bytes: 1, lines: 1, ext: "", depth: 0 }],
    });
    input.findings[0].detail =
      "progress a+b[0] vault key embareed relative/secret C:\\private\\secret 私密 bulk";
    assert.equal(
      summarizeRepoInsights(input).findings[0].detail,
      "[local path]ogress [local path] [local path] em[local path]ed [local path] [local path] [local path] [local path]",
    );
  });

  it("matches repository names literally without regex interpolation or Unicode normalization", () => {
    const input = report();
    assert.ok(input.repo);
    for (const name of ["a+b[0]", "space name", "cash$^", "(pr)"]) {
      input.repo.name = name;
      input.findings[0].detail = `before ${name} after ${name}x`;
      assert.equal(
        summarizeRepoInsights(input).findings[0].detail,
        `before [local path] after ${name}x`,
        name,
      );
    }
    input.repo.name = "é";
    input.findings[0].detail = "é e\u0301 É";
    assert.equal(summarizeRepoInsights(input).findings[0].detail, "[local path] e\u0301 É");
  });

  it("bounds large repeated literal input without spreading ranges as call arguments", () => {
    const input = report();
    assert.ok(input.repo);
    input.repo.name = "pr";
    input.repo.agentContextFiles = ["secret"];
    const expected = "[local path] ".repeat(100).slice(0, 1200);
    for (const literal of ["pr", "secret"]) {
      input.findings[0].detail = `${literal} `.repeat(130_000);
      assert.equal(summarizeRepoInsights(input).findings[0].detail, expected, literal);
    }
  });

  it("keeps repeated visible names and paths redacted among many hidden HTML matches", () => {
    const input = report();
    assert.ok(input.repo);
    input.repo.name = "pr";
    input.repo.agentContextFiles = ["secret"];
    input.findings[0].detail =
      'pr <b data-name="pr" data-path="secret">progress</b> secret '.repeat(10_000);
    const expected = "[local path] progress [local path] ".repeat(100).slice(0, 1200);
    assert.equal(summarizeRepoInsights(input).findings[0].detail, expected);
  });

  it("unions overlapping original ranges without rescanning generated or existing placeholders", () => {
    const input = report();
    assert.ok(input.repo);
    for (const name of ["local", "path", "local path"]) {
      input.repo.name = name;
      input.repo.agentContextFiles = ["alpha beta", "beta gamma", "local", "path"];
      input.findings[0].detail =
        "[local path] alpha beta gamma /private/sensitive-repo nested/file.ts";
      assert.equal(
        summarizeRepoInsights(input).findings[0].detail,
        "[local path] [local path] [local path] [local path]",
        name,
      );
    }
  });

  it("removes hidden HTML attributes but fully masks sensitive values spanning tags", () => {
    const input = report();
    assert.ok(input.repo);
    input.repo.name = "pr";
    input.repo.agentContextFiles = ["vault secret", "left<b>hidden</b>right"];
    input.findings[0].detail =
      '<span data-name="pr" data-path="vault secret" data-marker="[local path]">progress</span> left<b>hidden</b>right pr';
    assert.equal(
      summarizeRepoInsights(input).findings[0].detail,
      "progress [local path] [local path]",
    );
    input.repo.name = "repo<b>name";
    input.findings[0].detail = "visible repo<b>name remains";
    assert.equal(summarizeRepoInsights(input).findings[0].detail, "visible [local path] remains");
  });

  it("retains ordered findings, more than six meaningful checks, and structured coverage diagnostics", () => {
    const input = report();
    assert.ok(input.readiness);
    const finding = input.findings[0];
    input.findings = Array.from({ length: 9 }, (_, index) => ({
      ...finding,
      ruleId: `repo/rule-${index}`,
      title: `Finding ${index}`,
      detail: `Observed ${index} retries`,
      impact: "Repeated retries consume context",
      disclaimer: null,
      cost: { occurrences: index + 1, sessions: 1, wastedMs: 60000, wastedTokens: null },
      lastSeen: 1700000000000,
    }));
    input.readiness.checks = Array.from({ length: 8 }, (_, index) => ({
      label: `Check ${index}`,
      pass: index % 2 === 0,
      note: `${index + 1} verification commands, 12 test files`,
    }));
    input.metrics.agents = { claude: 2, codex: 3, cursor: 0 };
    input.metrics.sessions = 5;
    input.warnings = [
      "Codex: analysed the 80 most recent of 100 transcripts (raise --max-sessions for the full set)",
      "Cursor: node:sqlite unavailable, Cursor sessions cannot be read",
    ];
    const summary = summarizeRepoInsights(input);
    assert.equal(summary.findings.length, 9);
    assert.deepEqual(
      summary.findings.map((item) => item.ruleId),
      input.findings.map((item) => item.ruleId),
    );
    assert.equal(summary.readiness?.checks.length, 8);
    assert.equal(summary.readiness?.checks[0].note, "1 verification commands, 12 test files");
    assert.deepEqual(summary.analysis, {
      version: 1,
      totalFindings: 9,
      totalReadinessChecks: 8,
      warningCount: 2,
      warnings: [
        { source: "codex", kind: "truncated", count: 1 },
        { source: "cursor", kind: "unavailable", count: 1 },
      ],
      sourceSessions: [
        { source: "claude", sessions: 2 },
        { source: "codex", sessions: 3 },
        { source: "cursor", sessions: 0 },
      ],
    });
    assert.equal(summary.findings[0].detail, "Observed 0 retries");
    assert.deepEqual(summary.findings[0].cost, { occurrences: 1, sessions: 1, wastedMs: 60000 });
  });
  it("keeps only bounded, path-free AIDA facts and a coverage caveat", () => {
    const summary = summarizeRepoInsights(report());
    const text = JSON.stringify(summary);
    assert.equal(summary.state, "ready");
    assert.equal(summary.coverage?.sessions, 0);
    assert.match(summary.coverage?.caveat ?? "", /not a clean bill of health/);
    assert.match(summary.coverage?.caveat ?? "", /OpenCode/);
    assert.equal(summary.readiness?.score, 70);
    assert.equal(summary.findings.length, 1);
    assert.equal(text.includes("/private/sensitive-repo"), false);
    assert.equal(text.includes("secret transcript"), false);
    assert.deepEqual(summary.analysis?.warnings, [{ source: null, kind: "unreadable", count: 1 }]);
    assert.equal(text.includes("unreadable transcript"), false);
    assert.equal(text.includes("html"), false);
  });

  it("reports exact totals while bounding both ordered collections at fifty", () => {
    const input = report();
    assert.ok(input.readiness);
    const finding = input.findings[0],
      check = input.readiness.checks[0];
    input.findings = Array.from({ length: 61 }, (_, index) => ({
      ...finding,
      ruleId: `repo/rule-${index}`,
      detail: "d".repeat(2000),
      impact: "i".repeat(2000),
      recommendation: "r".repeat(2000),
    }));
    input.readiness.checks = Array.from({ length: 63 }, (_, index) => ({
      ...check,
      label: `Check ${index}`,
      note: "n".repeat(2000),
    }));
    const result = summarizeRepoInsights(input);
    assert.equal(result.findings.length, 50);
    assert.equal(result.readiness?.checks.length, 50);
    assert.equal(result.findings[49].ruleId, "repo/rule-49");
    assert.equal(result.analysis?.totalFindings, 61);
    assert.equal(result.analysis?.totalReadinessChecks, 63);
    assert.equal(result.findings[0].detail?.length, 1200);
    assert.equal(result.findings[0].impact?.length, 1200);
    assert.equal(result.findings[0].recommendation.length, 280);
    assert.equal(result.readiness?.checks[0].note.length, 1200);
  });

  it("keeps unknown legacy values absent and rejects invalid numeric optional facts", () => {
    const legacy = summarizeRepoInsights(report());
    assert.deepEqual(legacy.analysis?.sourceSessions, []);
    for (const field of ["detail", "impact", "disclaimer", "cost", "lastSeen"])
      assert.equal(Object.hasOwn(legacy.findings[0], field), false);
    const input = report();
    input.metrics.agents = { claude: 0, codex: NaN, cursor: 1.5 };
    Object.assign(input.metrics.agents, { unsupported: 9 });
    Object.assign(input.findings[0], {
      lastSeen: Infinity,
      cost: { occurrences: 2, sessions: NaN, wastedMs: Infinity },
    });
    const result = summarizeRepoInsights(input);
    assert.deepEqual(result.analysis?.sourceSessions, [{ source: "claude", sessions: 0 }]);
    assert.equal(Object.hasOwn(result.findings[0], "cost"), false);
    assert.equal(Object.hasOwn(result.findings[0], "lastSeen"), false);
    assert.equal(result.findings[0].costLabel, "Cost unavailable");
  });

  it("groups diagnostic enums and counts without leaking warnings, exceptions, or transcript paths", () => {
    const input = report();
    input.warnings = [
      "Claude Code: no ~/.claude/projects",
      "Claude Code: no ~/.claude/projects",
      "Codex: locate failed (Error: secret-location)",
      "unreadable transcript secret-file: secret-exception",
      "rule repo/test failed: secret-error",
      "Cursor: unfamiliar diagnostic with private text",
    ];
    const result = summarizeRepoInsights(input),
      text = JSON.stringify(result);
    assert.equal(result.analysis?.warningCount, 6);
    assert.deepEqual(result.analysis?.warnings, [
      { source: "claude", kind: "unavailable", count: 2 },
      { source: "codex", kind: "unreadable", count: 1 },
      { source: null, kind: "unreadable", count: 1 },
      { source: null, kind: "analysis", count: 1 },
      { source: "cursor", kind: "analysis", count: 1 },
    ]);
    for (const forbidden of [
      "secret-location",
      "secret-file",
      "secret-exception",
      "secret-error",
      "private text",
      "~/.claude",
    ])
      assert.equal(text.includes(forbidden), false);
  });

  it("sanitizes real AIDA repo-rule relative paths and readiness notes without losing useful aggregates", async () => {
    const repo: RepoProfile = {
      root: "/private/secret-root",
      name: "secret-repository",
      isGitRepo: true,
      fileCount: 10,
      totalBytes: 10000,
      totalLines: 3000,
      maxDepth: 2,
      largestFiles: [
        { path: "src/private-module.ts", bytes: 10000, lines: 3000, ext: ".ts", depth: 1 },
      ],
      byExtension: {},
      hotDirectories: [],
      hasTests: true,
      testFileCount: 2,
      testCommands: ["npm test"],
      buildCommands: ["npm run build"],
      lintCommands: [],
      hasReadme: true,
      hasLockfile: true,
      hasIgnoreFile: true,
      agentContextFiles: ["nested folder/PRIVATE_GUIDE.md"],
      packageManifests: ["package.json"],
      vendoredPaths: ["generated/PRIVATE_OUTPUT"],
      riskyTrackedFiles: [".env.private-secret"],
    };
    const deps: AnalysisDependencies = {
      transcripts: [],
      repo: { scan: async () => repo },
      git: {
        facts: async () => {
          throw new Error("Light mode must not read git");
        },
      },
      intelligence: [],
      index: null,
      clock: { now: () => 1700000000000 },
      logger: { debug() {}, warn() {}, progress() {} },
    };
    const actual = await analyze(
      {
        scope: { kind: "project", path: repo.root },
        mode: "light",
        since: null,
        agents: null,
        lenses: ["repo"],
        maxSessions: 80,
      },
      deps,
    );
    assert.ok(actual.findings.some((finding) => finding.detail.includes("src/private-module.ts")));
    assert.ok(actual.readiness?.checks.some((check) => check.note.includes("PRIVATE_GUIDE")));
    const result = summarizeRepoInsights(actual),
      text = JSON.stringify(result);
    for (const forbidden of [
      repo.root,
      repo.name,
      "src/private-module.ts",
      "PRIVATE_GUIDE",
      "PRIVATE_OUTPUT",
      ".env.private-secret",
    ])
      assert.equal(text.includes(forbidden), false, forbidden);
    assert.ok(result.findings.some((finding) => finding.detail?.includes("3,000 lines")));
    assert.ok(
      result.readiness?.checks.some(
        (check) => check.note === "1 verification commands, 2 test files",
      ),
    );
  });

  it("redacts lexical absolute, relative, filename, markdown and Windows path sentinels", () => {
    const input = report();
    assert.ok(input.readiness);
    const paths = [
      "/private/absolute-sentinel",
      "src/relative-sentinel.ts",
      "../parent-sentinel/file",
      "./child-sentinel/file",
      "C:\\Users\\drive-sentinel\\file.ts",
      "\\\\host\\unc-sentinel\\file.ts",
      ".github/workflows/ci-sentinel.yml",
      "bare-sentinel.ts",
      "bare-punct-sentinel.ts.",
    ];
    const text = paths.map((path) => `\`${path}\``).join(" ");
    Object.assign(input.findings[0], {
      detail: text,
      impact: text,
      disclaimer: text,
      title: text,
      recommendation: text,
      lastSeen: null,
    });
    input.readiness.checks[0].note = text;
    const output = JSON.stringify(summarizeRepoInsights(input));
    for (const sentinel of [
      "absolute-sentinel",
      "relative-sentinel",
      "parent-sentinel",
      "child-sentinel",
      "drive-sentinel",
      "unc-sentinel",
      "ci-sentinel",
      "bare-sentinel",
      "bare-punct-sentinel",
    ])
      assert.equal(output.includes(sentinel), false);
  });

  it("actual host-compiled RPC schema retains rich fields and rejects inconsistent recorded source counts", async () => {
    const pluginDirectory = path.dirname(fileURLToPath(import.meta.url));
    const hostDirectory = process.env.PROFILER_TEST_HOST_SOURCE
      ? path.resolve(process.env.PROFILER_TEST_HOST_SOURCE)
      : path.resolve(pluginDirectory, "..", "openKals");
    const compilerPath = path.join(
      hostDirectory,
      "packages/server/dist/server/server/plugins/compiler.js",
    );
    const { compilePlugin } = await import(pathToFileURL(compilerPath).href);
    const bundles = await compilePlugin(path.join(pluginDirectory, "index.tsx"));
    const requireHost = createRequire(path.join(hostDirectory, "package.json"));
    const requirePlugin = createRequire(import.meta.url);
    const factory: unknown = vm.runInNewContext(bundles.serverBundle, {
      console,
      process,
      Buffer,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
    });
    assert.ok(typeof factory === "function");
    // Resolve the actual host SDK, just as the production host does. No replacement exports.
    const exports: unknown = factory((specifier: string) =>
      specifier === "@openkals/plugin/server" ? requireHost(specifier) : requirePlugin(specifier),
    );
    assert.ok(exports && typeof exports === "object" && "default" in exports);
    const contribute = exports.default;
    assert.ok(typeof contribute === "function");
    const contracts = new Map<string, z.ZodType>();
    const cleanup: unknown = contribute({
      handle(contract: { name: string; output: z.ZodType }, _handler: unknown) {
        contracts.set(contract.name, contract.output);
      },
    });
    assert.ok(typeof cleanup === "function");
    try {
      assert.deepEqual(
        [...contracts.keys()].sort(),
        [
          "profiler.repo_insights.start.request",
          "profiler.repo_insights.status.request",
          "profiler.report",
        ].sort(),
      );
      const schema = contracts.get("profiler.repo_insights.start.request");
      assert.ok(schema);
      const input = report();
      input.metrics.sessions = 2;
      input.metrics.agents = { claude: 1, codex: 1, cursor: 0 };
      Object.assign(input.findings[0], {
        detail: "Two retries",
        impact: "Context is reused",
        cost: { occurrences: 2, sessions: 1, wastedMs: 1500 },
        lastSeen: 1700000000000,
      });
      const value = summarizeRepoInsights(input);
      assert.equal(schema.safeParse(value).success, true);
      assert.ok(value.analysis);
      value.analysis.sourceSessions = [{ source: "claude", sessions: 3 }];
      assert.equal(schema.safeParse(value).success, false);
      value.analysis.sourceSessions = [
        { source: "claude", sessions: 1 },
        { source: "claude", sessions: 1 },
      ];
      assert.equal(schema.safeParse(value).success, false);
      value.analysis.sourceSessions = [];
      value.analysis.warningCount++;
      assert.equal(schema.safeParse(value).success, false);
    } finally {
      cleanup();
    }
  });
});

describe("repo insights jobs", () => {
  it("returns pending immediately, deduplicates canonical paths, caches, then refreshes", async () => {
    let scans = 0;
    let release!: (value: AnalysisReport) => void;
    const jobs = createRepoInsightsJobs({
      canonicalize: async () => "/canonical/repo",
      analyze: () => {
        scans++;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    assert.equal((await jobs.start({ cwd: "/alias" })).state, "pending");
    assert.equal((await jobs.start({ cwd: "/canonical/repo" })).state, "pending");
    await flushJobs();
    assert.equal(scans, 1);
    release(report());
    await flushJobs();
    assert.equal((await jobs.status({ cwd: "/alias" })).state, "ready");
    assert.equal((await jobs.start({ cwd: "/alias" })).state, "ready");
    assert.equal((await jobs.start({ cwd: "/alias", refresh: true })).state, "pending");
    await flushJobs();
    assert.equal(scans, 2);
    release(report());
    await flushJobs();
    jobs.dispose();
  });

  it("returns safe errors and does not leave failed jobs pending", async () => {
    const jobs = createRepoInsightsJobs({
      canonicalize: async () => "/canonical/repo",
      analyze: async () => {
        throw new Error("sensitive path /private/secret");
      },
    });
    assert.equal((await jobs.status({ cwd: "/repo" })).state, "error");
    assert.equal((await jobs.start({ cwd: "/repo" })).state, "pending");
    await flushJobs();
    const result = await jobs.status({ cwd: "/repo" });
    assert.equal(result.state, "error");
    assert.equal(JSON.stringify(result).includes("/private/secret"), false);
    jobs.dispose();
  });

  it("rejects relative folders and bounds queued repositories", async () => {
    const actual = createRepoInsightsJobs();
    assert.equal((await actual.start({ cwd: "relative/repo" })).state, "error");
    actual.dispose();

    const jobs = createRepoInsightsJobs({
      canonicalize: async (cwd) => cwd,
      analyze: () => new Promise<AnalysisReport>(() => {}),
    });
    for (let index = 0; index < 16; index++) {
      assert.equal((await jobs.start({ cwd: `/repo/${index}` })).state, "pending");
    }
    assert.equal((await jobs.start({ cwd: "/repo/overflow" })).state, "error");
    jobs.dispose();
  });
});

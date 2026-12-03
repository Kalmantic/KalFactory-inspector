import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "node:test";
import { analyze, createDependencies } from "aidascore";
import { summarizeRepoInsights } from "./repo-insights-shape.ts";
import { screenReport } from "./report-screen.ts";

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

async function installedEngineEvidence() {
  const entry = await realpath(fileURLToPath(import.meta.resolve("aidascore")));
  const dist = dirname(entry);
  const files: Array<{ path: string; sha256: string }> = [];
  async function visit(directory: string): Promise<void> {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const file = join(directory, item.name);
      if (item.isDirectory()) await visit(file);
      else if (item.isFile() && item.name.endsWith(".js")) {
        files.push({
          path: relative(dist, file),
          sha256: createHash("sha256")
            .update(await readFile(file))
            .digest("hex"),
        });
      }
    }
  }
  await visit(dist);
  files.sort((first, second) => first.path.localeCompare(second.path));
  return {
    resolvedAidaEntry: entry,
    installedDistJsFiles: files.length,
    installedDistJsManifestSha256: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
    installedHtmlSha256: files.find((file) => file.path === "adapters/report/html.js")?.sha256,
    scope:
      "Installed source-graph comparison; not exact packaged bytes or production transcript discovery. The local HTML renderer may differ from the pinned release dependency.",
  };
}

// Real filesystem/scanner/rules. No HOME changes, transcript discovery, agent
// parsing, providers, network, git process, daemon, browser or packaged app.
it("preserves real repo-analysis quality across both projections from one immutable snapshot", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "profiler-repo-parity-"));
  const canonical = await realpath(fixture);
  assert.ok(basename(fixture).startsWith("profiler-repo-parity-"));
  try {
    const nested = join(fixture, "private-layer-a", "b", "c", "d", "e", "f", "g", "h", "i");
    await mkdir(nested, { recursive: true });
    await mkdir(join(fixture, "vendor"));
    await writeFile(
      join(nested, "private-source-sentinel.ts"),
      "// private-content-sentinel\n".repeat(1000),
    );
    await writeFile(
      join(fixture, ".env.private-parity-sentinel"),
      "fixture-value-not-a-credential\n",
    );
    await writeFile(
      join(fixture, "package.json"),
      JSON.stringify({ name: "owned-parity-fixture", scripts: {} }),
    );

    const now = 1_700_000_000_000;
    const dependencies = createDependencies({ quiet: true });
    dependencies.transcripts = [];
    dependencies.intelligence = [];
    dependencies.clock = { now: () => now };
    const report = await analyze(
      {
        scope: { kind: "project", path: canonical },
        mode: "light",
        since: now - 30 * 24 * 60 * 60 * 1000,
        agents: null,
        lenses: null,
        maxSessions: 80,
      },
      dependencies,
    );
    assert.ok(report.repo);
    assert.ok(report.readiness);
    assert.deepEqual(report.scope, { kind: "project", path: canonical });
    assert.equal(report.metrics.sessions, 0);
    assert.deepEqual(report.metrics.agents, {});
    assert.deepEqual(report.warnings, []);
    assert.equal(report.guidance, null);
    assert.equal(report.repo.fileCount, 2);
    assert.equal(report.repo.maxDepth, 9);
    assert.equal(report.repo.largestFiles[0]?.lines, 1000);
    assert.deepEqual(
      report.findings.map((finding) => finding.ruleId),
      [
        "repo/not-independently-verifiable",
        "repo/no-agent-context",
        "repo/secrets-in-working-tree",
        "repo/oversized-files",
        "repo/unnavigable-structure",
        "repo/generated-content-tracked",
        "repo/no-entry-point-docs",
      ],
    );
    assert.equal(report.readiness.checks.length, 7);
    assert.equal(report.readiness.score, 0);
    assert.ok(
      report.findings.some((finding) => finding.detail.includes("private-source-sentinel.ts")),
    );
    assert.ok(report.findings.some((finding) => finding.evidence.length > 0));
    assert.equal(JSON.stringify(report).includes("private-content-sentinel"), false);
    assert.equal(JSON.stringify(report).includes("fixture-value-not-a-credential"), false);

    const original = structuredClone(report);
    freeze(report);
    const inspector = summarizeRepoInsights(report);
    const settings = screenReport(report);
    assert.deepEqual(
      report,
      original,
      "Neither projection may mutate the shared analysis snapshot",
    );
    assert.equal(inspector.state, "ready");
    assert.equal(inspector.generatedAt, settings.generatedAt);
    assert.equal(inspector.generatedAt, now);
    assert.deepEqual(inspector.coverage, {
      sessions: 0,
      scannedRepo: true,
      windowDays: 30,
      maxSessionsPerSource: 80,
      sources: ["Claude Code", "Codex", "Cursor"],
      caveat: "No sessions is not a clean bill of health. OpenCode sessions are not included.",
    });
    assert.deepEqual(inspector.analysis, {
      version: 1,
      totalFindings: 7,
      totalReadinessChecks: 7,
      warningCount: 0,
      warnings: [],
      sourceSessions: [],
    });
    assert.deepEqual(
      inspector.findings.map(({ ruleId, lens, severity, costLabel }) => ({
        ruleId,
        lens,
        severity,
        costLabel,
      })),
      settings.findings.map(({ ruleId, lens, severity, costLabel }) => ({
        ruleId,
        lens,
        severity,
        costLabel,
      })),
    );
    assert.equal(
      inspector.findings.length,
      7,
      "Real sixth and seventh findings must survive the old five-item cap",
    );
    assert.ok(inspector.readiness);
    assert.equal(inspector.readiness.score, report.readiness.score);
    assert.equal(
      inspector.readiness.checks.length,
      7,
      "The seventh real check must remain available to the UI",
    );
    assert.deepEqual(
      inspector.readiness.checks.map(({ label, pass }) => ({ label, pass })),
      report.readiness.checks.map(({ label, pass }) => ({ label, pass })),
    );
    assert.equal(inspector.readiness.checks[0]?.note, "no test or build command found");
    assert.equal(inspector.readiness.checks[2]?.note, report.readiness.checks[2]?.note);
    assert.equal(inspector.readiness.checks[3]?.note, "2 files, nested 9 deep");
    for (const [index, finding] of inspector.findings.entries()) {
      const actual = report.findings[index];
      assert.ok(actual);
      assert.ok(finding.cost);
      assert.deepEqual(finding.cost, {
        occurrences: actual.cost.occurrences,
        sessions: actual.cost.sessions,
        wastedMs: actual.cost.wastedMs,
      });
      assert.equal(finding.lastSeen, actual.lastSeen);
      assert.equal(finding.disclaimer, actual.disclaimer);
      assert.equal(finding.impact, actual.impact);
      assert.ok(
        typeof finding.detail === "string" &&
          finding.detail.length > 20 &&
          finding.detail.length <= 1200,
      );
      assert.ok(finding.recommendation.length > 20 && finding.recommendation.length <= 280);
      assert.equal(Object.hasOwn(finding, "evidence"), false);
      // Static repo findings measure occurrences, not session time or savings.
      assert.equal(finding.cost.sessions, 0);
      assert.equal(finding.cost.wastedMs, 0);
    }
    const oversized = inspector.findings.find(
      (finding) => finding.ruleId === "repo/oversized-files",
    );
    assert.ok(oversized?.detail?.includes("1,000 lines"));
    const text = JSON.stringify(inspector);
    for (const forbidden of [
      canonical,
      basename(canonical),
      "private-layer-a",
      "private-source-sentinel",
      ".env.private-parity-sentinel",
      "private-content-sentinel",
      "fixture-value-not-a-credential",
      '"evidence"',
      '"html"',
    ]) {
      assert.equal(text.includes(forbidden), false, `Inspector must not leak ${forbidden}`);
    }
    assert.match(settings.html, /No agent sessions have been recorded/);
    assert.match(settings.html, /Readiness score/);
    assert.equal(settings.html.includes("private-content-sentinel"), false);
    assert.equal(settings.html.includes("fixture-value-not-a-credential"), false);
    console.log(
      JSON.stringify({
        phase: "real-repo-same-snapshot-projection-parity",
        mode: report.mode,
        sourceOnly: true,
        transcriptDiscovery: false,
        intelligence: false,
        findings: report.findings.length,
        readinessChecks: report.readiness.checks.length,
        score: report.readiness.score,
        ruleIds: report.findings.map((finding) => finding.ruleId),
        ...(await installedEngineEvidence()),
      }),
    );
  } finally {
    assert.equal(await realpath(fixture), canonical, "Only remove this invocation's exact fixture");
    await rm(fixture, { recursive: true, force: false });
  }
});

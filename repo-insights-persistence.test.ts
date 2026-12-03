import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { AnalysisReport } from "aidascore";
import { createRepoInsightsJobs } from "./repo-insights.server.ts";
import { summarizeRepoInsights } from "./repo-insights-shape.ts";
import {
  MAX_SAVED_REPORT_BYTES,
  MAX_SAVED_REPORTS,
  repoInsightsStore,
  type RepoInsightsContext,
} from "./repo-insights-store.server.ts";

function report(cwd: string, score = 72): AnalysisReport {
  return {
    generatedAt: 1_700_000_000_000 + score,
    metrics: { sessions: 0 },
    repo: { root: cwd },
    readiness: { score, checks: [{ label: "Context", pass: true, note: `${cwd}/AGENTS.md` }] },
    findings: [
      {
        ruleId: "repo/test",
        lens: "repo",
        severity: "high",
        title: "Add focused tests",
        recommendation: "Add a test",
        detail: `${cwd}/private.ts`,
        evidence: [{ snippet: "RAW_TRANSCRIPT_SENTINEL" }],
        cost: { wastedMs: 60_000, occurrences: 2 },
      },
    ],
    warnings: ["RAW_WARNING_SENTINEL /private/hidden"],
  } as unknown as AnalysisReport;
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), "profiler-persistence-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, "host-private");
  const repo = join(base, "local-worktree");
  await mkdir(home);
  await mkdir(repo);
  const cwd = await realpath(repo);
  const context: RepoInsightsContext = {
    host: { home, pluginId: "profiler", installationId: "test-installation" },
  };
  return { base, home, cwd, context };
}

async function settled(
  jobs: ReturnType<typeof createRepoInsightsJobs>,
  cwd: string,
  context?: RepoInsightsContext,
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await jobs.status({ cwd }, context);
    if (result.state !== "pending") return result;
    await delay(5);
  }
  throw new Error("Synthetic scan did not settle");
}

test("a fresh service hydrates sanitized successful results from private bounded files without rescanning", async (t) => {
  const { cwd, context } = await fixture(t);
  const first = createRepoInsightsJobs({ analyze: async () => report(cwd) });
  assert.equal((await first.start({ cwd }, context)).state, "pending");
  const ready = await settled(first, cwd, context);
  assert.equal(ready.state, "ready");
  assert.equal(ready.error, null);
  first.dispose();
  let scans = 0;
  const restarted = createRepoInsightsJobs({
    analyze: async () => {
      scans++;
      return report(cwd);
    },
  });
  t.after(async () => restarted.dispose());
  assert.deepEqual(await restarted.status({ cwd }, context), ready);
  assert.deepEqual(await restarted.start({ cwd }, context), ready);
  assert.equal(scans, 0);

  const store = await repoInsightsStore(context, cwd);
  assert.ok(store);
  const names = await readdir(store.identity);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[a-f0-9]{64}\.json$/);
  const file = join(store.identity, names[0]);
  const content = await readFile(file, "utf8");
  for (const sentinel of [
    cwd,
    "local-worktree",
    "RAW_TRANSCRIPT_SENTINEL",
    "RAW_WARNING_SENTINEL",
    "/private/hidden",
    "private.ts",
    "AGENTS.md",
  ])
    assert.equal(content.includes(sentinel), false, sentinel);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(store.identity)).mode & 0o777, 0o700);
  assert.ok(Buffer.byteLength(content) <= MAX_SAVED_REPORT_BYTES);
  assert.deepEqual(await readdir(cwd), []);
});

test("explicit refresh replaces the saved success only after the new scan succeeds", async (t) => {
  const { cwd, context } = await fixture(t);
  const first = createRepoInsightsJobs({ analyze: async () => report(cwd, 50) });
  await first.start({ cwd }, context);
  await settled(first, cwd, context);
  first.dispose();
  let release!: (value: AnalysisReport) => void;
  const refresh = createRepoInsightsJobs({
    analyze: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  t.after(async () => refresh.dispose());
  const pending = await refresh.start({ cwd, refresh: true }, context);
  assert.equal(pending.state, "pending");
  assert.equal(pending.readiness?.score, 50);
  assert.equal(pending.generatedAt, 1_700_000_000_050);
  while (!release) await delay(1);
  const reader = createRepoInsightsJobs();
  t.after(async () => reader.dispose());
  assert.equal((await reader.status({ cwd }, context)).readiness?.score, 50);
  release(report(cwd, 90));
  assert.equal((await settled(refresh, cwd, context)).readiness?.score, 90);
  const after = createRepoInsightsJobs();
  t.after(async () => after.dispose());
  assert.equal((await after.status({ cwd }, context)).readiness?.score, 90);
});

test("failed and interrupted reruns preserve the previous durable success", async (t) => {
  const { cwd, context } = await fixture(t);
  const first = createRepoInsightsJobs({ analyze: async () => report(cwd, 55) });
  await first.start({ cwd }, context);
  const original = await settled(first, cwd, context);
  first.dispose();
  const failed = createRepoInsightsJobs({
    analyze: async () => {
      throw new Error("SECRET_EXCEPTION_SENTINEL");
    },
  });
  await failed.start({ cwd, refresh: true }, context);
  const fallback = await settled(failed, cwd, context);
  assert.equal(fallback.state, "ready");
  assert.equal(fallback.generatedAt, original.generatedAt);
  assert.match(fallback.error ?? "", /latest run failed/i);
  assert.equal(JSON.stringify(fallback).includes("SECRET_EXCEPTION_SENTINEL"), false);
  failed.dispose();
  let release!: (value: AnalysisReport) => void;
  const aborted = createRepoInsightsJobs({
    analyze: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  await aborted.start({ cwd, refresh: true }, context);
  while (!release) await delay(1);
  aborted.dispose();
  release(report(cwd, 99));
  await delay(10);
  const restarted = createRepoInsightsJobs();
  t.after(async () => restarted.dispose());
  assert.deepEqual(await restarted.status({ cwd }, context), original);
});

test("missing host context and unavailable storage retain ready results with a safe unsaved warning", async (t) => {
  const { cwd, home, context } = await fixture(t);
  await writeFile(join(home, "plugin-runtime"), "storage blocked");
  for (const owner of [undefined, context]) {
    const jobs = createRepoInsightsJobs({ analyze: async () => report(cwd) });
    assert.equal((await jobs.start({ cwd }, owner)).state, "pending");
    const ready = await settled(jobs, cwd, owner);
    assert.equal(ready.state, "ready");
    assert.equal(ready.readiness?.score, 72);
    assert.match(ready.error ?? "", /could not be saved/);
    assert.equal(ready.error?.includes(home), false);
    jobs.dispose();
  }
});

test("corrupt, incompatible, oversized, and symlinked records are ignored and can be rerun", async (t) => {
  const { cwd, base, context } = await fixture(t);
  const store = await repoInsightsStore(context, cwd);
  assert.ok(store);
  const summary = summarizeRepoInsights(report(cwd));
  await store.save(cwd, summary, () => true);
  const [name] = await readdir(store.identity);
  const file = join(store.identity, name);
  for (const bytes of [
    "{broken",
    JSON.stringify({ version: 2, response: summary }),
    "x".repeat(MAX_SAVED_REPORT_BYTES + 1),
  ]) {
    await writeFile(file, bytes);
    assert.equal(await store.load(cwd), null);
  }
  await rm(file);
  const target = join(base, "external.json");
  await writeFile(target, JSON.stringify({ version: 1, response: summary }));
  await symlink(target, file);
  assert.equal(await store.load(cwd), null);
  const jobs = createRepoInsightsJobs({ analyze: async () => report(cwd) });
  t.after(async () => jobs.dispose());
  assert.equal((await jobs.start({ cwd }, context)).state, "pending");
  assert.equal((await settled(jobs, cwd, context)).error, null);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await readFile(target, "utf8"), JSON.stringify({ version: 1, response: summary }));
});

test("canonical aliases share one scan while separate worktrees and installations stay isolated", async (t) => {
  const { cwd, base, context } = await fixture(t);
  const alias = join(base, "alias");
  const other = join(base, "sibling-worktree");
  await symlink(cwd, alias);
  await mkdir(other);
  let scans = 0;
  const jobs = createRepoInsightsJobs({
    analyze: async (directory) => {
      scans++;
      return report(directory, directory === cwd ? 60 : 80);
    },
  });
  await Promise.all([jobs.start({ cwd }, context), jobs.start({ cwd: alias }, context)]);
  assert.equal((await settled(jobs, alias, context)).readiness?.score, 60);
  assert.equal(scans, 1);
  await jobs.start({ cwd: other }, context);
  assert.equal((await settled(jobs, other, context)).readiness?.score, 80);
  assert.equal(scans, 2);
  jobs.dispose();
  const restarted = createRepoInsightsJobs();
  t.after(async () => restarted.dispose());
  assert.equal((await restarted.status({ cwd: alias }, context)).readiness?.score, 60);
  assert.equal((await restarted.status({ cwd: other }, context)).readiness?.score, 80);
  const different = { host: { ...context.host!, installationId: "different-installation" } };
  assert.equal((await restarted.status({ cwd }, different)).state, "error");
});

test("saved reports are retention bounded and oversized writes preserve the previous success", async (t) => {
  const { cwd, base, context } = await fixture(t);
  const store = await repoInsightsStore(context, cwd);
  assert.ok(store);
  for (let index = 0; index < MAX_SAVED_REPORTS + 3; index++)
    await store.save(
      join(base, `worktree-${index}`),
      summarizeRepoInsights(report(cwd, index)),
      () => true,
    );
  assert.equal((await readdir(store.identity)).length, MAX_SAVED_REPORTS);
  assert.equal(await store.load(join(base, "worktree-0")), null);
  const newest = join(base, `worktree-${MAX_SAVED_REPORTS + 2}`);
  const original = await store.load(newest);
  assert.ok(original);
  const huge = structuredClone(original);
  huge.findings[0].ruleId = "x".repeat(MAX_SAVED_REPORT_BYTES);
  await assert.rejects(
    store.save(newest, huge, () => true),
    /storage limit/,
  );
  assert.deepEqual(await store.load(newest), original);
  await store.save(newest, summarizeRepoInsights(report(cwd, 100)), () => false);
  assert.deepEqual(await store.load(newest), original);
  assert.equal((await readdir(store.identity)).length, MAX_SAVED_REPORTS);
});

test("host storage located within the inspected folder is rejected without repository writes", async (t) => {
  const { cwd, context } = await fixture(t);
  const inRepo = { host: { ...context.host!, home: cwd } };
  assert.equal(await repoInsightsStore(inRepo, cwd), null);
  const jobs = createRepoInsightsJobs({ analyze: async () => report(cwd) });
  t.after(async () => jobs.dispose());
  await jobs.start({ cwd }, inRepo);
  assert.match((await settled(jobs, cwd, inRepo)).error ?? "", /could not be saved/);
  assert.deepEqual(await readdir(cwd), []);
});

test("fresh interrupted temporary files are bounded and old remnants are cleaned on save", async (t) => {
  const { cwd, context } = await fixture(t);
  const store = await repoInsightsStore(context, cwd);
  assert.ok(store);
  const summary = summarizeRepoInsights(report(cwd));
  await store.save(cwd, summary, () => true);
  const temporary = [];
  for (let index = 0; index < MAX_SAVED_REPORTS; index++) {
    const file = join(
      store.identity,
      `.00000000-0000-0000-0000-${String(index).padStart(12, "0")}.tmp`,
    );
    await writeFile(file, "synthetic interrupted summary", { mode: 0o600 });
    temporary.push(file);
  }
  await assert.rejects(
    store.save(cwd, summary, () => true),
    /Temporary storage is full/,
  );
  assert.deepEqual(await store.load(cwd), summary);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const file of temporary) await utimes(file, old, old);
  await store.save(cwd, summary, () => true);
  assert.equal((await readdir(store.identity)).length, 1);
});

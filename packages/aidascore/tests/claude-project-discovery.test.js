import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// HOME is supplied only to a separate bounded process, before adapter import.
// No provider, real transcript root, network or parent environment is used.
const adapterUrl = new URL("../dist/adapters/transcripts/claude.js", import.meta.url).href;
const libraryUrl = new URL("../dist/index.js", import.meta.url).href;
const parentHome = process.env.HOME;
const child = `
  import { ClaudeTranscriptAdapter } from ${JSON.stringify(adapterUrl)};
  import { analyze, createDependencies } from ${JSON.stringify(libraryUrl)};
  import { basename } from 'node:path';
  const input = JSON.parse(process.argv[1]);
  const adapter = new ClaudeTranscriptAdapter();
  const refs = await adapter.locate({ scope: input.scope, since: input.since });
  const report = await analyze({
    scope: input.scope, since: input.since, maxSessions: 80,
    mode: 'light', agents: ['claude'], lenses: [],
  }, { ...createDependencies({ quiet: true }), transcripts: [adapter], intelligence: [] });
  console.log(JSON.stringify({
    refs: refs.map((ref) => basename(ref.path)),
    sessions: report.metrics.sessions,
    agents: report.metrics.agents,
    warnings: report.warnings,
  }));
`;

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aida-discovery-183-")));
  const home = join(root, "home");
  await mkdir(join(home, ".claude", "projects"), { recursive: true });
  t.after(async () => {
    assert.equal(process.env.HOME, parentHome);
    await rm(root, { recursive: true, force: true });
  });
  return { root, home };
}

function currentEncoding(cwd) {
  const prefix = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (prefix.length <= 200) return prefix;
  let hash = 0;
  for (let i = 0; i < cwd.length; i++) hash = ((hash << 5) - hash + cwd.charCodeAt(i)) | 0;
  return `${prefix.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

async function transcript(home, directory, id, cwd, mtime = Date.now()) {
  const folder = join(home, ".claude", "projects", directory);
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${id}.jsonl`);
  await writeFile(
    file,
    JSON.stringify({
      type: "user",
      sessionId: id,
      cwd,
      timestamp: new Date(mtime).toISOString(),
      message: { role: "user", content: "Synthetic discovery fixture." },
    }) + "\n",
    { flag: "wx" },
  );
  await utimes(file, mtime / 1000, mtime / 1000);
}

function inspect(home, scope, since = null) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", child, JSON.stringify({ scope, since })],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, HOME: home },
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("current Claude project encoding locates and analyzes dotted, underscored and spaced worktrees", async (t) => {
  const { root, home } = await fixture(t);
  for (const [index, name] of [".openkals", "repo_name", "repo name", "répo"].entries()) {
    const cwd = join(root, "work", `case-${index}`, name, "pr-44");
    await mkdir(cwd, { recursive: true });
    await transcript(home, currentEncoding(cwd), `current-${index}`, cwd);
    const observed = inspect(home, { kind: "project", path: cwd });
    assert.deepEqual(observed.refs, [`current-${index}.jsonl`]);
    assert.equal(observed.sessions, 1);
    assert.equal(observed.agents.claude, 1);
    assert.deepEqual(observed.warnings, []);
  }
});

test("legacy separator-only encoding and nested current prefixes remain discoverable", async (t) => {
  const { root, home } = await fixture(t);
  const cwd = join(root, "work", ".openkals", "repo_name part");
  await mkdir(cwd, { recursive: true });
  await transcript(home, cwd.split(sep).join("-"), "legacy", cwd, Date.now() - 1000);
  await transcript(home, currentEncoding(join(cwd, "sub_dir")), "descendant", join(cwd, "sub_dir"));
  const observed = inspect(home, { kind: "project", path: cwd });
  assert.deepEqual(observed.refs, ["descendant.jsonl", "legacy.jsonl"]);
  assert.equal(observed.sessions, 2);
});

test("current 200-character hashed folders retain prefix discovery and exact post-parse scope", async (t) => {
  const { root, home } = await fixture(t);
  const cwd = join(
    root,
    "work",
    ...Array.from({ length: 5 }, (_, index) => `long_${index}_${"x".repeat(45)}`),
  );
  await mkdir(cwd, { recursive: true });
  assert.ok(cwd.length > 200);
  await transcript(home, currentEncoding(cwd), "long-exact", cwd);
  await transcript(home, currentEncoding(`${cwd}-sibling`), "long-sibling", `${cwd}-sibling`);
  const observed = inspect(home, { kind: "project", path: cwd });
  assert.deepEqual(observed.refs.sort(), ["long-exact.jsonl", "long-sibling.jsonl"]);
  assert.equal(observed.sessions, 1, "A hashed prefix is not authority for a sibling cwd");
});

test("lossy encoding collisions and sibling prefixes are rejected by actual analyze cwd fence", async (t) => {
  const { root, home } = await fixture(t);
  const cwd = join(root, "work", "repo_name");
  await mkdir(cwd, { recursive: true });
  for (const [id, sourceCwd] of [
    ["exact", cwd],
    ["nested", join(cwd, "src")],
    ["collision", cwd.replace("repo_name", "repo-name")],
    ["sibling", `${cwd}-other`],
  ])
    await transcript(home, currentEncoding(sourceCwd), id, sourceCwd);
  const observed = inspect(home, { kind: "project", path: cwd });
  assert.equal(observed.refs.length, 4, "Prefilter deliberately retains possible lossy collisions");
  assert.equal(observed.sessions, 2, "Only exact cwd and path-boundary descendants may contribute");
  assert.equal(observed.agents.claude, 2);
});

test("mtime filtering, newest-first order, empty files and all-scope behavior remain unchanged", async (t) => {
  const { root, home } = await fixture(t);
  const cwd = join(root, "work", "plain");
  await mkdir(cwd, { recursive: true });
  const now = Date.now();
  await transcript(home, currentEncoding(cwd), "older", cwd, now - 20000);
  await transcript(home, currentEncoding(cwd), "newer", cwd, now - 1000);
  await transcript(home, currentEncoding(`${cwd}-other`), "unrelated", `${cwd}-other`, now);
  await writeFile(join(home, ".claude", "projects", currentEncoding(cwd), "empty.jsonl"), "", {
    flag: "wx",
  });
  const project = inspect(home, { kind: "project", path: cwd }, now - 10000);
  assert.deepEqual(project.refs, ["unrelated.jsonl", "newer.jsonl"]);
  assert.equal(project.sessions, 1);
  const all = inspect(home, { kind: "all", path: null });
  assert.deepEqual(all.refs, ["unrelated.jsonl", "newer.jsonl", "older.jsonl"]);
  assert.equal(all.sessions, 3);
});

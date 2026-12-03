import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildArtifacts } from "../dist/application/artifacts.js";
import { FsArtifactWriter } from "../dist/adapters/fs/artifact-writer.js";

/**
 * Artifacts write to the user's own repository, so the bar is higher than for
 * a read-only rule: applying twice must change nothing, and content the tool
 * does not own must never be touched.
 */

function finding(ruleId, overrides = {}) {
  return {
    ruleId,
    lens: "practices",
    severity: "high",
    title: ruleId,
    detail: "",
    recommendation: "",
    impact: "",
    learn: [],
    cost: { occurrences: 5, sessions: 3, wastedMs: 1000, wastedTokens: null },
    firstSeen: null,
    lastSeen: null,
    trend: "unknown",
    staleness: "active",
    disclaimer: null,
    evidence: [],
    ...overrides,
  };
}

function repo(overrides = {}) {
  return {
    root: "/tmp/demo",
    name: "demo",
    isGitRepo: true,
    fileCount: 20,
    totalBytes: 1000,
    totalLines: 500,
    maxDepth: 3,
    largestFiles: [],
    byExtension: {},
    hotDirectories: [{ dir: "src", files: 12 }],
    hasTests: true,
    testFileCount: 4,
    testCommands: ["test"],
    buildCommands: ["build"],
    lintCommands: [],
    hasReadme: true,
    hasLockfile: true,
    hasIgnoreFile: true,
    agentContextFiles: [],
    packageManifests: ["package.json"],
    vendoredPaths: [],
    riskyTrackedFiles: [],
    ...overrides,
  };
}

async function scratch() {
  return mkdtemp(join(tmpdir(), "aidascore-fix-"));
}

test("no repo scope means no artifacts", () => {
  assert.deepEqual(buildArtifacts([finding("practices/write-before-read")], null), []);
});

test("context artifact only includes lines for rules that fired", () => {
  const [artifact] = buildArtifacts([finding("practices/write-before-read")], repo());
  assert.equal(artifact.path, "CLAUDE.md");
  assert.equal(artifact.action, "create");
  assert.match(artifact.preview, /Read a file before editing it/);
  assert.doesNotMatch(artifact.preview, /built-in search/, "unrelated rule must not appear");
});

test("a historical finding does not justify a config change", () => {
  const stale = finding("practices/write-before-read", { staleness: "historical" });
  assert.deepEqual(buildArtifacts([stale], repo()), []);
});

test("permissions artifact proposes deny rules for what actually happened", () => {
  const artifacts = buildArtifacts(
    [finding("security/destructive-commands", { lens: "security" })],
    repo(),
  );
  const perms = artifacts.find((a) => a.kind === "permissions");
  assert.ok(perms, "expected a permissions artifact");
  const parsed = JSON.parse(perms.preview);
  assert.ok(parsed.permissions.deny.some((d) => d.includes("--force")));
  assert.ok(
    !parsed.permissions.deny.some((d) => d.includes("curl")),
    "unrelated deny must not appear",
  );
});

test("applying twice is a no-op", async () => {
  const dir = await scratch();
  try {
    const [artifact] = buildArtifacts([finding("practices/write-before-read")], repo());
    const writer = new FsArtifactWriter();

    const first = await writer.apply(dir, artifact);
    assert.equal(first.status, "created");

    const second = await writer.apply(dir, artifact);
    assert.equal(second.status, "unchanged", "re-applying must not rewrite");

    const content = await readFile(join(dir, "CLAUDE.md"), "utf8");
    assert.equal(
      content.split("aidascore:begin").length - 1,
      1,
      "must not accumulate duplicate blocks",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a block written by a pre-rename release is replaced, not duplicated", async () => {
  const dir = await scratch();
  try {
    await writeFile(
      join(dir, "CLAUDE.md"),
      "# My project\n\n<!-- proaicoder:begin -->\nstale guidance\n<!-- proaicoder:end -->\n",
      "utf8",
    );

    const [artifact] = buildArtifacts([finding("practices/write-before-read")], repo());
    const result = await new FsArtifactWriter().apply(dir, artifact);
    assert.equal(result.status, "updated");

    const content = await readFile(join(dir, "CLAUDE.md"), "utf8");
    assert.ok(!content.includes("stale guidance"), "the old block must be replaced");
    assert.ok(!content.includes("proaicoder:begin"), "the old marker must not survive");
    assert.equal(
      content.split("aidascore:begin").length - 1,
      1,
      "a repo fixed under the old name must not end up with two blocks",
    );
    assert.ok(content.startsWith("# My project"), "hand-written content must survive");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("content outside the managed block survives", async () => {
  const dir = await scratch();
  try {
    await writeFile(
      join(dir, "CLAUDE.md"),
      "# My project\n\nHand-written guidance I care about.\n",
      "utf8",
    );
    const [artifact] = buildArtifacts([finding("practices/write-before-read")], repo());
    await new FsArtifactWriter().apply(dir, artifact);

    const content = await readFile(join(dir, "CLAUDE.md"), "utf8");
    assert.match(content, /Hand-written guidance I care about/, "user content must survive");
    assert.match(content, /Read a file before editing it/, "block must be added");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("settings.json merge preserves unrelated keys and existing deny rules", async () => {
  const dir = await scratch();
  try {
    await mkdir(join(dir, ".claude"), { recursive: true });
    await writeFile(
      join(dir, ".claude", "settings.json"),
      JSON.stringify(
        {
          env: { MY_VAR: "1" },
          permissions: { allow: ["Bash(npm:*)"], deny: ["Bash(sudo:*)"] },
        },
        null,
        2,
      ),
      "utf8",
    );

    const artifacts = buildArtifacts(
      [finding("security/destructive-commands", { lens: "security" })],
      repo(),
    );
    const perms = artifacts.find((a) => a.kind === "permissions");
    await new FsArtifactWriter().apply(dir, perms);

    const parsed = JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8"));
    assert.deepEqual(parsed.env, { MY_VAR: "1" }, "unrelated keys must survive");
    assert.deepEqual(parsed.permissions.allow, ["Bash(npm:*)"], "allow list must survive");
    assert.ok(parsed.permissions.deny.includes("Bash(sudo:*)"), "existing deny must survive");
    assert.ok(
      parsed.permissions.deny.some((d) => d.includes("--force")),
      "new deny must be added",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unparseable settings file is reported, never clobbered", async () => {
  const dir = await scratch();
  try {
    await mkdir(join(dir, ".claude"), { recursive: true });
    const broken = "{ this is not json";
    await writeFile(join(dir, ".claude", "settings.json"), broken, "utf8");

    const perms = buildArtifacts(
      [finding("security/destructive-commands", { lens: "security" })],
      repo(),
    ).find((a) => a.kind === "permissions");

    const result = await new FsArtifactWriter().apply(dir, perms);
    assert.equal(result.status, "unchanged");
    assert.match(result.note, /not valid JSON/);
    assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), broken);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("gitignore additions are deduplicated", async () => {
  const dir = await scratch();
  try {
    await writeFile(join(dir, ".gitignore"), "dist/\n", "utf8");
    const artifact = buildArtifacts(
      [finding("repo/generated-content-tracked", { lens: "repo" })],
      repo({ vendoredPaths: ["dist", "coverage"] }),
    ).find((a) => a.kind === "ignore");

    await new FsArtifactWriter().apply(dir, artifact);
    const content = await readFile(join(dir, ".gitignore"), "utf8");
    assert.equal(content.split("dist/").length - 1, 1, "must not duplicate an existing entry");
    assert.match(content, /coverage\//, "must add the missing entry");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unverifiable repo gets a TODO rather than a fabricated command", () => {
  const [artifact] = buildArtifacts(
    [finding("repo/not-independently-verifiable", { lens: "repo" })],
    repo({ testCommands: [], buildCommands: [], hasTests: false }),
  );
  assert.match(artifact.preview, /TODO/, "must not invent a command that does not exist");
  assert.doesNotMatch(artifact.preview, /npm run undefined/);
});

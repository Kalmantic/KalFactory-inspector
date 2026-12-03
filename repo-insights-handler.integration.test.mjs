import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const pluginRoot = path.dirname(fileURLToPath(import.meta.url));
const hostRoot = process.env.OPENKALS_ROOT ?? path.resolve(pluginRoot, "../Software-Factory-Core");
if (!path.isAbsolute(hostRoot)) throw new Error("OPENKALS_ROOT must be an absolute path");

if (process.argv[2] !== "worker")
  test("host-compiled staged Profiler handlers persist and restore an isolated real repository scan", async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "profiler-handler-boundary-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const isolatedOsHome = path.join(root, "isolated-os-home");
    await mkdir(isolatedOsHome);
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "worker", root], {
      cwd: pluginRoot,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: isolatedOsHome,
        TMPDIR: root,
        XDG_CONFIG_HOME: path.join(isolatedOsHome, ".config"),
        CODEX_HOME: path.join(isolatedOsHome, ".codex"),
        NO_COLOR: "1",
        OPENKALS_ROOT: hostRoot,
      },
    });
    assert.equal(child.status, 0, `isolated worker failed: ${child.stderr}\n${child.stdout}`);
    assert.match(child.stdout, /REGISTERED_HANDLER_PERSISTENCE_OK/);
  });

if (process.argv[2] === "worker") {
  const root = process.argv[3];
  assert.ok(root && path.isAbsolute(root));
  assert.equal(homedir(), path.join(root, "isolated-os-home"));
  assert.equal(process.env.XDG_CONFIG_HOME, path.join(homedir(), ".config"));
  assert.equal(process.env.CODEX_HOME, path.join(homedir(), ".codex"));
  const repo = path.join(root, "synthetic-project");
  const hostHome = path.join(root, "isolated-host-home");
  const staged = path.join(root, "staged-profiler");
  await Promise.all([mkdir(repo), mkdir(hostHome), mkdir(staged)]);
  await writeFile(
    path.join(repo, "README.md"),
    "# Synthetic repository\nA small isolated test fixture.\n",
  );
  const git = spawnSync("git", ["init", "--quiet", repo], { encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  const before = (await readdir(repo)).sort();
  const { profilerRuntimeFiles } = await import(
    pathToFileURL(path.join(hostRoot, "packages/desktop/scripts/stage-bundled-profiler-plugin.mjs"))
      .href
  );
  assert.ok(profilerRuntimeFiles.includes("repo-insights-store.server.ts"));
  for (const name of profilerRuntimeFiles)
    await cp(path.join(pluginRoot, name), path.join(staged, name));
  await cp(path.join(pluginRoot, "package.json"), path.join(staged, "package.json"));
  await symlink(path.join(pluginRoot, "node_modules"), path.join(staged, "node_modules"), "dir");
  const { compilePlugin } = await import(
    pathToFileURL(path.join(hostRoot, "packages/server/dist/server/server/plugins/compiler.js"))
      .href
  );
  const bundles = await compilePlugin(path.join(staged, "index.tsx"));
  const factory = vm.runInNewContext(bundles.serverBundle, {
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
  const hostRequire = createRequire(path.join(hostRoot, "package.json"));
  const pluginRequire = createRequire(path.join(staged, "package.json"));
  const { default: contribute } = factory((specifier) =>
    specifier === "@openkals/plugin/server" ? hostRequire(specifier) : pluginRequire(specifier),
  );
  const hostContext = Object.freeze({
    host: Object.freeze({
      serverId: "isolated-host",
      home: hostHome,
      pluginId: "profiler",
      installationId: "profiler",
      packagedRuntime: null,
    }),
  });
  function register() {
    const handlers = new Map();
    const dispose = contribute({
      handle(contract, handler) {
        handlers.set(contract.name, { contract, handler });
      },
    });
    async function invoke(name, input) {
      const registered = handlers.get(name);
      assert.ok(registered, name);
      const parsed = registered.contract.input.parse(input);
      const result = await registered.handler(parsed, hostContext);
      return registered.contract.output.parse(result);
    }
    return { invoke, dispose };
  }
  const first = register();
  const start = "profiler.repo_insights.start.request";
  const status = "profiler.repo_insights.status.request";
  assert.equal((await first.invoke(start, { cwd: repo })).state, "pending");
  let ready;
  for (let i = 0; i < 300; i++) {
    ready = await first.invoke(status, { cwd: repo });
    if (ready.state !== "pending") break;
    await delay(50);
  }
  assert.equal(ready.state, "ready", JSON.stringify(ready));
  assert.equal(ready.error, null);
  const scope = path.join(hostHome, "plugin-runtime");
  const installation = (await readdir(scope))[0];
  const store = path.join(scope, installation, "repo-insights", "v1");
  const files = await readdir(store);
  assert.equal(files.length, 1);
  const saved = await readFile(path.join(store, files[0]), "utf8");
  assert.equal(saved.includes(repo), false);
  first.dispose();
  const second = register();
  try {
    assert.deepEqual(await second.invoke(status, { cwd: repo }), ready);
    assert.deepEqual(await second.invoke(start, { cwd: repo }), ready);
    assert.deepEqual((await readdir(repo)).sort(), before);
    assert.deepEqual(await readdir(path.join(root, "isolated-os-home")), []);
  } finally {
    second.dispose();
  }
  console.log("REGISTERED_HANDLER_PERSISTENCE_OK");
}

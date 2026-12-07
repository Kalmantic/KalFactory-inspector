import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const pluginDirectory = path.dirname(fileURLToPath(import.meta.url));
const hostDirectory = process.env.PROFILER_TEST_HOST_SOURCE
  ? path.resolve(process.env.PROFILER_TEST_HOST_SOURCE)
  : path.resolve(pluginDirectory, "..", "KalFactory-core");
const compilerPath = path.join(
  hostDirectory,
  "packages/server/dist/server/server/plugins/compiler.js",
);
const requireHost = createRequire(path.join(hostDirectory, "package.json"));
const requirePlugin = createRequire(import.meta.url);
let bundles;

before(async () => {
  // Use the real host compiler and SDK. Build the host server before this test;
  // PROFILER_TEST_HOST_SOURCE selects a paired checkout without release paths.
  const { compilePlugin } = await import(pathToFileURL(compilerPath).href);
  bundles = await compilePlugin(path.join(pluginDirectory, "index.tsx"));
});

function evaluate(bundle) {
  const factory = vm.runInNewContext(bundle, {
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
  return factory((specifier) =>
    specifier === "@openkals/plugin/server" ? requireHost(specifier) : requirePlugin(specifier),
  ).default;
}

test("actual compiled client contribution does not initialize server jobs and returns safe cleanup", () => {
  const contribute = evaluate(bundles.clientBundle);
  const cleanup = contribute({});
  assert.equal(typeof cleanup, "function");
  assert.equal(cleanup(), undefined);
});

function serverContext() {
  const handlers = new Map();
  const plugin = {
    handle(contract, handler) {
      assert.equal(handlers.has(contract.name), false);
      handlers.set(contract.name, { contract, handler });
    },
  };
  return { plugin, handlers };
}

test("actual compiled server registers all three RPCs and cleanup stays isolated per contribution", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "profiler-contribution-"));
  t.after(() => rm(directory, { recursive: true }));
  const contribute = evaluate(bundles.serverBundle);
  const first = serverContext();
  const second = serverContext();
  const cleanFirst = contribute(first.plugin);
  const cleanSecond = contribute(second.plugin);
  t.after(() => {
    cleanFirst();
    cleanSecond();
  });
  const names = [
    "profiler.repo_insights.start.request",
    "profiler.repo_insights.status.request",
    "profiler.report",
  ].sort();
  assert.deepEqual([...first.handlers.keys()].sort(), names);
  assert.deepEqual([...second.handlers.keys()].sort(), names);
  const status = (context) => context.handlers.get("profiler.repo_insights.status.request");
  const readStatus = async (context) => {
    const { contract, handler } = status(context);
    return contract.output.parse(await handler(contract.input.parse({ cwd: directory })));
  };
  assert.equal((await readStatus(first)).error, "AIDA has not started for this repository.");
  assert.equal((await readStatus(second)).error, "AIDA has not started for this repository.");
  cleanFirst();
  assert.equal((await readStatus(first)).error, "AIDA is unavailable.");
  assert.equal((await readStatus(second)).error, "AIDA has not started for this repository.");
  const { contract, handler } = first.handlers.get("profiler.repo_insights.start.request");
  assert.equal(
    (await handler(contract.input.parse({ cwd: directory }))).error,
    "AIDA is unavailable.",
  );
  cleanSecond();
  assert.equal((await readStatus(second)).error, "AIDA is unavailable.");
});

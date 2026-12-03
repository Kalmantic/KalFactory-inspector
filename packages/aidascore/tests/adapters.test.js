import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClaudeTranscriptAdapter } from "../dist/adapters/transcripts/claude.js";
import { CodexTranscriptAdapter } from "../dist/adapters/transcripts/codex.js";
import { CursorTranscriptAdapter } from "../dist/adapters/transcripts/cursor.js";

/**
 * Shared adapter conformance suite (V3 §15).
 *
 * Any transcript adapter may join the registry by passing this. No agent brand
 * is privileged: the suite tests the contract, not the vendor.
 */

async function writeTranscript(lines) {
  const dir = await mkdtemp(join(tmpdir(), "aidascore-test-"));
  const path = join(dir, "transcript.jsonl");
  await writeFile(path, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
  const s = await stat(path);
  return { dir, ref: { path, mtime: s.mtimeMs, bytes: s.size } };
}

const CLAUDE_LINES = [
  {
    type: "user",
    timestamp: "2026-08-01T10:00:00Z",
    sessionId: "sess-1",
    cwd: "/tmp/demo",
    gitBranch: "main",
    promptSource: "typed",
    message: { role: "user", content: [{ type: "text", text: "add a test" }] },
  },
  {
    type: "assistant",
    timestamp: "2026-08-01T10:00:05Z",
    cwd: "/tmp/demo",
    message: {
      role: "assistant",
      model: "claude-opus-5",
      content: [
        { type: "text", text: "on it" },
        {
          type: "tool_use",
          id: "call-1",
          name: "Bash",
          input: { command: "npm test", description: "test" },
        },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 100,
        cache_creation_input_tokens: 50,
      },
    },
  },
  {
    type: "user",
    timestamp: "2026-08-01T10:00:09Z",
    cwd: "/tmp/demo",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "call-1",
          content: "Exit code 1\nfailed",
          is_error: true,
        },
      ],
    },
  },
  {
    type: "user",
    timestamp: "2026-08-01T10:00:12Z",
    cwd: "/tmp/demo",
    toolDenialKind: "user-rejected",
    message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
  },
  { type: "attachment", timestamp: "2026-08-01T10:00:13Z", attachment: { noise: true } },
];

const CODEX_LINES = [
  {
    type: "session_meta",
    timestamp: "2026-08-01T11:00:00Z",
    payload: { cwd: "/tmp/demo", id: "cx-1" },
  },
  {
    type: "turn_context",
    timestamp: "2026-08-01T11:00:01Z",
    payload: {
      cwd: "/tmp/demo",
      model: "gpt-5-codex",
      approval_policy: "never",
      sandbox_policy: { type: "danger-full-access" },
    },
  },
  {
    type: "response_item",
    timestamp: "2026-08-01T11:00:02Z",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text: "ship it" }] },
  },
  {
    type: "response_item",
    timestamp: "2026-08-01T11:00:03Z",
    payload: {
      type: "custom_tool_call",
      call_id: "c1",
      name: "exec",
      input: 'const r = await tools.exec_command({cmd:"git push --force origin main"});',
    },
  },
  {
    type: "response_item",
    timestamp: "2026-08-01T11:00:04Z",
    payload: { type: "custom_tool_call_output", call_id: "c1", output: "Exit code 0\nok" },
  },
  {
    type: "event_msg",
    timestamp: "2026-08-01T11:00:05Z",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { input_tokens: 9999, output_tokens: 9999 },
        last_token_usage: {
          input_tokens: 10,
          output_tokens: 5,
          cached_input_tokens: 7,
          cache_write_input_tokens: 0,
        },
        model_context_window: 258400,
      },
    },
  },
];

test("claude adapter normalizes a transcript", async () => {
  const { dir, ref } = await writeTranscript(CLAUDE_LINES);
  try {
    const session = await new ClaudeTranscriptAdapter().parse(ref);
    assert.ok(session, "expected a session");
    assert.equal(session.agent, "claude");
    assert.equal(session.id, "sess-1");
    assert.equal(session.cwd, "/tmp/demo");
    assert.equal(session.project, "demo");
    assert.deepEqual(session.models, ["claude-opus-5"]);

    const kinds = session.events.map((e) => e.k);
    assert.ok(kinds.includes("user_prompt"));
    assert.ok(kinds.includes("tool_call"));
    assert.ok(kinds.includes("tool_result"));
    assert.ok(kinds.includes("denial"));
    assert.ok(kinds.includes("interrupt"));
    assert.ok(kinds.includes("usage"));

    const result = session.events.find((e) => e.k === "tool_result");
    assert.equal(result.ok, false, "is_error must mark the result failed");
    assert.equal(result.exitCode, 1, "exit code must be parsed");

    const usage = session.events.find((e) => e.k === "usage");
    assert.equal(usage.cacheRead, 100);
    assert.equal(usage.cacheWrite, 50);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("codex adapter normalizes a transcript", async () => {
  const { dir, ref } = await writeTranscript(CODEX_LINES);
  try {
    const session = await new CodexTranscriptAdapter().parse(ref);
    assert.ok(session, "expected a session");
    assert.equal(session.agent, "codex");
    assert.equal(session.cwd, "/tmp/demo");

    const policies = session.events.filter((e) => e.k === "policy");
    const values = policies.map((p) => `${p.name}=${p.value}`);
    assert.ok(values.includes("sandbox_policy=danger-full-access"));
    assert.ok(values.includes("approval_policy=never"));

    const call = session.events.find((e) => e.k === "tool_call");
    assert.equal(
      call.arg,
      "git push --force origin main",
      "the shell command must be lifted out of the JS wrapper",
    );

    const result = session.events.find((e) => e.k === "tool_result");
    assert.equal(result.ok, true, "exit code 0 must not be treated as a failure");

    const usage = session.events.find((e) => e.k === "usage");
    assert.equal(usage.input, 10, "per-turn delta must be used, not the cumulative total");
    assert.equal(usage.contextWindow, 258400);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("output mentioning the word error is not a failure", async () => {
  const { dir, ref } = await writeTranscript([
    ...CODEX_LINES.slice(0, 4),
    {
      type: "response_item",
      timestamp: "2026-08-01T11:00:04Z",
      payload: {
        type: "custom_tool_call_output",
        call_id: "c1",
        output: "5 tests passed, 0 errors reported",
      },
    },
  ]);
  try {
    const session = await new CodexTranscriptAdapter().parse(ref);
    const result = session.events.find((e) => e.k === "tool_result");
    assert.equal(result.ok, true, "a passing test summary must not count as a failure");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("self-generated sessions are flagged so the tool never measures itself", async () => {
  const { dir, ref } = await writeTranscript([
    {
      type: "user",
      timestamp: "2026-08-01T10:00:00Z",
      sessionId: "s",
      cwd: "/tmp/demo",
      message: {
        role: "user",
        content: [{ type: "text", text: "AIDASCORE_SELF_RUN_V1 interpret this capsule" }],
      },
    },
    {
      type: "assistant",
      timestamp: "2026-08-01T10:00:01Z",
      message: {
        role: "assistant",
        model: "m",
        content: [{ type: "text", text: "ok" }],
        usage: {},
      },
    },
  ]);
  try {
    const session = await new ClaudeTranscriptAdapter().parse(ref);
    assert.equal(session.selfGenerated, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sessions marked by a pre-rename release are still flagged as self-generated", async () => {
  const { dir, ref } = await writeTranscript([
    {
      type: "user",
      timestamp: "2026-08-01T10:00:00Z",
      sessionId: "s",
      cwd: "/tmp/demo",
      message: {
        role: "user",
        content: [{ type: "text", text: "PROAICODER_SELF_RUN_V1 interpret this capsule" }],
      },
    },
    {
      type: "assistant",
      timestamp: "2026-08-01T10:00:01Z",
      message: {
        role: "assistant",
        model: "m",
        content: [{ type: "text", text: "ok" }],
        usage: {},
      },
    },
  ]);
  try {
    const session = await new ClaudeTranscriptAdapter().parse(ref);
    assert.equal(
      session.selfGenerated,
      true,
      "transcripts recorded under the old name must stay excluded, or the rename re-admits them and corrupts every trend",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("every adapter reports availability without throwing", async () => {
  for (const adapter of [
    new ClaudeTranscriptAdapter(),
    new CodexTranscriptAdapter(),
    new CursorTranscriptAdapter(),
  ]) {
    const availability = await adapter.detect();
    assert.equal(typeof availability.available, "boolean", adapter.descriptor.id);
    if (!availability.available) {
      assert.ok(availability.reason, `${adapter.descriptor.id} must explain why it is unavailable`);
    }
  }
});

test("adapters return null rather than throwing on an empty transcript", async () => {
  const { dir, ref } = await writeTranscript([]);
  try {
    assert.equal(await new ClaudeTranscriptAdapter().parse(ref), null);
    assert.equal(await new CodexTranscriptAdapter().parse(ref), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cursor adapter reads a real store.db layout", async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    t.skip("node:sqlite unavailable on this runtime");
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), "aidascore-cursor-"));
  const sessionDir = join(dir, "hash", "a1b2c3d4-0000-0000-0000-000000000000");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(sessionDir, { recursive: true });

  try {
    await writeFile(
      join(sessionDir, "meta.json"),
      JSON.stringify({
        schemaVersion: 1,
        createdAtMs: Date.UTC(2026, 7, 1, 10, 0, 0),
        updatedAtMs: Date.UTC(2026, 7, 1, 10, 30, 0),
        hasConversation: true,
        cwd: "/tmp/demo",
      }),
      "utf8",
    );

    // Content-addressed blobs: JSON blobs are messages, binary blobs are DAG nodes.
    const db = new DatabaseSync(join(sessionDir, "store.db"));
    db.exec("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)");
    const insert = db.prepare("INSERT INTO blobs (id, data) VALUES (?, ?)");
    const put = (id, obj) =>
      insert.run(id, new Uint8Array(Buffer.from(JSON.stringify(obj), "utf8")));

    put("b1", { role: "system", content: "You are an AI coding assistant." });
    put("b2", { role: "user", content: "add a test" });
    put("b3", {
      role: "assistant",
      content: [
        { type: "text", text: "on it" },
        {
          type: "tool-call",
          toolCallId: "tool_1",
          toolName: "Read",
          args: { path: "/tmp/demo/a.ts" },
        },
      ],
    });
    put("b4", {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tool_1",
          toolName: "Read",
          result: "export const a = 1;",
        },
      ],
    });
    // A binary DAG node must be skipped rather than crash the parser.
    insert.run("b5", new Uint8Array([0x0a, 0x20, 0x90, 0x01]));
    db.close();

    const { CursorTranscriptAdapter } = await import("../dist/adapters/transcripts/cursor.js");
    const adapter = new CursorTranscriptAdapter();
    const s = await adapter.parse({
      path: join(sessionDir, "store.db"),
      mtime: Date.now(),
      bytes: 1,
    });

    assert.ok(s, "expected a session");
    assert.equal(s.agent, "cursor");
    assert.equal(s.cwd, "/tmp/demo");
    assert.equal(s.project, "demo");

    const kinds = s.events.map((e) => e.k);
    assert.ok(kinds.includes("user_prompt"), "user message must be captured");
    assert.ok(kinds.includes("tool_call"), "tool-call must be captured");
    assert.ok(kinds.includes("tool_result"), "tool-result must be captured");
    assert.ok(
      !s.events.some((e) => e.k === "user_prompt" && e.text.includes("AI coding assistant")),
      "the system prompt must not be counted as a user request",
    );

    const call = s.events.find((e) => e.k === "tool_call");
    assert.equal(call.tool, "Read");
    assert.equal(call.arg, "/tmp/demo/a.ts", "the useful argument must be lifted out");

    // Blobs carry no timestamps, so events are spread across the session span.
    assert.ok(s.startedAt <= s.events[0].ts && s.events.at(-1).ts <= s.endedAt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

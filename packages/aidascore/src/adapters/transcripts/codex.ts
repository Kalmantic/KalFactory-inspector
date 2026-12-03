import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import type { Session, SessionEvent } from "../../domain/index.js";
import type {
  Availability,
  LocateOptions,
  TranscriptAdapter,
  TranscriptRef,
} from "../../ports/index.js";
import {
  arr,
  contentText,
  exitCodeOf,
  num,
  obj,
  parseTs,
  readJsonl,
  str,
} from "../../shared/jsonl.js";
import { isSelfRun } from "../intelligence/marker.js";

const ROOT = join(homedir(), ".codex", "sessions");

/** Read only the opening record, to learn `cwd` without parsing a whole file. */
async function peekMeta(path: string): Promise<Record<string, unknown> | null> {
  for await (const line of readJsonl(path)) return line;
  return null;
}

function isUnder(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

/**
 * Codex reports cumulative *and* per-turn token counts. Only the per-turn
 * delta may be summed; summing the cumulative field multiplies usage by the
 * number of turns.
 */
function usageFromTokenCount(
  info: Record<string, unknown>,
  ts: number,
  model: string,
): SessionEvent | null {
  const last = obj(info["last_token_usage"]);
  if (Object.keys(last).length === 0) return null;
  const input = num(last["input_tokens"]);
  return {
    k: "usage",
    ts,
    model,
    input,
    output: num(last["output_tokens"]),
    cacheRead: num(last["cached_input_tokens"]),
    cacheWrite: num(last["cache_write_input_tokens"]),
    contextWindow: num(info["model_context_window"]) || null,
    // Codex's input_tokens already includes cached_input_tokens; adding the
    // cache fields here would double-count the same tokens.
    contextUsed: input,
  };
}

/** Codex tool output is a JSON array of content parts, or a plain string. */
function outputText(raw: unknown): string {
  const text = str(raw);
  if (!text) return contentText(raw).slice(0, 4000);
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      return contentText(JSON.parse(text)).slice(0, 4000);
    } catch {
      return text.slice(0, 4000);
    }
  }
  return text.slice(0, 4000);
}

/**
 * Anchored to line starts and to the head of the output.
 *
 * An earlier version matched /error/ anywhere in the body, which classified
 * any command that merely *printed* the word, a grep for "error", a test
 * summary, a log tail, as a failure. That inflated the tool error rate and
 * manufactured stuck loops out of successful commands.
 */
const FAILURE_RE =
  /^(?:\s*(?:error|fatal|traceback \(most recent call last\)|panic:|exception)\b|[^\n]*\b(?:command not found|no such file or directory|permission denied)\b)/im;

function looksFailed(text: string): boolean {
  const code = exitCodeOf(text);
  // An explicit exit code is authoritative; never second-guess it.
  if (code !== null) return code !== 0;
  return FAILURE_RE.test(text.slice(0, 400));
}

/**
 * Codex `exec` receives a JavaScript program that calls `exec_command`, so the
 * shell command is nested one level down. Without this the command shape comes
 * out as fragments of JS such as "const patch Begin".
 */
function shellFromExecSource(source: string): string | null {
  const quoted = /\bcmd\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(source);
  if (quoted?.[1]) return quoted[1].replace(/\\(.)/g, "$1");

  const array = /\bcmd\s*:\s*\[([^\]]*)\]/.exec(source);
  if (array?.[1]) {
    const parts = [...array[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
      (m[1] ?? "").replace(/\\(.)/g, "$1"),
    );
    if (parts.length > 0) return parts.join(" ");
  }
  return null;
}

export class CodexTranscriptAdapter implements TranscriptAdapter {
  readonly descriptor = { id: "codex", label: "Codex CLI" };

  async detect(): Promise<Availability> {
    try {
      const s = await stat(ROOT);
      if (!s.isDirectory()) {
        return { available: false, version: null, reason: `${ROOT} not a dir` };
      }
      return { available: true, version: null, reason: null };
    } catch {
      return { available: false, version: null, reason: "no ~/.codex/sessions" };
    }
  }

  async locate(opts: LocateOptions): Promise<TranscriptRef[]> {
    let entries: string[];
    try {
      entries = await readdir(ROOT, { recursive: true });
    } catch {
      return [];
    }

    const refs: TranscriptRef[] = [];
    for (const rel of entries) {
      if (!rel.endsWith(".jsonl")) continue;
      const path = join(ROOT, rel);
      try {
        const s = await stat(path);
        if (opts.since !== null && s.mtimeMs < opts.since) continue;
        if (s.size === 0) continue;
        refs.push({ path, mtime: s.mtimeMs, bytes: s.size });
      } catch {
        // Removed between readdir and stat.
      }
    }

    refs.sort((a, b) => b.mtime - a.mtime);

    // Codex does not encode cwd in the path, so scoping needs the first record.
    if (opts.scope.kind === "project" && opts.scope.path) {
      const scoped: TranscriptRef[] = [];
      for (const ref of refs) {
        const meta = await peekMeta(ref.path);
        const cwd = str(obj(meta?.["payload"])["cwd"]);
        if (cwd && isUnder(cwd, opts.scope.path)) scoped.push(ref);
      }
      return scoped;
    }
    return refs;
  }

  async parse(ref: TranscriptRef): Promise<Session | null> {
    const events: SessionEvent[] = [];
    const models = new Set<string>();
    const callNames = new Map<string, string>();

    let cwd: string | null = null;
    let startedAt = 0;
    let endedAt = 0;
    let selfGenerated = false;
    let currentModel = "";
    let lastSandbox = "";
    let lastApproval = "";

    for await (const line of readJsonl(ref.path)) {
      const ts = parseTs(line["timestamp"]);
      if (ts > 0) {
        if (startedAt === 0) startedAt = ts;
        endedAt = Math.max(endedAt, ts);
      }

      const type = str(line["type"]);
      const payload = obj(line["payload"]);
      const pType = str(payload["type"]);

      if (type === "session_meta") {
        if (typeof payload["cwd"] === "string") cwd = payload["cwd"];
        continue;
      }

      if (type === "turn_context") {
        if (cwd === null && typeof payload["cwd"] === "string") {
          cwd = payload["cwd"];
        }
        const model = str(payload["model"]);
        if (model) {
          currentModel = model;
          models.add(model);
        }
        const sandbox = str(obj(payload["sandbox_policy"])["type"]);
        if (sandbox && sandbox !== lastSandbox) {
          lastSandbox = sandbox;
          events.push({ k: "policy", ts, name: "sandbox_policy", value: sandbox });
        }
        const approval = str(payload["approval_policy"]);
        if (approval && approval !== lastApproval) {
          lastApproval = approval;
          events.push({
            k: "policy",
            ts,
            name: "approval_policy",
            value: approval,
          });
        }
        continue;
      }

      if (type === "event_msg") {
        if (pType === "token_count") {
          const usage = usageFromTokenCount(obj(payload["info"]), ts, currentModel);
          if (usage) events.push(usage);
        } else if (pType === "turn_aborted") {
          events.push({ k: "interrupt", ts, duringToolUse: true });
        } else if (pType === "error" || pType === "stream_error") {
          events.push({
            k: "api_error",
            ts,
            text: contentText(payload["message"]).slice(0, 400),
          });
        }
        continue;
      }

      if (type !== "response_item") continue;

      if (pType === "message") {
        const role = str(payload["role"]);
        const text = contentText(payload["content"]);
        if (!text.trim()) continue;
        if (isSelfRun(text)) selfGenerated = true;
        if (role === "user") {
          events.push({ k: "user_prompt", ts, text: text.slice(0, 4000), source: null });
        } else if (role === "assistant") {
          events.push({ k: "assistant_text", ts, text: text.slice(0, 2000) });
        }
        continue;
      }

      if (pType === "function_call" || pType === "custom_tool_call") {
        const callId = str(payload["call_id"]) || str(payload["id"]);
        const tool = str(payload["name"]) || "tool";
        const rawInput = payload["arguments"] ?? payload["input"];
        let input: Record<string, unknown> = {};
        if (typeof rawInput === "string") {
          try {
            input = obj(JSON.parse(rawInput));
          } catch {
            input = { raw: rawInput };
          }
        } else {
          input = obj(rawInput);
        }
        callNames.set(callId, tool);

        const cmd = input["cmd"] ?? input["command"];
        let arg: string;
        if (typeof cmd === "string") {
          arg = cmd;
        } else if (Array.isArray(cmd)) {
          arg = cmd.join(" ");
        } else {
          // `raw` holds the JS program for custom tool calls.
          const source = str(input["raw"]) || (typeof rawInput === "string" ? rawInput : "");
          arg =
            (source ? shellFromExecSource(source) : null) ??
            str(input["path"]) ??
            str(input["file_path"]) ??
            tool;
        }

        events.push({ k: "tool_call", ts, id: callId, tool, arg, input });
        continue;
      }

      if (pType === "function_call_output" || pType === "custom_tool_call_output") {
        const callId = str(payload["call_id"]) || str(payload["id"]);
        const text = outputText(payload["output"]);
        events.push({
          k: "tool_result",
          ts,
          id: callId,
          ok: !looksFailed(text),
          text,
          exitCode: exitCodeOf(text),
        });
      }
    }

    if (events.length === 0) return null;
    if (startedAt === 0) startedAt = ref.mtime;
    if (endedAt === 0) endedAt = ref.mtime;

    const file = basename(ref.path).replace(/\.jsonl$/, "");
    const uuid = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(file)?.[1];

    return {
      id: uuid ?? file,
      agent: "codex",
      source: ref.path,
      cwd,
      gitBranch: null,
      project: cwd ? basename(cwd) : "unknown",
      startedAt,
      endedAt,
      models: [...models],
      events,
      selfGenerated,
    };
  }
}

import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";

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

const ROOT = join(homedir(), ".claude", "projects");

/**
 * Claude Code encodes the working directory into the project folder name by
 * replacing every non-alphanumeric character with a dash. Older project
 * directories replaced only path separators. Both transforms are lossy, so
 * this is only a cheap prefilter; parsed `cwd` remains the scope authority.
 */
function encodedPathMatches(dirName: string, scopePath: string): boolean {
  const legacyScope = scopePath.split(sep).join("-");
  // Current Claude caps long encoded names at 200 characters, then adds a
  // path hash. A descendant has a different hash, so keep the bounded prefix
  // here and let analyze's exact cwd/path-boundary check reject collisions.
  const currentScope = scopePath.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200);
  return dirName.startsWith(legacyScope) || dirName.startsWith(currentScope);
}

const INTERRUPT_RE = /\[Request interrupted by user/;

/** Line types that carry no analysable signal. */
const IGNORED_TYPES = new Set([
  "attachment",
  "queue-operation",
  "last-prompt",
  "mode",
  "permission-mode",
  "file-history-snapshot",
  "file-history-delta",
  "ai-title",
]);

function primaryArg(tool: string, input: Record<string, unknown>): string {
  if (typeof input["command"] === "string") return input["command"];
  if (typeof input["file_path"] === "string") return input["file_path"];
  if (typeof input["pattern"] === "string") return input["pattern"];
  if (typeof input["path"] === "string") return input["path"];
  if (typeof input["url"] === "string") return input["url"];
  if (typeof input["skill"] === "string") return input["skill"];
  return tool;
}

export class ClaudeTranscriptAdapter implements TranscriptAdapter {
  readonly descriptor = { id: "claude", label: "Claude Code" };

  async detect(): Promise<Availability> {
    try {
      const s = await stat(ROOT);
      if (!s.isDirectory()) {
        return { available: false, version: null, reason: `${ROOT} not a dir` };
      }
      return { available: true, version: null, reason: null };
    } catch {
      return {
        available: false,
        version: null,
        reason: "no ~/.claude/projects",
      };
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

      const dirName = rel.split(sep)[0] ?? "";
      if (
        opts.scope.kind === "project" &&
        opts.scope.path &&
        !encodedPathMatches(dirName, opts.scope.path)
      ) {
        continue;
      }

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
    return refs.sort((a, b) => b.mtime - a.mtime);
  }

  async parse(ref: TranscriptRef): Promise<Session | null> {
    const events: SessionEvent[] = [];
    const models = new Set<string>();

    let id = basename(ref.path).replace(/\.jsonl$/, "");
    let cwd: string | null = null;
    let gitBranch: string | null = null;
    let startedAt = 0;
    let endedAt = 0;
    let selfGenerated = false;
    let lastPermissionMode: string | null = null;

    for await (const line of readJsonl(ref.path)) {
      const type = str(line["type"]);
      if (IGNORED_TYPES.has(type)) continue;

      const ts = parseTs(line["timestamp"]);
      if (ts > 0) {
        if (startedAt === 0) startedAt = ts;
        endedAt = Math.max(endedAt, ts);
      }

      if (cwd === null && typeof line["cwd"] === "string") cwd = line["cwd"];
      if (gitBranch === null && typeof line["gitBranch"] === "string") {
        gitBranch = line["gitBranch"];
      }
      if (typeof line["sessionId"] === "string" && line["sessionId"]) {
        id = line["sessionId"];
      }

      const denialKind = str(line["toolDenialKind"]);
      if (denialKind) events.push({ k: "denial", ts, kind: denialKind });

      const permissionMode = str(line["permissionMode"]);
      if (permissionMode && permissionMode !== lastPermissionMode) {
        lastPermissionMode = permissionMode;
        events.push({
          k: "policy",
          ts,
          name: "permissionMode",
          value: permissionMode,
        });
      }

      if (line["isApiErrorMessage"] === true) {
        const message = obj(line["message"]);
        events.push({
          k: "api_error",
          ts,
          text: contentText(message["content"]).slice(0, 400),
        });
        continue;
      }

      if (type === "user") {
        this.#parseUser(line, ts, events, (t) => {
          if (isSelfRun(t)) selfGenerated = true;
        });
        continue;
      }

      if (type === "assistant") {
        const message = obj(line["message"]);
        const model = str(message["model"]);
        if (model) models.add(model);
        this.#parseAssistant(message, ts, events);
      }
    }

    if (events.length === 0) return null;
    if (startedAt === 0) startedAt = ref.mtime;
    if (endedAt === 0) endedAt = ref.mtime;

    return {
      id,
      agent: "claude",
      source: ref.path,
      cwd,
      gitBranch,
      project: cwd ? basename(cwd) : "unknown",
      startedAt,
      endedAt,
      models: [...models],
      events,
      selfGenerated,
    };
  }

  #parseUser(
    line: Record<string, unknown>,
    ts: number,
    events: SessionEvent[],
    noteText: (t: string) => void,
  ): void {
    const message = obj(line["message"]);
    const content = message["content"];

    // Bash results arrive as a sibling object rather than in the content array.
    const toolUseResult = obj(line["toolUseResult"]);
    const hasStdio =
      "stdout" in toolUseResult || "stderr" in toolUseResult || "interrupted" in toolUseResult;

    const items = Array.isArray(content) ? content : [];
    let sawToolResult = false;

    for (const raw of items) {
      const item = obj(raw);
      const itemType = str(item["type"]);

      if (itemType === "tool_result") {
        sawToolResult = true;
        const text = contentText(item["content"]).slice(0, 4000);
        const isError =
          item["is_error"] === true ||
          text.includes("<tool_use_error>") ||
          toolUseResult["interrupted"] === true;
        events.push({
          k: "tool_result",
          ts,
          id: str(item["tool_use_id"]),
          ok: !isError,
          text,
          exitCode: exitCodeOf(text),
        });
        if (INTERRUPT_RE.test(text)) {
          events.push({ k: "interrupt", ts, duringToolUse: true });
        }
        continue;
      }

      if (itemType === "text") {
        const text = str(item["text"]);
        noteText(text);
        if (INTERRUPT_RE.test(text)) {
          events.push({ k: "interrupt", ts, duringToolUse: false });
          continue;
        }
        if (line["isMeta"] === true || !text.trim()) continue;
        events.push({
          k: "user_prompt",
          ts,
          text: text.slice(0, 4000),
          source: str(line["promptSource"]) || null,
        });
      }
    }

    if (!sawToolResult && typeof content === "string" && content.trim()) {
      noteText(content);
      if (INTERRUPT_RE.test(content)) {
        events.push({ k: "interrupt", ts, duringToolUse: false });
      } else if (line["isMeta"] !== true) {
        events.push({
          k: "user_prompt",
          ts,
          text: content.slice(0, 4000),
          source: str(line["promptSource"]) || null,
        });
      }
    }

    if (hasStdio && !sawToolResult && toolUseResult["interrupted"] === true) {
      events.push({ k: "interrupt", ts, duringToolUse: true });
    }
  }

  #parseAssistant(message: Record<string, unknown>, ts: number, events: SessionEvent[]): void {
    for (const raw of arr(message["content"])) {
      const item = obj(raw);
      const itemType = str(item["type"]);

      if (itemType === "tool_use") {
        const input = obj(item["input"]);
        const tool = str(item["name"]);
        events.push({
          k: "tool_call",
          ts,
          id: str(item["id"]),
          tool,
          arg: primaryArg(tool, input),
          input,
        });
      } else if (itemType === "text") {
        const text = str(item["text"]);
        if (text.trim()) {
          events.push({ k: "assistant_text", ts, text: text.slice(0, 2000) });
        }
      }
    }

    const usage = obj(message["usage"]);
    if (Object.keys(usage).length > 0) {
      const input = num(usage["input_tokens"]);
      const cacheRead = num(usage["cache_read_input_tokens"]);
      const cacheWrite = num(usage["cache_creation_input_tokens"]);
      events.push({
        k: "usage",
        ts,
        model: str(message["model"]),
        input,
        output: num(usage["output_tokens"]),
        cacheRead,
        cacheWrite,
        contextWindow: null,
        // Claude reports these as disjoint buckets, so the context is the sum.
        contextUsed: input + cacheRead + cacheWrite,
      });
    }
  }
}

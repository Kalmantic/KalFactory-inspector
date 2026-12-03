import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { Session, SessionEvent } from "../../domain/index.js";
import type {
  Availability,
  LocateOptions,
  TranscriptAdapter,
  TranscriptRef,
} from "../../ports/index.js";
import { contentText, num, obj, str } from "../../shared/jsonl.js";
import { isSelfRun } from "../intelligence/marker.js";

/**
 * Cursor CLI (`cursor-agent`) session storage.
 *
 * Unlike Claude and Codex, Cursor does not write JSONL. Each session is a
 * directory holding `meta.json` (cwd and timestamps) and `store.db`, a SQLite
 * file whose `blobs` table is content-addressed: JSON blobs are the messages,
 * and binary blobs are DAG nodes linking them.
 *
 * Two consequences are worth stating plainly rather than papering over:
 *
 *  - **Blobs carry no timestamps.** Only the session start and end are known,
 *    so events are spread evenly across that span. Counts and rates are sound;
 *    anything depending on the exact gap between two events is an estimate.
 *  - **Blobs carry no order.** They are keyed by content hash. Messages are
 *    emitted in the order SQLite returns them, which is stable but not
 *    guaranteed to be conversational order.
 */
const ROOT = join(homedir(), ".cursor", "chats");

interface Db {
  all(sql: string): Array<Record<string, unknown>>;
  close(): void;
}

/**
 * `node:sqlite` keeps the package at zero runtime dependencies. It is still
 * flagged experimental, so the import is guarded and the adapter reports
 * itself unavailable on a runtime that lacks it.
 */
async function openDatabase(path: string): Promise<Db | null> {
  try {
    const mod = (await import("node:sqlite")) as {
      DatabaseSync: new (
        p: string,
        o?: Record<string, unknown>,
      ) => {
        prepare(sql: string): { all(): unknown[] };
        close(): void;
      };
    };
    const db = new mod.DatabaseSync(path, { readOnly: true });
    return {
      all: (sql) => db.prepare(sql).all() as Array<Record<string, unknown>>,
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

function isUnder(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

/** Cursor names tool arguments differently per tool; take the useful one. */
function primaryArg(tool: string, args: Record<string, unknown>): string {
  for (const key of [
    "command",
    "path",
    "file_path",
    "glob_pattern",
    "pattern",
    "target_directory",
    "query",
    "url",
  ]) {
    const v = args[key];
    if (typeof v === "string" && v) return v;
  }
  return tool;
}

const FAILURE_RE =
  /^(?:\s*(?:error|fatal|traceback \(most recent call last\)|panic:|exception)\b|[^\n]*\b(?:command not found|no such file or directory|permission denied)\b)/im;

function resultFailed(text: string): boolean {
  const code = /^\s*Exit code (\d+)/m.exec(text);
  if (code?.[1] !== undefined) return Number(code[1]) !== 0;
  return FAILURE_RE.test(text.slice(0, 400));
}

interface Meta {
  cwd: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  hasConversation: boolean;
}

async function readMeta(dir: string): Promise<Meta | null> {
  try {
    const raw = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as Record<
      string,
      unknown
    >;
    return {
      cwd: typeof raw["cwd"] === "string" ? raw["cwd"] : null,
      createdAtMs: num(raw["createdAtMs"]),
      updatedAtMs: num(raw["updatedAtMs"]),
      hasConversation: raw["hasConversation"] === true,
    };
  } catch {
    return null;
  }
}

export class CursorTranscriptAdapter implements TranscriptAdapter {
  readonly descriptor = { id: "cursor", label: "Cursor" };

  async detect(): Promise<Availability> {
    try {
      const s = await stat(ROOT);
      if (!s.isDirectory()) {
        return { available: false, version: null, reason: `${ROOT} not a dir` };
      }
    } catch {
      return { available: false, version: null, reason: "no ~/.cursor/chats" };
    }

    // Cursor stores conversations in SQLite, so the runtime must provide it.
    const probe = await openDatabase(":memory:");
    if (!probe) {
      return {
        available: false,
        version: null,
        reason: "node:sqlite unavailable, Cursor sessions cannot be read",
      };
    }
    probe.close();
    return { available: true, version: null, reason: null };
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
      if (basename(rel) !== "store.db") continue;
      const path = join(ROOT, rel);
      const dir = dirname(path);

      const meta = await readMeta(dir);
      if (!meta || !meta.hasConversation) continue;

      const mtime = meta.updatedAtMs || meta.createdAtMs;
      if (opts.since !== null && mtime < opts.since) continue;
      if (
        opts.scope.kind === "project" &&
        opts.scope.path &&
        (!meta.cwd || !isUnder(meta.cwd, opts.scope.path))
      ) {
        continue;
      }

      try {
        const s = await stat(path);
        if (s.size === 0) continue;
        refs.push({ path, mtime, bytes: s.size });
      } catch {
        // Removed between readdir and stat.
      }
    }
    return refs.sort((a, b) => b.mtime - a.mtime);
  }

  async parse(ref: TranscriptRef): Promise<Session | null> {
    const dir = dirname(ref.path);
    const meta = await readMeta(dir);
    if (!meta) return null;

    const db = await openDatabase(ref.path);
    if (!db) return null;

    const messages: Array<Record<string, unknown>> = [];
    try {
      for (const row of db.all("SELECT data FROM blobs")) {
        const data = row["data"];
        if (!(data instanceof Uint8Array)) continue;
        // JSON blobs are the messages; binary blobs are DAG nodes.
        if (data[0] !== 0x7b /* { */) continue;
        try {
          const parsed = JSON.parse(Buffer.from(data).toString("utf8")) as Record<string, unknown>;
          if (typeof parsed["role"] === "string") messages.push(parsed);
        } catch {
          // Not a message blob.
        }
      }
    } catch {
      return null;
    } finally {
      db.close();
    }

    if (messages.length === 0) return null;

    const startedAt = meta.createdAtMs || ref.mtime;
    const endedAt = meta.updatedAtMs || startedAt;

    // Blobs carry no timestamps, so events are spread across the session span.
    // Counts and rates stay accurate; per-event gaps are estimates.
    const span = Math.max(0, endedAt - startedAt);
    const stamp = (i: number): number =>
      messages.length <= 1 ? startedAt : startedAt + Math.round((span * i) / (messages.length - 1));

    const events: SessionEvent[] = [];
    let selfGenerated = false;

    messages.forEach((msg, i) => {
      const ts = stamp(i);
      const role = str(msg["role"]);
      const content = msg["content"];

      if (typeof content === "string") {
        if (isSelfRun(content)) selfGenerated = true;
        if (!content.trim() || role === "system") return;
        if (role === "user") {
          events.push({ k: "user_prompt", ts, text: content.slice(0, 4000), source: null });
        } else if (role === "assistant") {
          events.push({ k: "assistant_text", ts, text: content.slice(0, 2000) });
        }
        return;
      }

      if (!Array.isArray(content)) return;

      for (const raw of content) {
        const item = obj(raw);
        const type = str(item["type"]);

        if (type === "tool-call") {
          const args = obj(item["args"]);
          const tool = str(item["toolName"]) || "tool";
          events.push({
            k: "tool_call",
            ts,
            id: str(item["toolCallId"]),
            tool,
            arg: primaryArg(tool, args),
            input: args,
          });
          continue;
        }

        if (type === "tool-result") {
          const text = contentText(item["result"]).slice(0, 4000);
          events.push({
            k: "tool_result",
            ts,
            id: str(item["toolCallId"]),
            ok: !resultFailed(text),
            text,
            exitCode: null,
          });
          continue;
        }

        if (type === "text") {
          const text = str(item["text"]);
          if (isSelfRun(text)) selfGenerated = true;
          if (!text.trim() || role === "system") continue;
          if (role === "user") {
            events.push({ k: "user_prompt", ts, text: text.slice(0, 4000), source: null });
          } else if (role === "assistant") {
            events.push({ k: "assistant_text", ts, text: text.slice(0, 2000) });
          }
        }
      }
    });

    if (events.length === 0) return null;
    events.sort((a, b) => a.ts - b.ts);

    return {
      id: basename(dir),
      agent: "cursor",
      source: ref.path,
      cwd: meta.cwd,
      gitBranch: null,
      project: meta.cwd ? basename(meta.cwd) : "unknown",
      startedAt,
      endedAt,
      models: [],
      events,
      selfGenerated,
    };
  }
}

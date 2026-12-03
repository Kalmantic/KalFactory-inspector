import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

/**
 * Stream a JSONL transcript.
 *
 * Transcripts reach 200 MB+, so this never buffers a whole file, and a corrupt
 * tail line is normal for a session killed mid-write, bad lines are skipped
 * rather than thrown.
 */
export async function* readJsonl(file: string): AsyncGenerator<Record<string, unknown>> {
  const stream = createReadStream(file, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (line.charCodeAt(0) !== 123 /* { */) continue;
      try {
        yield JSON.parse(line) as Record<string, unknown>;
      } catch {
        // Truncated or partially flushed line.
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function parseTs(v: unknown): number {
  if (typeof v === "number") return v > 1e12 ? v : Math.round(v * 1000);
  if (typeof v === "string") {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/** Flatten the many content shapes agents use into plain text. */
export function contentText(v: unknown, depth = 0): string {
  if (depth > 6) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v
      .map((x) => contentText(x, depth + 1))
      .filter(Boolean)
      .join("\n");
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o["text"] === "string") return o["text"];
    if (typeof o["content"] === "string") return o["content"];
    if (o["content"] !== undefined) return contentText(o["content"], depth + 1);
  }
  return "";
}

/** Exit code parsed out of a tool result body, when the agent reports one. */
export function exitCodeOf(text: string): number | null {
  const m = /^\s*Exit code (\d+)/m.exec(text);
  return m && m[1] !== undefined ? Number(m[1]) : null;
}

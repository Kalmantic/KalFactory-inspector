import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Artifact } from "../../domain/index.js";
import {
  BLOCK_BEGIN,
  BLOCK_END,
  IGNORE_HEADER,
  LEGACY_BLOCKS,
  LEGACY_IGNORE_HEADERS,
} from "../../application/artifacts.js";

export interface ApplyResult {
  path: string;
  status: "created" | "updated" | "unchanged";
  note: string | null;
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Replace the block Bottleneck Inspector owns, or append one.
 * Content outside the markers is never touched, so hand edits survive and
 * re-running is a no-op.
 */
function applyBlock(existing: string, block: string): string {
  for (const [begin, end] of [[BLOCK_BEGIN, BLOCK_END] as const, ...LEGACY_BLOCKS]) {
    const start = existing.indexOf(begin);
    const stop = existing.indexOf(end);

    if (start !== -1 && stop !== -1 && stop > start) {
      return existing.slice(0, start) + block + existing.slice(stop + end.length);
    }
  }
  const separator = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  return `${existing}${separator}${block}\n`;
}

/**
 * Merge deny rules into settings.json without disturbing anything else.
 * Parsed and re-serialized rather than patched textually, so a malformed
 * merge cannot corrupt a file the user depends on.
 */
function mergeSettings(existing: string | null, preview: string): string | null {
  const addition = JSON.parse(preview) as {
    permissions?: { deny?: string[] };
  };
  const incoming = addition.permissions?.deny ?? [];

  let current: Record<string, unknown> = {};
  if (existing !== null && existing.trim() !== "") {
    try {
      current = JSON.parse(existing) as Record<string, unknown>;
    } catch {
      // Refuse to touch a file we cannot parse; better to report than to clobber.
      return null;
    }
  }

  const permissions = (current["permissions"] as Record<string, unknown> | undefined) ?? {};
  const existingDeny = Array.isArray(permissions["deny"]) ? (permissions["deny"] as string[]) : [];

  const merged = [...new Set([...existingDeny, ...incoming])].sort();
  permissions["deny"] = merged;
  current["permissions"] = permissions;

  return `${JSON.stringify(current, null, 2)}\n`;
}

function mergeIgnore(existing: string, preview: string): string {
  const lines = existing.split("\n");
  const present = new Set(lines.map((l) => l.trim()).filter(Boolean));

  const additions = preview
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#") && !present.has(l.trim()));

  if (additions.length === 0) return existing;

  const headed = present.has(IGNORE_HEADER) || LEGACY_IGNORE_HEADERS.some((h) => present.has(h));
  const body = headed ? additions : [IGNORE_HEADER, ...additions];
  const separator = existing.endsWith("\n") ? "" : "\n";
  return `${existing}${separator}${body.join("\n")}\n`;
}

/**
 * Applies proposed changes to a repository.
 *
 * Only ever called behind an explicit `--fix`. Every write is idempotent, and
 * a file that cannot be parsed is reported rather than overwritten.
 */
export class FsArtifactWriter {
  async apply(root: string, artifact: Artifact): Promise<ApplyResult> {
    const path = join(root, artifact.path);
    const existing = await readIfPresent(path);

    let next: string | null;
    if (artifact.kind === "permissions") {
      next = mergeSettings(existing, artifact.preview);
      if (next === null) {
        return {
          path: artifact.path,
          status: "unchanged",
          note: "existing file is not valid JSON, not modified",
        };
      }
    } else if (artifact.kind === "ignore") {
      next = existing === null ? `${artifact.preview}\n` : mergeIgnore(existing, artifact.preview);
    } else {
      next = existing === null ? `${artifact.preview}\n` : applyBlock(existing, artifact.preview);
    }

    if (existing !== null && next === existing) {
      return { path: artifact.path, status: "unchanged", note: "already applied" };
    }

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, next, "utf8");

    return {
      path: artifact.path,
      status: existing === null ? "created" : "updated",
      note: null,
    };
  }
}

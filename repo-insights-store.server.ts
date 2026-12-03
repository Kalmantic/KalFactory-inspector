import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { repoInsightsOutputSchema } from "./repo-insights-schema.ts";
import type { RepoInsightsResponse } from "./repo-insights-shape.ts";

export const MAX_SAVED_REPORT_BYTES = 512 * 1024;
export const MAX_SAVED_REPORTS = 32;
const SAVED_NAME = /^[a-f0-9]{64}\.json$/;
const TEMP_NAME = /^\.[a-f0-9-]{36}\.tmp$/;
const TEMP_LIFETIME_MS = 60 * 60 * 1000;

export interface RepoInsightsContext {
  host?: { home: string; pluginId: string; installationId: string };
}

const hash = (value: string): string => createHash("sha256").update(value).digest("hex");

export interface RepoInsightsStore {
  readonly identity: string;
  load(cwd: string): Promise<RepoInsightsResponse | null>;
  save(cwd: string, response: RepoInsightsResponse, current: () => boolean): Promise<void>;
}

/** Host-owned storage, never project files. No repository path is written to disk. */
export async function repoInsightsStore(
  context: RepoInsightsContext | undefined,
  cwd: string,
): Promise<RepoInsightsStore | null> {
  const host = context?.host;
  if (!host || !isAbsolute(host.home) || !host.pluginId || !host.installationId) return null;
  let home: string;
  try {
    home = await realpath(host.home);
  } catch {
    return null;
  }
  const parts = [
    "plugin-runtime",
    hash(JSON.stringify([host.pluginId, host.installationId])),
    "repo-insights",
    "v1",
  ];
  const root = join(home, ...parts);
  const withinRepo = relative(cwd, root);
  if (
    !withinRepo ||
    (!withinRepo.startsWith(`..${sep}`) && withinRepo !== ".." && !isAbsolute(withinRepo))
  )
    return null;

  async function ensureRoot(): Promise<void> {
    let directory = home;
    for (const part of parts) {
      directory = join(directory, part);
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unavailable storage");
    }
  }

  async function load(directory: string): Promise<RepoInsightsResponse | null> {
    let file;
    try {
      // Refuse symlinked store components and files; do not create folders on read.
      let ancestor = home;
      for (const part of parts) {
        ancestor = join(ancestor, part);
        const info = await lstat(ancestor);
        if (!info.isDirectory() || info.isSymbolicLink()) return null;
      }
      file = await open(
        join(root, `${hash(directory)}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_SAVED_REPORT_BYTES) return null;
      const buffer = Buffer.alloc(MAX_SAVED_REPORT_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_SAVED_REPORT_BYTES) return null;
      const envelope: unknown = JSON.parse(buffer.toString("utf8", 0, length));
      if (
        !envelope ||
        typeof envelope !== "object" ||
        !("version" in envelope) ||
        envelope.version !== 1 ||
        !("response" in envelope)
      )
        return null;
      const parsed = repoInsightsOutputSchema.safeParse(envelope.response);
      if (!parsed.success || parsed.data.state !== "ready" || parsed.data.error !== null)
        return null;
      return parsed.data;
    } catch {
      return null;
    } finally {
      await file?.close();
    }
  }

  async function save(
    directory: string,
    response: RepoInsightsResponse,
    current: () => boolean,
  ): Promise<void> {
    const safe = repoInsightsOutputSchema.parse(response);
    if (safe.state !== "ready" || safe.error !== null)
      throw new Error("Only successful summaries can be saved");
    const bytes = Buffer.from(JSON.stringify({ version: 1, response: safe }));
    if (bytes.length > MAX_SAVED_REPORT_BYTES) throw new Error("Summary exceeds storage limit");
    await ensureRoot();
    // Interrupted atomic writes contain only sanitized summaries. Clean old
    // remnants and cap fresh remnants too, rather than growing them on crashes.
    let temporaryCount = 0;
    for (const entry of await readdir(root)) {
      if (!TEMP_NAME.test(entry)) continue;
      const info = await lstat(join(root, entry));
      if (info.mtimeMs < Date.now() - TEMP_LIFETIME_MS) await unlink(join(root, entry));
      else temporaryCount++;
    }
    if (temporaryCount >= MAX_SAVED_REPORTS) throw new Error("Temporary storage is full");
    const name = `${hash(directory)}.json`;
    const temporary = join(root, `.${randomUUID()}.tmp`);
    let file;
    try {
      file = await open(temporary, "wx", 0o600);
      await file.writeFile(bytes);
      await file.sync();
      await file.close();
      file = undefined;
      if (!current()) return;
      const entries = [];
      for (const entry of await readdir(root)) {
        if (!SAVED_NAME.test(entry) || entry === name) continue;
        const info = await lstat(join(root, entry));
        if (info.isFile() || info.isSymbolicLink())
          entries.push({ name: entry, time: info.mtimeMs });
      }
      entries.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));
      for (const entry of entries.slice(0, Math.max(0, entries.length - MAX_SAVED_REPORTS + 1)))
        await unlink(join(root, entry.name));
      if (!current()) return;
      await rename(temporary, join(root, name));
    } finally {
      await file?.close();
      await unlink(temporary).catch(() => undefined);
    }
  }

  return { identity: root, load, save };
}

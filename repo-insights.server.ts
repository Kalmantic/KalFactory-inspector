import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { analyze, createDependencies, type AnalysisReport } from "aidascore";
import {
  repoInsightsStore,
  type RepoInsightsContext,
  type RepoInsightsStore,
} from "./repo-insights-store.server.ts";
import {
  errorRepoInsights,
  pendingRepoInsights,
  summarizeRepoInsights,
  type RepoInsightsResponse,
} from "./repo-insights-shape.ts";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_SOURCE = 80;
const MAX_JOBS = 16;

type Job = {
  response: RepoInsightsResponse;
  previous: RepoInsightsResponse | null;
  cwd: string;
  store: RepoInsightsStore | null;
};
const UNSAVED_WARNING =
  "These results could not be saved and may be lost after reopening. Run again when local storage is available.";
const REFRESH_WARNING =
  "The latest run failed. Showing the previous results. Retry to run it again.";

async function canonicalRepo(cwd: string): Promise<string> {
  if (!isAbsolute(cwd)) throw new Error("Repository path must be absolute");
  const canonical = await realpath(cwd);
  if (!(await stat(canonical)).isDirectory())
    throw new Error("Repository path must be a directory");
  return canonical;
}

async function analyzeRepo(cwd: string): Promise<AnalysisReport> {
  return analyze(
    {
      scope: { kind: "project", path: cwd },
      mode: "light",
      since: Date.now() - WINDOW_MS,
      agents: null,
      lenses: null,
      maxSessions: MAX_SESSIONS_PER_SOURCE,
    },
    createDependencies({ quiet: true }),
  );
}

/** Bounded work queue with host-private successful checkpoints. Never waits for a scan. */
export function createRepoInsightsJobs(
  deps: {
    canonicalize?: (cwd: string) => Promise<string>;
    analyze?: (cwd: string) => Promise<AnalysisReport>;
  } = {},
) {
  const canonicalize = deps.canonicalize ?? canonicalRepo;
  const scan = deps.analyze ?? analyzeRepo;
  const jobs = new Map<string, Job>();
  const restoring = new Map<string, Promise<Job | undefined>>();
  const queue: Job[] = [];
  let active = false;
  let disposed = false;

  function runNext(): void {
    if (disposed || active) return;
    const job = queue.shift();
    if (!job) return;
    active = true;
    void Promise.resolve()
      .then(() => scan(job.cwd))
      .then(async (report) => {
        if (disposed) return;
        const summary = summarizeRepoInsights(report);
        let saved = false;
        if (job.store) {
          try {
            await job.store.save(job.cwd, summary, () => !disposed);
            saved = !disposed;
          } catch {
            // A storage fault must not hide a usable analysis or replace the checkpoint.
          }
        }
        if (!disposed) job.response = saved ? summary : { ...summary, error: UNSAVED_WARNING };
      })
      .catch(() => {
        if (!disposed)
          job.response = job.previous
            ? {
                ...job.previous,
                error: `${REFRESH_WARNING}${job.previous.error?.includes(UNSAVED_WARNING) ? ` ${UNSAVED_WARNING}` : ""}`,
              }
            : errorRepoInsights("AIDA could not analyze this repository. Retry to run it again.");
      })
      .finally(() => {
        active = false;
        runNext();
      });
  }

  async function restore(
    key: string,
    cwd: string,
    store: RepoInsightsStore | null,
  ): Promise<Job | undefined> {
    const existing = jobs.get(key);
    if (existing || !store) return existing;
    const pending = restoring.get(key);
    if (pending) return pending;
    const restoreJob = (async () => {
      const response = await store.load(cwd);
      // A concurrent request may have queued a scan while the file was read.
      const current = jobs.get(key);
      if (current || disposed) return current;
      if (!response || !evictIfNeeded()) return undefined;
      const job: Job = { cwd, response, previous: response, store };
      jobs.set(key, job);
      return job;
    })();
    restoring.set(key, restoreJob);
    try {
      return await restoreJob;
    } finally {
      restoring.delete(key);
    }
  }

  function evictIfNeeded(): boolean {
    if (jobs.size < MAX_JOBS) return true;
    for (const [key, job] of jobs) {
      if (job.response.state === "pending") continue;
      jobs.delete(key);
      return true;
    }
    return false;
  }

  async function start(
    {
      cwd,
      refresh = false,
    }: {
      cwd: string;
      refresh?: boolean;
    },
    context?: RepoInsightsContext,
  ): Promise<RepoInsightsResponse> {
    if (disposed) return errorRepoInsights("AIDA is unavailable.");
    let canonical: string;
    try {
      canonical = await canonicalize(cwd);
    } catch {
      return errorRepoInsights("Choose an available repository folder to run AIDA.");
    }

    const store = await repoInsightsStore(context, canonical);
    const key = JSON.stringify([store?.identity ?? "memory", canonical]);
    let existing = await restore(key, canonical, store);
    existing = jobs.get(key) ?? existing;
    if (disposed) return errorRepoInsights("AIDA is unavailable.");
    if (existing?.response.state === "pending" || (existing && !refresh)) {
      return existing.response;
    }
    if (!existing && !evictIfNeeded()) {
      return errorRepoInsights("AIDA is busy with other repositories. Try again shortly.");
    }

    const job: Job = {
      cwd: canonical,
      response:
        existing?.response.state === "ready"
          ? { ...existing.response, state: "pending", error: existing.response.error }
          : pendingRepoInsights(),
      previous: existing?.response.state === "ready" ? existing.response : null,
      store,
    };
    jobs.delete(key);
    jobs.set(key, job);
    queue.push(job);
    queueMicrotask(runNext);
    return job.response;
  }

  async function status(
    { cwd }: { cwd: string },
    context?: RepoInsightsContext,
  ): Promise<RepoInsightsResponse> {
    if (disposed) return errorRepoInsights("AIDA is unavailable.");
    let canonical: string;
    try {
      canonical = await canonicalize(cwd);
    } catch {
      return errorRepoInsights("Choose an available repository folder to run AIDA.");
    }
    const store = await repoInsightsStore(context, canonical);
    const key = JSON.stringify([store?.identity ?? "memory", canonical]);
    const job = await restore(key, canonical, store);
    if (disposed) return errorRepoInsights("AIDA is unavailable.");
    return job?.response ?? errorRepoInsights("AIDA has not started for this repository.");
  }

  function dispose(): void {
    disposed = true;
    queue.length = 0;
    jobs.clear();
    restoring.clear();
  }

  return { start, status, dispose };
}

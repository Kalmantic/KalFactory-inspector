import { analyze, createDependencies } from "aidascore";
import { reportScope, screenReport, type ProfilerScreenReport } from "./report-screen.ts";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 80;

export async function createReport(input: { cwd?: string } = {}): Promise<ProfilerScreenReport> {
  const report = await analyze(
    {
      scope: reportScope(input.cwd),
      mode: "light",
      since: Date.now() - WINDOW_MS,
      agents: null,
      lenses: null,
      maxSessions: MAX_SESSIONS,
    },
    createDependencies({ quiet: true }),
  );
  return screenReport(report);
}

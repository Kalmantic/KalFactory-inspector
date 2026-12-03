import type { PluginContext } from "@openkals/plugin";
import { createRepoInsightsJobs } from "./repo-insights.server";
import { startRepoInsightsRpc, statusRepoInsightsRpc } from "./repo-insights.shared";
import { createReport } from "./report.server";
import { profilerReportRpc } from "./report.shared";

export default function contribute(plugin: PluginContext) {
  // The host also evaluates this entry on clients, where server imports vanish.
  if (!("handle" in plugin)) return () => undefined;
  const jobs = createRepoInsightsJobs();
  plugin.handle(startRepoInsightsRpc, jobs.start);
  plugin.handle(statusRepoInsightsRpc, jobs.status);
  plugin.handle(profilerReportRpc, createReport);
  return () => jobs.dispose();
}

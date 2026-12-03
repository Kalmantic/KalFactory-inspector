import type { AnalysisReport } from "../domain/index.js";
import type { EvidenceCapsule } from "../ports/index.js";
import type { ModePolicy } from "./modes.js";

/**
 * Builds the only object an intelligence adapter is ever given.
 *
 * Constructed field by field rather than by stripping a report, so a field
 * added to the report cannot leak by default, it has to be added here
 * deliberately. The report holds file paths and evidence snippets; the capsule
 * must not.
 */
export function buildCapsule(report: AnalysisReport, policy: ModePolicy): EvidenceCapsule {
  const capsule: EvidenceCapsule = {
    mode: policy.mode,
    window: report.window,
    metrics: report.metrics,
    repo: null,
    findings: report.findings.map((f) => ({
      ruleId: f.ruleId,
      lens: f.lens,
      severity: f.severity,
      title: f.title,
      cost: f.cost,
    })),
    commandShapes: [],
  };

  if (report.repo) {
    const r = report.repo;
    // Names are dropped wholesale, not masked in place: `root` is an absolute
    // path, `name` is the directory basename (usually a product or client
    // name), and script names such as `deploy:acme` leak the same way. Only
    // counts and fixed, well-known filenames survive.
    capsule.repo = {
      isGitRepo: r.isGitRepo,
      fileCount: r.fileCount,
      totalBytes: r.totalBytes,
      totalLines: r.totalLines,
      maxDepth: r.maxDepth,
      largestFileLines: r.largestFiles.slice(0, 10).map((f) => f.lines),
      byExtension: r.byExtension,
      hotDirectoryCounts: r.hotDirectories.map((d) => d.files),
      hasTests: r.hasTests,
      testFileCount: r.testFileCount,
      testCommandCount: r.testCommands.length,
      buildCommandCount: r.buildCommands.length,
      lintCommandCount: r.lintCommands.length,
      hasReadme: r.hasReadme,
      hasLockfile: r.hasLockfile,
      hasIgnoreFile: r.hasIgnoreFile,
      agentContextFiles: r.agentContextFiles,
      packageManifests: r.packageManifests,
      vendoredPathCount: r.vendoredPaths.length,
      riskyTrackedFileCount: r.riskyTrackedFiles.length,
    };
  }

  return capsule;
}

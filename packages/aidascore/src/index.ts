/**
 * Public library entry point.
 *
 * Hosts embed Bottleneck Inspector through this module only (V3 §3). Everything else is
 * internal and may change without notice.
 */

export { analyze } from "./application/analyze.js";
export {
  registerRule,
  registerRules,
  allRules,
  type Rule,
  type RuleContext,
} from "./application/registry.js";
export { buildCapsule } from "./application/capsule.js";
export { buildArtifacts } from "./application/artifacts.js";
export { FsArtifactWriter } from "./adapters/fs/artifact-writer.js";
export { MODE_POLICY, NEVER_SENT, type ModePolicy } from "./application/modes.js";
export { installBuiltinRules } from "./rules/index.js";
export { buildFinding, defineRule, type Occurrence } from "./rules/support.js";

export { createDependencies } from "./composition/node.js";

export { TerminalReportWriter } from "./adapters/report/terminal.js";
export { HtmlReportWriter } from "./adapters/report/html.js";

export type {
  AgentId,
  AnalysisMode,
  AnalysisReport,
  AnalyzeInput,
  Artifact,
  Cost,
  Evidence,
  Finding,
  Guidance,
  LensId,
  Metrics,
  RepoProfile,
  Scope,
  Session,
  SessionEvent,
  Severity,
  Staleness,
  Trend,
} from "./domain/index.js";

export type {
  AnalysisDependencies,
  Availability,
  EvidenceCapsule,
  IntelligenceAdapter,
  ReportWriter,
  TranscriptAdapter,
} from "./ports/index.js";

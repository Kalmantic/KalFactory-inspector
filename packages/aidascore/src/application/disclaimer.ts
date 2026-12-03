/**
 * What Bottleneck Inspector is, and what it is not.
 *
 * The tool reads transcripts and reports what it saw. It is not a security
 * audit, not a code review, and not an assessment of the developer. Copy
 * anywhere in this codebase must stay inside that boundary: describe the
 * observation and the mechanism, and leave the judgement to the reader.
 *
 * Concretely, in every rule:
 *   - say what happened and how often, not how bad the person is
 *   - explain the mechanism, not the verdict
 *   - suggest, do not mandate
 *
 * "These values reached a plaintext transcript" is an observation.
 * "You have been compromised, rotate everything" is a claim we cannot make.
 */

export const WHAT_THIS_IS =
  "Bottleneck Inspector reports what it observed in your coding sessions and suggests things to consider. It is a guide, not an audit.";

export const NOT_A_SECURITY_AUDIT =
  "This is not a security audit and we are not claiming security expertise. The security lens surfaces patterns worth a look, sandbox settings, credentials appearing in transcripts, irreversible commands. Judging the actual risk is yours, and a real review is a different exercise.";

export const SEVERITY_MEANING =
  "Severity is our estimate of how much attention an item deserves, based on how often it happened and how hard it is to undo. It is not a risk rating.";

export const NOT_ABOUT_YOU =
  "Every finding describes a session or a repository, never the developer. There is no profile, no score of you, and nothing here ranks people.";

/** Rendered at the foot of every report. */
export const REPORT_DISCLAIMERS: string[] = [
  WHAT_THIS_IS,
  NOT_A_SECURITY_AUDIT,
  SEVERITY_MEANING,
  NOT_ABOUT_YOU,
];

/**
 * Self-pollution guard.
 *
 * Running inference through a local agent CLI writes a *new* transcript into
 * that agent's session directory. Without a marker, the next analysis would
 * measure Bottleneck Inspector's own runs and silently corrupt every trend line.
 *
 * Every intelligence adapter embeds this token in its system prompt, and every
 * transcript adapter flags a session that contains it. Flagged sessions are
 * dropped during collection.
 */
export const SELF_MARKER = "AIDASCORE_SELF_RUN_V1";

/**
 * Markers written by earlier releases, still sitting in transcripts on disk.
 *
 * Detection has to outlive a rename. A transcript recorded before the product
 * became Bottleneck Inspector carries the old token, and dropping it from the match set
 * would re-admit exactly the self-runs this guard exists to exclude — silently,
 * and only on the machines with the longest history. Emit the current marker,
 * recognise every marker we have ever emitted.
 */
const LEGACY_SELF_MARKERS = ["PROAICODER_SELF_RUN_V1"];

/** True when this text was produced by one of our own inference runs. */
export function isSelfRun(text: string): boolean {
  if (text.includes(SELF_MARKER)) return true;
  return LEGACY_SELF_MARKERS.some((marker) => text.includes(marker));
}

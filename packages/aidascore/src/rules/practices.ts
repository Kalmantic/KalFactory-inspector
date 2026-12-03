import type { Finding, Session } from "../domain/index.js";
import { toolPairs } from "../domain/index.js";
import { commandShape } from "../shared/redact.js";
import type { Rule, RuleContext } from "../application/registry.js";
import { buildFinding, defineRule, duration, minutes, plural, type Occurrence } from "./support.js";

const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "apply_patch"]);
const VERIFY_RE =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|lint|typecheck|build)\b|\b(?:pytest|jest|vitest|go\s+test|cargo\s+test|mvn\s+test|gradle\s+test|tsc|ruff|eslint|mypy)\b/;

/** Cap so one abandoned overnight session cannot dominate the cost model. */
const MAX_ATTRIBUTABLE_MS = 10 * 60_000;

/** Wall-clock from an event until the session's next event. */
function gapAfter(s: Session, ts: number): number {
  let next = Infinity;
  for (const e of s.events) {
    if (e.ts > ts && e.ts < next) next = e.ts;
  }
  return next === Infinity ? 0 : Math.min(next - ts, MAX_ATTRIBUTABLE_MS);
}

const writeBeforeRead = defineRule({
  id: "practices/write-before-read",
  lens: "practices",
  what: "Edits rejected because the file had not been read first",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      for (const { call, result } of toolPairs(s)) {
        if (result.ok) continue;
        // Scoped to edit tools: a shell command whose *output* happens to
        // contain this phrase (a grep, a log tail) is not a blocked edit.
        if (!EDIT_TOOLS.has(call.tool)) continue;
        if (!/has not been read yet/i.test(result.text)) continue;
        occurrences.push({
          ts: result.ts,
          sessionId: s.id,
          project: s.project,
          snippet: `${call.tool} ${call.arg}`,
          wastedMs: gapAfter(s, result.ts),
        });
      }
    }
    if (occurrences.length === 0) return [];

    const wasted = occurrences.reduce((n, o) => n + (o.wastedMs ?? 0), 0);
    return [
      buildFinding(writeBeforeRead, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "edit")} blocked by read-before-write`,
        detail: `The agent attempted to edit files it had not read, was rejected, and had to re-read and retry, roughly ${minutes(wasted)} minutes of round trips.`,
        recommendation:
          "Add a line to your agent context file stating that files must be read before being edited. It is a one-line fix that removes the entire class.",
        impact:
          "Each rejection costs a full turn: the failed call, the recovery read, then the retry. Cheap individually, but it is pure overhead and it scales with edit volume.",
        learn: [
          "Agent tool contracts and their preconditions",
          "Encoding repeated corrections into a project context file",
        ],
        occurrences,
      }),
    ];
  },
});

const fileThrash = defineRule({
  id: "practices/file-thrash",
  lens: "practices",
  what: "The same file edited many times inside one session",
  run(ctx: RuleContext): Finding[] {
    const THRESHOLD = 5;
    const occurrences: Occurrence[] = [];

    for (const s of ctx.sessions) {
      const perFile = new Map<string, { n: number; first: number; last: number }>();
      for (const e of s.events) {
        if (e.k !== "tool_call" || !EDIT_TOOLS.has(e.tool)) continue;
        const path = typeof e.input["file_path"] === "string" ? e.input["file_path"] : e.arg;
        const cur = perFile.get(path) ?? { n: 0, first: e.ts, last: e.ts };
        cur.n++;
        cur.last = e.ts;
        perFile.set(path, cur);
      }
      for (const [path, v] of perFile) {
        if (v.n < THRESHOLD) continue;
        occurrences.push({
          ts: v.last,
          sessionId: s.id,
          project: s.project,
          snippet: `${path} edited ${v.n}× in one session`,
          wastedMs: Math.min(v.last - v.first, MAX_ATTRIBUTABLE_MS),
        });
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(fileThrash, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "file")} rewritten 5+ times in a single session`,
        detail:
          "The agent repeatedly revised the same file within one session, which is the signature of converging by trial and error rather than working from a settled plan.",
        recommendation:
          "When a file passes three edits in a session, stop and re-specify instead of iterating. Ask for the plan first, confirm it, then let the agent execute, and make sure it can run a test after each change so it converges on evidence rather than on guesses.",
        impact:
          "Every rewrite re-reads and re-emits the file, so cost grows with file size while the useful diff stays small. It is also the strongest local predictor of code that gets reverted later.",
        learn: [
          "Plan-then-execute prompting for multi-step edits",
          "Giving the agent a fast verification command so it self-corrects",
        ],
        occurrences,
      }),
    ];
  },
});

const failureLoop = defineRule({
  id: "practices/repeated-failure-loop",
  lens: "practices",
  what: "The same command failing repeatedly without the approach changing",
  run(ctx: RuleContext): Finding[] {
    const THRESHOLD = 3;
    const occurrences: Occurrence[] = [];

    for (const s of ctx.sessions) {
      const byShape = new Map<string, { n: number; first: number; last: number }>();
      for (const { call, result } of toolPairs(s)) {
        if (result.ok) continue;
        const shape = commandShape(call.arg);
        if (!shape) continue;
        const cur = byShape.get(shape) ?? { n: 0, first: result.ts, last: result.ts };
        cur.n++;
        cur.last = result.ts;
        byShape.set(shape, cur);
      }
      for (const [shape, v] of byShape) {
        if (v.n < THRESHOLD) continue;
        occurrences.push({
          ts: v.last,
          sessionId: s.id,
          project: s.project,
          snippet: `\`${shape}\` failed ${v.n}× in one session`,
          wastedMs: Math.min(v.last - v.first, MAX_ATTRIBUTABLE_MS),
        });
      }
    }
    if (occurrences.length === 0) return [];

    const wasted = occurrences.reduce((n, o) => n + (o.wastedMs ?? 0), 0);
    return [
      buildFinding(failureLoop, ctx, {
        severity: "high",
        title: `${plural(occurrences.length, "stuck loop")}, roughly ${duration(wasted)} burned`,
        detail:
          "The same command failed three or more times in a session with no material change between attempts, the agent was retrying rather than diagnosing.",
        recommendation:
          "Interrupt on the second identical failure and supply the missing fact yourself: the env var that is unset, the service that is not running, the dependency that is not installed. Then record that fact in your agent context file so the loop cannot recur.",
        impact:
          "This is the single most expensive pattern here. Every retry re-sends the full context, so cost accumulates linearly while information gained stays at zero.",
        learn: [
          "Recognising retry-versus-diagnose behaviour early",
          "Documenting environment preconditions agents cannot discover",
        ],
        occurrences,
      }),
    ];
  },
});

const unverifiedChanges = defineRule({
  id: "practices/unverified-changes",
  lens: "practices",
  what: "Sessions that changed code without ever running a test or build",
  run(ctx: RuleContext): Finding[] {
    const MIN_EDITS = 3;
    const occurrences: Occurrence[] = [];

    for (const s of ctx.sessions) {
      let edits = 0;
      let verified = false;
      for (const e of s.events) {
        if (e.k !== "tool_call") continue;
        if (EDIT_TOOLS.has(e.tool)) edits++;
        else if (VERIFY_RE.test(e.arg)) verified = true;
      }
      if (edits >= MIN_EDITS && !verified) {
        occurrences.push({
          ts: s.endedAt,
          sessionId: s.id,
          project: s.project,
          snippet: `${edits} edits, no test or build command run`,
        });
      }
    }
    if (occurrences.length === 0) return [];

    const share = Math.round((occurrences.length / Math.max(ctx.sessions.length, 1)) * 100);
    return [
      buildFinding(unverifiedChanges, ctx, {
        severity: "high",
        title: `${plural(occurrences.length, "session")} changed code without verifying it (${share}% of all sessions)`,
        detail:
          "These sessions made three or more edits and never ran a test, typecheck, or build, so nothing in the session established that the change worked.",
        recommendation:
          "Give the agent one fast command that proves the change is sound, and say in your context file that it must run after edits. If no such command exists, that is the first thing to build, see the repo readiness findings.",
        impact:
          "Unverified edits are where agent work quietly diverges from working code. The failure surfaces later, when the context that produced it is gone and it costs far more to diagnose.",
        learn: [
          "Making a repository verifiable in a single command",
          "Closing the edit-verify loop so the agent self-corrects",
        ],
        occurrences,
      }),
    ];
  },
});

const rejectedWork = defineRule({
  id: "practices/rejected-work",
  lens: "practices",
  what: "Proposed actions the human rejected",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k === "denial" && e.kind === "user-rejected") {
          occurrences.push({
            ts: e.ts,
            sessionId: s.id,
            project: s.project,
            snippet: "user rejected a proposed action",
          });
        }
      }
    }
    if (occurrences.length < 5) return [];

    const perSession = (occurrences.length / Math.max(ctx.sessions.length, 1)).toFixed(1);
    return [
      buildFinding(rejectedWork, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "rejected action")} (${perSession} per session)`,
        detail:
          "The agent proposed work that was declined. A high rate means intent is being communicated after the agent acts rather than before.",
        recommendation:
          "Front-load the constraints that you keep enforcing by rejection. Rejections cluster around a small number of recurring preferences, write those into the context file once and the rate drops sharply.",
        impact:
          "A rejection wastes the full generation that produced it, and every rejected proposal stays in context afterwards, so it keeps costing tokens for the rest of the session.",
        learn: [
          "Stating constraints up front rather than correcting after the fact",
          "Turning repeated corrections into durable project context",
        ],
        occurrences,
      }),
    ];
  },
});

export const practiceRules: Rule[] = [
  writeBeforeRead,
  fileThrash,
  failureLoop,
  unverifiedChanges,
  rejectedWork,
];

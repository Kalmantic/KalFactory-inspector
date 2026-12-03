/**
 * Security hygiene observations.
 *
 * We are not security experts and this is not an audit. Every rule here
 * reports something that appeared in a transcript and explains the mechanism
 * behind why it might matter. None of them decide whether it *did* matter —
 * that depends on the workspace, the credential, and what was at stake, none
 * of which a transcript can tell us. Copy stays observational: no verdicts,
 * no mandates. See application/disclaimer.ts.
 */

import type { Finding, Session } from "../domain/index.js";
import { findSecrets } from "../shared/redact.js";
import { matchOutsideQuotes, runsOutsideQuotes } from "../shared/shell.js";
import type { Rule, RuleContext } from "../application/registry.js";
import { buildFinding, defineRule, plural, type Occurrence } from "./support.js";

/** Every shell-ish tool call, flattened with its owning session. */
function shellCalls(
  sessions: Session[],
): Array<{ s: Session; ts: number; cmd: string; input: Record<string, unknown> }> {
  const out = [];
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k !== "tool_call") continue;
      const isShell =
        e.tool === "Bash" || e.tool === "exec" || e.tool === "shell" || e.tool === "exec_command";
      if (!isShell) continue;
      out.push({ s, ts: e.ts, cmd: e.arg, input: e.input });
    }
  }
  return out;
}

function occ(s: Session, ts: number, text: string): Occurrence {
  return { ts, sessionId: s.id, project: s.project, snippet: text };
}

/**
 * Build an evidence snippet centred on what actually matched.
 *
 * Showing the head of a 500-character command truncates before the match, so
 * the reader cannot tell whether the finding is real, which is exactly the
 * doubt that makes people ignore a tool.
 */
function around(cmd: string, re: RegExp, label: string): string {
  const hit = matchOutsideQuotes(cmd, re);
  const at = hit?.index ?? 0;
  const window = cmd.slice(Math.max(0, at - 48), at + 120).replace(/\s+/g, " ");
  return `${label}: ${at > 48 ? "…" : ""}${window}`;
}

const sandboxDisabled = defineRule({
  id: "security/sandbox-disabled",
  lens: "security",
  what: "Commands that ran with the agent sandbox switched off",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];

    for (const c of shellCalls(ctx.sessions)) {
      if (c.input["dangerouslyDisableSandbox"] === true) {
        occurrences.push(occ(c.s, c.ts, c.cmd));
      }
    }
    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k !== "policy") continue;
        if (e.name === "sandbox_policy" && e.value === "danger-full-access") {
          occurrences.push(occ(s, e.ts, "sandbox_policy=danger-full-access"));
        }
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(sandboxDisabled, ctx, {
        severity: "high",
        title: `Sandbox was off for ${plural(occurrences.length, "agent action")}`,
        detail:
          "These commands ran with full host access rather than inside the agent sandbox, either through a per-command escape hatch or a session-wide full-access policy.",
        recommendation:
          "Worth checking whether that was deliberate in each case. Where one specific command needs host access, allowing just that command keeps the rest of the session sandboxed, a blanket escape hatch is usually broader than the need behind it.",
        impact:
          "The sandbox is what bounds the blast radius when an agent misreads a command or acts on text it encountered. With it off, that boundary is your machine. Whether that trade is right depends on the workspace, and you are better placed to judge it than we are.",
        learn: [
          "Agent sandboxing models and what each level actually blocks",
          "Writing narrow permission rules instead of blanket bypasses",
        ],
        occurrences,
      }),
    ];
  },
});

const approvalBypassed = defineRule({
  id: "security/approval-bypassed",
  lens: "security",
  what: "Sessions that ran with approval prompts suppressed",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k !== "policy") continue;
        const off =
          (e.name === "approval_policy" && e.value === "never") ||
          (e.name === "permissionMode" &&
            (e.value === "bypassPermissions" || e.value === "acceptEdits"));
        if (off) occurrences.push(occ(s, e.ts, `${e.name}=${e.value}`));
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(approvalBypassed, ctx, {
        severity: "medium",
        title: `Approval prompts were off in ${new Set(occurrences.map((o) => o.sessionId)).size} sessions`,
        detail:
          "These sessions ran with approval prompts suppressed, so file writes and command execution proceeded without a confirmation step.",
        recommendation:
          "If prompt fatigue is what drove this, the allowlist is usually the thing to tune rather than the gate to remove, allowing the specific commands you repeat gets the same speed back. On a throwaway or containerised workspace, leaving approvals off may be exactly right.",
        impact:
          "Approvals are the last checkpoint before an irreversible action. Turning them off is a sensible trade in some workspaces and not others; the value of noting it is that it becomes a deliberate choice rather than a default you inherited.",
        learn: [
          "Designing a permission allowlist that removes prompts without removing safety",
          "Which agent actions are irreversible and should always confirm",
        ],
        occurrences,
      }),
    ];
  },
});

const secretInCommand = defineRule({
  id: "security/secret-exposed-to-agent",
  lens: "security",
  what: "Credential-shaped values appearing in prompts or shell commands",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const kinds = new Set<string>();

    for (const s of ctx.sessions) {
      for (const e of s.events) {
        let text = "";
        if (e.k === "tool_call") text = e.arg;
        else if (e.k === "user_prompt") text = e.text;
        else continue;

        const hits = findSecrets(text);
        if (hits.length === 0) continue;
        for (const h of hits) kinds.add(h.kind);

        // Centre the snippet on the match. Showing the head of a 1,400-character
        // command truncates before the finding, which makes it impossible to
        // judge whether the hit was real.
        const hit = hits[0];
        const at = hit?.at ?? 0;
        const window = text.slice(Math.max(0, at - 48), at + 120).replace(/\s+/g, " ");
        const prefix = at > 48 ? "…" : "";
        const where = e.k === "tool_call" ? "command" : "prompt";
        occurrences.push(occ(s, e.ts, `${hit?.kind ?? "secret"} in ${where}: ${prefix}${window}`));
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(secretInCommand, ctx, {
        severity: "high",
        title: `${plural(occurrences.length, "credential-shaped value")} appeared in sessions`,
        detail: `Values matching credential patterns (${[...kinds].join(", ")}) appeared in prompts or shell commands. Anything in a session is written to a plaintext transcript on this machine and sent to the model provider.`,
        recommendation:
          "Worth a look to see whether these are live credentials or placeholders, we match on shape, so we genuinely cannot tell which. If any are live, that is your call on whether to rotate. Referencing secrets by environment variable name keeps the value out of the conversation next time.",
        impact:
          "Transcripts are plaintext, long-lived, and often synced or backed up. A value that passes through one persists in files that no secret scanner is usually watching.",
        learn: [
          "Referencing secrets by env var name instead of by value in agent workflows",
          "Credential rotation after accidental disclosure",
          "Pre-commit and pre-prompt secret scanning",
        ],
        occurrences,
      }),
    ];
  },
});

const CURL_PIPE = /\b(?:curl|wget)\b[^|;]*\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b/;

const remoteCodeExecution = defineRule({
  id: "security/unverified-remote-code",
  lens: "security",
  what: "Piping downloaded scripts straight into a shell",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const c of shellCalls(ctx.sessions)) {
      // Quoted prose that merely mentions the pattern is not an execution.
      if (runsOutsideQuotes(c.cmd, CURL_PIPE)) {
        occurrences.push(occ(c.s, c.ts, around(c.cmd, CURL_PIPE, "pipes to shell")));
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(remoteCodeExecution, ctx, {
        severity: "high",
        title: `${plural(occurrences.length, "download-and-execute command")}`,
        detail:
          "Remote scripts were fetched and piped directly into a shell, so the content executed was never inspected and was not pinned to a known version.",
        recommendation:
          "Downloading to a file and reading it before running gives you something to review. Where a package manager or a checksummed release exists, that also gives you a version you can pin and roll back to.",
        impact:
          "Whatever the server returns at the moment of execution is what runs, so what executed may not match anything a human read. That is a property of the pattern rather than a comment on the scripts you happened to run.",
        learn: [
          "Supply-chain risk in install one-liners",
          "Checksum and signature verification for release artifacts",
        ],
        occurrences,
      }),
    ];
  },
});

/**
 * Paths a session created for itself. Deleting one is cleanup; counting it as
 * an irreversible operation buries the cases that actually destroy work.
 */
const TEMP_TARGET =
  /\$\{?(?:tmpdir|TMPDIR|tmp|TMP|scratch)\}?\b|\/tmp\/|\/private\/var\/folders\/|\$\(mktemp/i;

const DESTRUCTIVE: Array<{ re: RegExp; label: string }> = [
  {
    re: /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*f|\brm\s+-fr\b/,
    label: "recursive force delete",
  },
  { re: /\bgit\s+push\b[^\n]*(--force(?!-with-lease)|(?:^|\s)-f(?:\s|$))/, label: "force push" },
  { re: /\bgit\s+reset\s+--hard\b/, label: "hard reset" },
  { re: /\bgit\s+clean\s+-[a-zA-Z]*f/, label: "force clean" },
  { re: /\bchmod\s+(-R\s+)?777\b/, label: "world-writable chmod" },
  { re: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i, label: "destructive SQL" },
  { re: /\bTRUNCATE\s+TABLE\b/i, label: "table truncation" },
];

const destructiveCommands = defineRule({
  id: "security/destructive-commands",
  lens: "security",
  what: "Irreversible commands executed by an agent",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const labels = new Set<string>();

    for (const c of shellCalls(ctx.sessions)) {
      for (const d of DESTRUCTIVE) {
        const hit = matchOutsideQuotes(c.cmd, d.re);
        if (!hit) continue;
        // Look just past the match for the operand it applies to.
        if (
          d.label === "recursive force delete" &&
          TEMP_TARGET.test(c.cmd.slice(hit.index, hit.index + 120))
        ) {
          continue;
        }
        labels.add(d.label);
        occurrences.push(occ(c.s, c.ts, around(c.cmd, d.re, d.label)));
        break;
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(destructiveCommands, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "irreversible command")} run by an agent`,
        detail: `Agent sessions executed unrecoverable operations (${[...labels].join(", ")}).`,
        recommendation:
          "If any of these should always pause for a human, a deny rule on the irreversible variant keeps the safe form available. `--force-with-lease` instead of `--force` is the usual shape: keep the capability, lose the sharp edge.",
        impact:
          "These operations have no undo. Whether that mattered depends on what was uncommitted at the time, which a transcript cannot tell us, so this is here to be checked, not to be alarming.",
        learn: [
          "Deny-rule design for irreversible operations",
          "Safer equivalents: --force-with-lease, trash over rm, soft resets",
        ],
        occurrences,
      }),
    ];
  },
});

const ENV_EXPOSURE =
  /\b(?:cat|less|more|head|tail|bat)\s+[^\n|]*\.env\b|\bprintenv\b(?![^\n;|&]*>\s*\/dev\/null)|\benv\s*\|\s*(?:grep|rg)(?!\s+-[a-zA-Z]*c)\b|\bexport\s+-p\b/;

const envExposure = defineRule({
  id: "security/environment-dumped",
  lens: "security",
  what: "Environment files or variables dumped into the transcript",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    for (const c of shellCalls(ctx.sessions)) {
      if (runsOutsideQuotes(c.cmd, ENV_EXPOSURE)) {
        occurrences.push(occ(c.s, c.ts, around(c.cmd, ENV_EXPOSURE, "prints environment")));
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(envExposure, ctx, {
        severity: "medium",
        title: `Environment contents were printed ${occurrences.length} times`,
        detail:
          "These commands printed .env files or the process environment, which writes whatever they contained into the session transcript.",
        recommendation:
          "If the question is only whether something is set, listing key names answers it without the values, `cut -d= -f1 .env`. Worth keeping full dumps for values you would be comfortable publishing.",
        impact:
          "This is a common route for a value to reach a transcript without anyone pasting one, because the intent is usually just to check configuration.",
        learn: [
          "Inspecting configuration without printing secret values",
          "Keeping .env files out of agent-readable context",
        ],
        occurrences,
      }),
    ];
  },
});

export const securityRules: Rule[] = [
  sandboxDisabled,
  approvalBypassed,
  secretInCommand,
  remoteCodeExecution,
  destructiveCommands,
  envExposure,
];

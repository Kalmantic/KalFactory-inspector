/**
 * Security observations about the code that was written.
 *
 * security.ts watches what an agent *ran*, sandboxes, approvals, commands.
 * This file watches what an agent *wrote*: keys landing in source, transport
 * checks switched off, secrets reaching logs. Different evidence, different
 * failure mode, so a separate file.
 *
 * The same stance applies: we are not security experts. Every rule reports
 * something that appeared in an edit and explains the mechanism. Whether it
 * mattered depends on the code around it, which we do not read.
 */

import type { Finding, Session } from "../domain/index.js";
import { findSecrets } from "../shared/redact.js";
import type { Rule, RuleContext } from "../application/registry.js";
import { buildFinding, defineRule, plural, type Occurrence } from "./support.js";

const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "apply_patch"]);

/**
 * Files that are supposed to contain credential-shaped strings.
 *
 * A secret-detection test needs fake secrets in it, and flagging those is the
 * fastest way to teach someone the rule is noise. Applied only to the
 * secret-in-source rule, a test file disabling TLS still counts.
 */
const FIXTURE_PATH =
  /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|mocks?|examples?|samples?|testdata)\/|\.(?:test|spec)\.[a-z]+$|\.(?:example|sample|template|dist)$/i;

/** Text an agent wrote into a file, with the file it went into. */
function writtenText(
  sessions: Session[],
): Array<{ s: Session; ts: number; path: string; text: string }> {
  const out = [];
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.k !== "tool_call" || !EDIT_TOOLS.has(e.tool)) continue;
      const input = e.input;
      const text = [input["content"], input["new_string"], input["patch"]]
        .filter((v): v is string => typeof v === "string")
        .join("\n");
      if (!text) continue;
      const path = typeof input["file_path"] === "string" ? input["file_path"] : e.arg;
      out.push({ s, ts: e.ts, path, text });
    }
  }
  return out;
}

/** Centre the snippet on the match so the reader can judge it. */
function around(text: string, index: number, label: string): string {
  const window = text.slice(Math.max(0, index - 40), index + 110).replace(/\s+/g, " ");
  return `${label}: ${index > 40 ? "…" : ""}${window}`;
}

function firstMatch(text: string, re: RegExp): number | null {
  const scanner = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  const m = scanner.exec(text);
  return m ? m.index : null;
}

// ---------------------------------------------------------------------------

const secretInSource = defineRule({
  id: "security/secret-written-to-source",
  lens: "security",
  what: "Credential-shaped values written into source files",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const files = new Set<string>();

    for (const w of writtenText(ctx.sessions)) {
      if (FIXTURE_PATH.test(w.path)) continue;
      const hits = findSecrets(w.text);
      if (hits.length === 0) continue;
      const hit = hits[0];
      files.add(w.path);
      occurrences.push({
        ts: w.ts,
        sessionId: w.s.id,
        project: w.s.project,
        snippet: around(w.text, hit?.at ?? 0, `${hit?.kind ?? "secret"} in ${w.path}`),
      });
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(secretInSource, ctx, {
        severity: "high",
        title: `${plural(occurrences.length, "credential")} written into source files`,
        detail: `An agent wrote credential-shaped values directly into ${plural(files.size, "file")}. Unlike a value pasted into a prompt, this one persists in the codebase and will be committed unless someone catches it.`,
        recommendation:
          "Worth checking whether these are live or placeholders. A hardcoded value moves to an environment variable read at runtime; the file then references a name rather than a secret. If any of these were committed, the git history keeps them even after the line is deleted.",
        impact:
          "This is the most durable way a secret escapes: it survives in the repository, in every clone, and in history after deletion. Agents produce it easily because a working literal is the shortest path to code that runs.",
        learn: [
          "Loading configuration from the environment instead of literals",
          "Purging a secret from git history after it has been committed",
          "Pre-commit secret scanning",
        ],
        occurrences,
      }),
    ];
  },
});

const INSECURE_TRANSPORT: Array<{ re: RegExp; label: string }> = [
  { re: /\bcurl\b[^\n]*\s(?:-k|--insecure)\b/, label: "curl with certificate checks off" },
  { re: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/, label: "Node TLS verification disabled" },
  { re: /\bverify\s*=\s*False\b/, label: "Python requests with verify=False" },
  { re: /rejectUnauthorized\s*:\s*false/, label: "rejectUnauthorized: false" },
  { re: /\bssl\._create_unverified_context\b/, label: "unverified SSL context" },
  { re: /\bInsecureRequestWarning\b/, label: "suppressed TLS warnings" },
];

const insecureTransport = defineRule({
  id: "security/transport-checks-disabled",
  lens: "security",
  what: "TLS certificate verification switched off",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const labels = new Set<string>();

    const scan = (text: string, s: Session, ts: number, where: string): void => {
      for (const p of INSECURE_TRANSPORT) {
        const at = firstMatch(text, p.re);
        if (at === null) continue;
        labels.add(p.label);
        occurrences.push({
          ts,
          sessionId: s.id,
          project: s.project,
          snippet: around(text, at, `${p.label} (${where})`),
        });
        break;
      }
    };

    for (const w of writtenText(ctx.sessions)) scan(w.text, w.s, w.ts, "written");
    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k === "tool_call") scan(e.arg, s, e.ts, "command");
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(insecureTransport, ctx, {
        severity: "high",
        title: `TLS verification turned off ${plural(occurrences.length, "time")}`,
        detail: `Certificate checking was disabled (${[...labels].join(", ")}), so connections proceeded without confirming who was on the other end.`,
        recommendation:
          "This is usually added to get past a self-signed certificate in development and then never removed. Worth checking whether any of these reached code that runs outside your machine, adding the certificate to the trust store fixes the original problem without leaving the check off.",
        impact:
          "With verification off, a connection cannot distinguish the real endpoint from anything that intercepts it. The code keeps working either way, which is why this survives review: nothing fails.",
        learn: [
          "Trusting a self-signed certificate without disabling verification",
          "Keeping development-only workarounds out of shipped code",
        ],
        occurrences,
      }),
    ];
  },
});

const DANGEROUS_EXEC: Array<{ re: RegExp; label: string }> = [
  {
    re: /\beval\s*\(\s*[`'"]?\s*\$\{|\beval\s*\(\s*[a-z_$][\w$]*\s*\)/i,
    label: "eval on a variable",
  },
  { re: /\bexec\s*\(\s*[`"'][^`"']*\$\{/, label: "shell exec with interpolation" },
  { re: /child_process\.exec\s*\(\s*`[^`]*\$\{/, label: "child_process.exec with interpolation" },
  { re: /\bos\.system\s*\(\s*[f]?['"][^'"]*\{/, label: "os.system with f-string" },
  { re: /subprocess\.[a-z]+\([^)]*shell\s*=\s*True/, label: "subprocess with shell=True" },
  { re: /\bnew Function\s*\(/, label: "new Function()" },
];

const dangerousExec = defineRule({
  id: "security/dynamic-execution",
  lens: "security",
  what: "Code that builds a command or program from a variable",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    const labels = new Set<string>();

    for (const w of writtenText(ctx.sessions)) {
      for (const p of DANGEROUS_EXEC) {
        const at = firstMatch(w.text, p.re);
        if (at === null) continue;
        labels.add(p.label);
        occurrences.push({
          ts: w.ts,
          sessionId: w.s.id,
          project: w.s.project,
          snippet: around(w.text, at, `${p.label} in ${w.path}`),
        });
        break;
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(dangerousExec, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "place")} where code is built from a variable`,
        detail: `Written code constructs a command or program at runtime (${[...labels].join(", ")}), so what executes depends on whatever the variable holds.`,
        recommendation:
          "Where the value can only ever come from your own code, this is fine. Where it can come from a request, a filename, or an argument, passing arguments as an array rather than building a string removes the whole class, `execFile(cmd, [args])` instead of `exec(\`cmd ${x}\`)`.",
        impact:
          "The risk is entirely about where the interpolated value comes from, which is why it is worth a human look rather than a blanket rule. An agent writing this has no way to know which case it is in.",
        learn: [
          "Passing arguments as arrays instead of building shell strings",
          "Tracing where an interpolated value can originate",
        ],
        occurrences,
      }),
    ];
  },
});

const SECRET_LOGGING =
  /\b(?:console\.log|console\.error|print|println!|fmt\.Print[a-z]*|logger?\.(?:info|debug|warn|error))\s*\(\s*[^)]{0,60}\b(?:token|secret|password|passwd|api[_-]?key|credential|authorization)\b/i;

const secretLogged = defineRule({
  id: "security/secret-logged",
  lens: "security",
  what: "Secret-named values printed to logs",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];

    for (const w of writtenText(ctx.sessions)) {
      const at = firstMatch(w.text, SECRET_LOGGING);
      if (at === null) continue;
      occurrences.push({
        ts: w.ts,
        sessionId: w.s.id,
        project: w.s.project,
        snippet: around(w.text, at, `logged secret in ${w.path}`),
      });
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(secretLogged, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "log line")} may print a secret`,
        detail:
          "Written code logs a value whose name suggests a credential. Debug logging is the usual reason, and it usually outlives the debugging.",
        recommendation:
          "Logging that a value is present, its length, or a four-character prefix, answers the same debugging question without the value. Worth a look at whether any of these run in an environment whose logs are shipped somewhere.",
        impact:
          "Logs travel: to aggregators, to error trackers, to support tickets, to anyone with read access. A secret in a log has a far wider audience than one in a file, and it is rarely rotated because nobody notices.",
        learn: [
          "Redacting secrets at the logging boundary",
          "Debugging credential problems without printing values",
        ],
        occurrences,
      }),
    ];
  },
});

const WILDCARD_CORS =
  /Access-Control-Allow-Origin["'\s:]*[*]|cors\s*\(\s*\{[^}]*origin\s*:\s*["']\*["']|origin\s*:\s*true\b/i;

const wildcardCors = defineRule({
  id: "security/permissive-cors",
  lens: "security",
  what: "Cross-origin access opened to any site",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];

    for (const w of writtenText(ctx.sessions)) {
      const at = firstMatch(w.text, WILDCARD_CORS);
      if (at === null) continue;
      occurrences.push({
        ts: w.ts,
        sessionId: w.s.id,
        project: w.s.project,
        snippet: around(w.text, at, `wildcard CORS in ${w.path}`),
      });
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(wildcardCors, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "endpoint")} opened to any origin`,
        detail:
          "Written code allows cross-origin requests from any site. This is the standard fix an agent reaches for when a browser blocks a request during development.",
        recommendation:
          "On a public read-only API this may be exactly right. On anything that reads a cookie or a session, listing the origins you actually serve is the difference between an open door and a door with a list.",
        impact:
          "A wildcard origin removes the browser check that stops another site making authenticated requests as your user. It is invisible in testing because the only party it inconveniences is an attacker.",
        learn: [
          "When a wildcard origin is safe and when it is not",
          "Configuring an allowlist of origins for credentialed requests",
        ],
        occurrences,
      }),
    ];
  },
});

const SUDO_RE = /^\s*sudo\s+(?!-n\s+true\b)/m;

const sudoUsage = defineRule({
  id: "security/elevated-commands",
  lens: "security",
  what: "Agent commands run with elevated privileges",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];

    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k !== "tool_call") continue;
        const at = firstMatch(e.arg, SUDO_RE);
        if (at === null) continue;
        occurrences.push({
          ts: e.ts,
          sessionId: s.id,
          project: s.project,
          snippet: around(e.arg, at, "elevated"),
        });
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(sudoUsage, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "command")} run with sudo`,
        detail:
          "Agent sessions executed commands with root privileges, which puts them outside whatever limits the rest of the session was operating under.",
        recommendation:
          "Most of these are installs that a user-level package manager or a version manager can do without elevation. Where root is genuinely needed, running that one step yourself keeps the agent inside its bounds.",
        impact:
          "Elevation is the one thing a sandbox cannot contain. A mistake made as root reaches system files, other users, and anything the sandbox was there to protect.",
        learn: [
          "User-level package installation without root",
          "Which operations genuinely need elevation",
        ],
        occurrences,
      }),
    ];
  },
});

const COMMIT_SECRETS =
  /\bgit\s+add\b[^\n]*(?:\.env|\.pem|id_rsa|credentials|\.p12|secrets?\.(?:ya?ml|json))|\bgit\s+add\s+(?:-A|--all|\.)\s*$/m;

const committingSecrets = defineRule({
  id: "security/staging-secret-files",
  lens: "security",
  what: "Credential files staged for commit",
  run(ctx: RuleContext): Finding[] {
    const occurrences: Occurrence[] = [];
    let blanketAdds = 0;

    for (const s of ctx.sessions) {
      for (const e of s.events) {
        if (e.k !== "tool_call") continue;
        const at = firstMatch(e.arg, COMMIT_SECRETS);
        if (at === null) continue;
        if (/git\s+add\s+(?:-A|--all|\.)\s*$/m.test(e.arg)) blanketAdds++;
        occurrences.push({
          ts: e.ts,
          sessionId: s.id,
          project: s.project,
          snippet: around(e.arg, at, "staged"),
        });
      }
    }
    if (occurrences.length === 0) return [];

    return [
      buildFinding(committingSecrets, ctx, {
        severity: "medium",
        title: `${plural(occurrences.length, "commit")} staged files without naming them`,
        detail: `Commands staged credential-shaped files or used a blanket \`git add\` (${blanketAdds} of them), which commits whatever happens to be untracked at that moment.`,
        recommendation:
          "A blanket add is fine when the ignore file is right and risky when it is not, and an agent cannot tell which repo it is in. Naming the files, or checking `git status` first, makes the difference visible before the commit rather than after.",
        impact:
          "The failure is silent and permanent: the file is in history from that moment, and deleting it later does not remove it from any clone that already exists.",
        learn: [
          "Staging by name instead of blanket adds",
          "Verifying ignore coverage before the first commit",
        ],
        occurrences,
      }),
    ];
  },
});

export const securityCodeRules: Rule[] = [
  secretInSource,
  insecureTransport,
  dangerousExec,
  secretLogged,
  wildcardCors,
  sudoUsage,
  committingSecrets,
];

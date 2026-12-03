/**
 * Redaction is load-bearing, not cosmetic.
 *
 * Nothing reaches an intelligence adapter or a report without passing through
 * here, and these same rules are what make output safe to paste into a ticket.
 */

import { homedir } from "node:os";

export interface SecretHit {
  kind: string;
  at: number;
}

const SECRET_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp }> = [
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { kind: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9]{20,}/g },
  { kind: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g },
  { kind: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { kind: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "gitlab-token", re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { kind: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: "stripe-key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/g },
  { kind: "huggingface-token", re: /\bhf_[A-Za-z0-9]{30,}/g },
  {
    kind: "private-key",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  },
  { kind: "bearer-token", re: /\bBearer\s+[A-Za-z0-9._-]{20,}/gi },
  {
    kind: "assigned-secret",
    re: /\b[A-Za-z0-9_-]*(?:secret|token|passwd|password|api[_-]?key|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_-]*\s*[:=]\s*["']?([A-Za-z0-9/+_.-]{12,})["']?/gi,
  },
];

/**
 * Values that match a secret shape but are placeholders, not credentials.
 * Without this the security lens cries wolf on every example in a README.
 */
const PLACEHOLDER =
  /^(?:x{3,}|\.{3,}|<[^>]*>|\$\{?[A-Z_]+\}?|your[_-]?|example|sample|dummy|placeholder|redacted|changeme|test|fake|null|none|true|false|undefined)/i;

/**
 * Code that *reads* a secret rather than containing one.
 * `apiKey: process.env.ANTHROPIC_API_KEY` is correct practice, not a leak, and
 * flagging it trains people to ignore the tool.
 */
const INDIRECTION =
  /^(?:process\.env|import\.meta|os\.environ|ENV|Deno\.env|System\.getenv|config\.|settings\.|self\.|this\.|\$\{)/i;

function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * A generic `key = value` match only counts as a credential when the value
 * actually looks like one: long, mixed alphabet, and high entropy. Prefixed
 * patterns (sk-, ghp_, AKIA…) are self-identifying and skip this test.
 */
function looksLikeCredential(value: string): boolean {
  if (value.length < 16) return false;
  if (INDIRECTION.test(value)) return false;
  if (!/[0-9]/.test(value) || !/[A-Za-z]/.test(value)) return false;
  // Dotted or slashed identifiers are module paths and config keys, not keys.
  if (/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+){2,}$/.test(value)) return false;
  if (new Set(value).size < 10) return false;
  return shannonEntropy(value) >= 3.2;
}

/** camelCase / PascalCase identifiers: `secretGeneratorValue1`, not a key. */
const IDENTIFIER_SHAPED = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const CASED_WORD = /^[a-z]+(?:[A-Z][a-z0-9]*)+$|^[A-Z][a-z]+(?:[A-Z][a-z0-9]*)+$/;

function isRealHit(kind: string, value: string, after: string): boolean {
  if (PLACEHOLDER.test(value)) return false;

  // Only the generic assignment pattern needs these gates; the rest carry a
  // vendor prefix that is already unambiguous.
  if (kind !== "assigned-secret") return true;

  // `const secret = randomToken()` assigns the result of a call, not a literal.
  if (after === "(" || after === ".") return false;

  // A code identifier is a variable name. Only accept one if it is long and
  // random enough to be an actual key rather than a symbol.
  if (IDENTIFIER_SHAPED.test(value)) {
    if (CASED_WORD.test(value) && value.length < 32) return false;
    if (value.length < 24) return false;
  }

  return looksLikeCredential(value);
}

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const value = m[1] ?? m[0];
      const end = m.index + m[0].length;
      if (isRealHit(kind, value, text[end] ?? "")) {
        hits.push({ kind, at: m.index });
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return hits;
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (...rest: unknown[]) => {
      const match = rest[0] as string;
      const captured = typeof rest[1] === "string" ? rest[1] : undefined;
      const offset = rest[rest.length - 2] as number;
      const whole = rest[rest.length - 1] as string;

      if (kind === "assigned-secret" && captured !== undefined) {
        const after = whole[offset + match.length] ?? "";
        if (!isRealHit(kind, captured, after)) return match;
        return match.replace(captured, `<${kind}:redacted>`);
      }
      return `<${kind}:redacted>`;
    });
  }
  return out;
}

const HOME = homedir();

/** Collapse the home directory to `~`. Always applied to displayed text. */
export function shortenPaths(text: string): string {
  return HOME ? text.split(HOME).join("~") : text;
}

/**
 * Remove filesystem paths entirely. Directory names leak product and client
 * names, one of the documented problems with uploading transcripts wholesale.
 */
export function stripPaths(text: string): string {
  return text
    .replace(/(?:~|\/[A-Za-z0-9._-]+)(?:\/[A-Za-z0-9._-]+){2,}/g, "<path>")
    .replace(
      /\b[A-Za-z0-9._-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|c|h|cpp|cs|swift|kt|sql|ya?ml|json|toml|env|md)\b/g,
      "<file>",
    );
}

/**
 * Reduce a shell command to its *shape*: program plus flags, operands removed.
 * `git push --force origin main` becomes `git push --force`.
 */
export function commandShape(cmd: string): string {
  const firstLine = (cmd.trim().split("\n")[0] ?? "").trim();
  const tokens = firstLine.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let seenProgram = false;

  for (const t of tokens) {
    if (t.startsWith("-")) {
      out.push(t.split("=")[0] ?? t);
      continue;
    }
    if (!seenProgram) {
      // Strip any leading path so /usr/local/bin/node reads as node.
      out.push(t.split("/").pop() || t);
      seenProgram = true;
      continue;
    }
    if (out.length < 3 && /^[a-z][a-z0-9:_-]*$/i.test(t)) out.push(t);
  }
  return out.join(" ").slice(0, 80);
}

/** Full pipeline for text bound for an intelligence adapter. */
export function redactForCapsule(text: string): string {
  return stripPaths(shortenPaths(redactSecrets(text)));
}

export function clamp(text: string, n: number): string {
  return text.length <= n ? text : `${text.slice(0, n)}…[+${text.length - n}]`;
}

/** One-line, redacted, length-capped snippet for evidence. */
export function snippet(text: string, n = 140): string {
  const oneLine = redactSecrets(shortenPaths(text)).replace(/\s+/g, " ").trim();
  return clamp(oneLine, n);
}

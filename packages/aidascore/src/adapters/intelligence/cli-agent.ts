import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Guidance } from "../../domain/index.js";
import type { Availability, CompletionRequest, IntelligenceAdapter } from "../../ports/index.js";
import { SELF_MARKER } from "./marker.js";

interface CliSpec {
  id: string;
  label: string;
  bin: string;
  versionArgs: string[];
  /**
   * Build argv. Adapters must invoke at minimum authority: no tools, no
   * write access. We only need text in and JSON out.
   */
  args(input: { system: string; prompt: string; schemaFile: string }): string[];
  /** Pull the model's final text out of whatever the CLI printed. */
  extract(stdout: string): string;
}

/** Balanced-brace scan; CLIs often wrap JSON in prose or a fenced block. */
function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const CLAUDE: CliSpec = {
  id: "claude",
  label: "Claude Code CLI",
  bin: "claude",
  versionArgs: ["--version"],
  args: ({ system, prompt }) => [
    "--print",
    "--output-format",
    "json",
    // No tools: this call must not be able to touch the code it is analysing.
    "--allowedTools",
    "",
    "--append-system-prompt",
    system,
    prompt,
  ],
  extract(stdout) {
    try {
      const envelope = JSON.parse(stdout) as Record<string, unknown>;
      if (typeof envelope["result"] === "string") return envelope["result"];
    } catch {
      // Not the JSON envelope; fall through to the raw text.
    }
    return stdout;
  },
};

const CODEX: CliSpec = {
  id: "codex",
  label: "Codex CLI",
  bin: "codex",
  versionArgs: ["--version"],
  args: ({ system, prompt, schemaFile }) => [
    "exec",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--output-schema",
    schemaFile,
    "--json",
    `${system}\n\n${prompt}`,
  ],
  extract(stdout) {
    // `codex exec --json` emits JSONL; the answer is in the last agent message.
    let best = "";
    for (const line of stdout.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      try {
        const rec = JSON.parse(t) as Record<string, unknown>;
        const payload = (rec["payload"] ?? rec) as Record<string, unknown>;
        const type = String(payload["type"] ?? "");
        if (type === "agent_message" || type === "message") {
          const content = payload["message"] ?? payload["content"] ?? payload["text"];
          if (typeof content === "string") best = content;
        }
      } catch {
        // Non-JSON progress line.
      }
    }
    return best || stdout;
  },
};

export const CLI_SPECS: Record<string, CliSpec> = { claude: CLAUDE, codex: CODEX };

export class CliAgentAdapter implements IntelligenceAdapter {
  readonly id: string;
  readonly label: string;
  #spec: CliSpec;

  constructor(spec: CliSpec) {
    this.#spec = spec;
    this.id = spec.id;
    this.label = spec.label;
  }

  async detect(): Promise<Availability> {
    return new Promise((resolve) => {
      execFile(this.#spec.bin, this.#spec.versionArgs, { timeout: 15_000 }, (err, stdout) => {
        if (err) {
          resolve({
            available: false,
            version: null,
            reason: `\`${this.#spec.bin}\` not runnable on PATH`,
          });
          return;
        }
        resolve({
          available: true,
          version: stdout.trim().split("\n")[0] ?? null,
          reason: null,
        });
      });
    });
  }

  async complete(req: CompletionRequest): Promise<Guidance> {
    // Run from a scratch directory so the CLI does not pick up the analysed
    // repo's context, and so any transcript it writes is clearly not project work.
    const dir = await mkdtemp(join(tmpdir(), "aidascore-"));
    const schemaFile = join(dir, "schema.json");

    try {
      await writeFile(schemaFile, JSON.stringify(req.schema), "utf8");

      const prompt = [
        "Here is the evidence capsule. Interpret it.",
        "",
        "```json",
        JSON.stringify(req.capsule, null, 2),
        "```",
        "",
        "Return a JSON object matching this schema exactly:",
        "```json",
        JSON.stringify(req.schema),
        "```",
      ].join("\n");

      const stdout = await this.#run(
        this.#spec.args({ system: req.system, prompt, schemaFile }),
        dir,
        req.timeoutMs,
      );

      const text = this.#spec.extract(stdout);
      const json = extractJsonObject(text);
      if (!json) {
        throw new Error(`${this.label} returned no JSON object`);
      }

      const parsed = JSON.parse(json) as Partial<Guidance>;
      return {
        producedBy: `${this.label}${SELF_MARKER ? "" : ""}`,
        summary: typeof parsed.summary === "string" ? parsed.summary : "",
        priorities: Array.isArray(parsed.priorities) ? parsed.priorities : [],
        curriculum: Array.isArray(parsed.curriculum) ? parsed.curriculum : [],
      };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  #run(args: string[], cwd: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        this.#spec.bin,
        args,
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
          // Inherit auth from the user's existing CLI login. No key is read here.
          env: process.env,
        },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(`${this.label} failed: ${stderr.trim() || err.message}`));
            return;
          }
          resolve(stdout);
        },
      );
    });
  }
}

export function claudeIntelligence(): CliAgentAdapter {
  return new CliAgentAdapter(CLAUDE);
}

export function codexIntelligence(): CliAgentAdapter {
  return new CliAgentAdapter(CODEX);
}

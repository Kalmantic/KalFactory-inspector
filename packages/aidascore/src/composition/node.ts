/**
 * The only production composition root (V3 §13).
 *
 * Concrete adapters are selected here and nowhere else, so swapping any one of
 * them requires no change in application, domain, or rule code.
 */

import { ClaudeTranscriptAdapter } from "../adapters/transcripts/claude.js";
import { CodexTranscriptAdapter } from "../adapters/transcripts/codex.js";
import { CursorTranscriptAdapter } from "../adapters/transcripts/cursor.js";
import { FsRepoScanner } from "../adapters/repo/fs-repo-scanner.js";
import { GitCliReader } from "../adapters/repo/git-reader.js";
import { claudeIntelligence, codexIntelligence } from "../adapters/intelligence/cli-agent.js";
import type { AnalysisDependencies, Logger } from "../ports/index.js";

export interface CompositionOptions {
  verbose?: boolean;
  quiet?: boolean;
}

function createLogger(opts: CompositionOptions): Logger {
  return {
    debug(msg) {
      if (opts.verbose) process.stderr.write(`  ${msg}\n`);
    },
    warn(msg) {
      if (!opts.quiet) process.stderr.write(`  ! ${msg}\n`);
    },
    progress(msg) {
      if (!opts.quiet) process.stderr.write(`  … ${msg}\n`);
    },
  };
}

export function createDependencies(opts: CompositionOptions = {}): AnalysisDependencies {
  return {
    transcripts: [
      new ClaudeTranscriptAdapter(),
      new CodexTranscriptAdapter(),
      new CursorTranscriptAdapter(),
    ],
    repo: new FsRepoScanner(),
    git: new GitCliReader(),
    intelligence: [claudeIntelligence(), codexIntelligence()],
    index: null,
    clock: { now: () => Date.now() },
    logger: createLogger(opts),
  };
}

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { GitFacts, GitReader } from "../../ports/index.js";

const run = promisify(execFile);

/**
 * Reads commit *counts* only.
 *
 * Commit messages, diffs, author identities, and file paths are deliberately
 * not collected: they are the fields whose upload made comparable tools
 * untrustworthy, and no rule here needs them.
 *
 * Correlation is reported in aggregate. Nothing claims a given session caused
 * a given commit, parallel sessions, worktrees, squashes, and delayed commits
 * all break that inference.
 */
export class GitCliReader implements GitReader {
  async facts(root: string, from: number, to: number): Promise<GitFacts> {
    const empty: GitFacts = {
      isRepo: false,
      commitsInWindow: 0,
      filesTouched: 0,
      revertedCommits: 0,
    };

    try {
      await run("git", ["-C", root, "rev-parse", "--git-dir"], { timeout: 5000 });
    } catch {
      return empty;
    }

    const since = new Date(from).toISOString();
    const until = new Date(to).toISOString();

    try {
      const { stdout } = await run(
        "git",
        [
          "-C",
          root,
          "log",
          `--since=${since}`,
          `--until=${until}`,
          "--pretty=format:%H",
          "--name-only",
        ],
        { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 },
      );

      const commits = new Set<string>();
      const files = new Set<string>();
      for (const line of stdout.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        if (/^[0-9a-f]{40}$/.test(t)) commits.add(t);
        else files.add(t);
      }

      // Reverts are counted by subject prefix only; the message is not retained.
      let revertedCommits = 0;
      try {
        const { stdout: reverts } = await run(
          "git",
          [
            "-C",
            root,
            "log",
            `--since=${since}`,
            `--until=${until}`,
            "--grep=^Revert",
            "--pretty=format:%H",
          ],
          { timeout: 10_000 },
        );
        revertedCommits = reverts.split("\n").filter((l) => l.trim()).length;
      } catch {
        // Optional signal.
      }

      return {
        isRepo: true,
        commitsInWindow: commits.size,
        filesTouched: files.size,
        revertedCommits,
      };
    } catch {
      return { ...empty, isRepo: true };
    }
  }
}

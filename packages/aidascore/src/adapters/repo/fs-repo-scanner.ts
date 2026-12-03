import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import type { RepoFile, RepoProfile } from "../../domain/index.js";
import type { RepoScanner } from "../../ports/index.js";

/** Directories that are build output, dependencies, or vendored code. */
const ARTIFACT_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  "target",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
  ".turbo",
  ".cache",
  "Pods",
  "DerivedData",
  ".gradle",
  "bin",
  "obj",
  ".parcel-cache",
]);

/** Never descend into these; they are noise in every repository. */
const ALWAYS_PRUNE = new Set([".git", ".hg", ".svn", "node_modules"]);

const TEXT_EXT = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "go",
  "rs",
  "java",
  "rb",
  "php",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "swift",
  "kt",
  "scala",
  "sh",
  "bash",
  "zsh",
  "sql",
  "html",
  "css",
  "scss",
  "vue",
  "svelte",
  "md",
  "mdx",
  "json",
  "yaml",
  "yml",
  "toml",
  "proto",
  "graphql",
  "tf",
]);

const AGENT_CONTEXT_FILES = [
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".github/copilot-instructions.md",
  ".cursor/rules",
];

const RISKY_FILES =
  /^(?:\.env(?:\..+)?|.*\.pem|.*\.p12|.*\.pfx|id_rsa|id_ed25519|credentials(?:\.json)?|secrets?\.(?:ya?ml|json))$/i;

const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec)\//i;
const TEST_FILE_RE = /\.(?:test|spec)\.[a-z]+$|^test_.*\.py$|_test\.go$/i;

const LOCKFILES = [
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "poetry.lock",
  "Cargo.lock",
  "go.sum",
  "Gemfile.lock",
  "uv.lock",
];

/**
 * Machine-authored files. They are legitimately huge and no agent edits them,
 * so counting them as "oversized" buries the files that actually cost context.
 */
const GENERATED_FILE =
  /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|poetry\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|uv\.lock)$|\.min\.(?:js|css)$|\.generated\.[a-z]+$|\.pb\.go$|_pb2\.py$|\.d\.ts$/;

const MAX_LINE_COUNTED_BYTES = 2_000_000;
/** Bounds worst-case scan time on a very large tree. */
const MAX_FILES = 40_000;

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

async function readJsonIfPresent(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

interface Walked {
  files: RepoFile[];
  artifactDirs: Set<string>;
  riskyFiles: string[];
  dirCounts: Map<string, number>;
  maxDepth: number;
  truncated: boolean;
}

async function walk(root: string): Promise<Walked> {
  const out: Walked = {
    files: [],
    artifactDirs: new Set(),
    riskyFiles: [],
    dirCounts: new Map(),
    maxDepth: 0,
    truncated: false,
  };

  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    if (out.files.length >= MAX_FILES) {
      out.truncated = true;
      break;
    }

    let entries;
    try {
      entries = await readdir(next.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = join(next.dir, entry.name);

      if (entry.isDirectory()) {
        if (ALWAYS_PRUNE.has(entry.name)) {
          if (entry.name === "node_modules") out.artifactDirs.add(entry.name);
          continue;
        }
        if (ARTIFACT_DIRS.has(entry.name)) {
          out.artifactDirs.add(relative(root, full) || entry.name);
          continue;
        }
        out.maxDepth = Math.max(out.maxDepth, next.depth + 1);
        queue.push({ dir: full, depth: next.depth + 1 });
        continue;
      }

      if (!entry.isFile()) continue;

      const rel = relative(root, full);
      if (RISKY_FILES.test(entry.name)) out.riskyFiles.push(rel);

      const ext = extOf(entry.name);
      if (!TEXT_EXT.has(ext)) continue;

      let bytes = 0;
      let lines = 0;
      try {
        const s = await stat(full);
        bytes = s.size;
        if (bytes <= MAX_LINE_COUNTED_BYTES) {
          const content = await readFile(full, "utf8");
          // Count newlines without allocating an array of every line.
          for (let i = 0; i < content.length; i++) {
            if (content.charCodeAt(i) === 10) lines++;
          }
          if (content.length > 0 && !content.endsWith("\n")) lines++;
        }
      } catch {
        continue;
      }

      const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ".";
      out.dirCounts.set(dir, (out.dirCounts.get(dir) ?? 0) + 1);
      out.files.push({ path: rel, bytes, lines, ext, depth: next.depth + 1 });
    }
  }
  return out;
}

function scriptsFrom(pkg: Record<string, unknown> | null): Record<string, string> {
  if (!pkg) return {};
  const scripts = pkg["scripts"];
  if (!scripts || typeof scripts !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(scripts as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export class FsRepoScanner implements RepoScanner {
  async scan(root: string): Promise<RepoProfile | null> {
    if (!(await exists(root))) return null;

    const walked = await walk(root);
    const pkg = await readJsonIfPresent(join(root, "package.json"));
    const scripts = scriptsFrom(pkg);

    const named = (re: RegExp): string[] => Object.keys(scripts).filter((k) => re.test(k));

    const testCommands = named(/^(?:test|tests|spec|check)(?::|$)/);
    const buildCommands = named(/^(?:build|compile|typecheck|tsc)(?::|$)/);
    const lintCommands = named(/^(?:lint|format|fmt)(?::|$)/);

    // Non-JS ecosystems declare verification outside package.json.
    if (await exists(join(root, "Makefile"))) {
      try {
        const mk = await readFile(join(root, "Makefile"), "utf8");
        if (/^test:/m.test(mk)) testCommands.push("make test");
        if (/^build:/m.test(mk)) buildCommands.push("make build");
      } catch {
        // Unreadable Makefile is not fatal.
      }
    }
    if (await exists(join(root, "Cargo.toml"))) testCommands.push("cargo test");
    if (await exists(join(root, "go.mod"))) testCommands.push("go test ./...");
    if ((await exists(join(root, "pyproject.toml"))) || (await exists(join(root, "pytest.ini")))) {
      testCommands.push("pytest");
    }

    const testFileCount = walked.files.filter(
      (f) => TEST_PATH_RE.test(f.path) || TEST_FILE_RE.test(basename(f.path)),
    ).length;

    let ignoreText = "";
    try {
      ignoreText = await readFile(join(root, ".gitignore"), "utf8");
    } catch {
      // No ignore file; handled below.
    }

    // Only report artifact directories the ignore file does not already cover.
    const vendoredPaths = [...walked.artifactDirs].filter((d) => {
      const name = basename(d);
      return !new RegExp(`(?:^|/)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?\\s*$`, "m").test(
        ignoreText,
      );
    });

    const riskyTrackedFiles = walked.riskyFiles.filter((f) => {
      const name = basename(f);
      return !ignoreText.split("\n").some((l) => {
        const p = l.trim();
        return (
          p !== "" && !p.startsWith("#") && (name === p || name.startsWith(p.replace(/\*/g, "")))
        );
      });
    });

    const agentContextFiles: string[] = [];
    for (const f of AGENT_CONTEXT_FILES) {
      if (await exists(join(root, f))) agentContextFiles.push(f);
    }

    const packageManifests: string[] = [];
    for (const m of [
      "package.json",
      "pyproject.toml",
      "Cargo.toml",
      "go.mod",
      "pom.xml",
      "build.gradle",
    ]) {
      if (await exists(join(root, m))) packageManifests.push(m);
    }

    let hasLockfile = false;
    for (const l of LOCKFILES) {
      if (await exists(join(root, l))) {
        hasLockfile = true;
        break;
      }
    }

    const byExtension: Record<string, { files: number; lines: number }> = {};
    let totalBytes = 0;
    let totalLines = 0;
    for (const f of walked.files) {
      totalBytes += f.bytes;
      totalLines += f.lines;
      const slot = byExtension[f.ext] ?? { files: 0, lines: 0 };
      slot.files++;
      slot.lines += f.lines;
      byExtension[f.ext] = slot;
    }

    const hotDirectories = [...walked.dirCounts.entries()]
      .map(([dir, files]) => ({ dir, files }))
      .sort((a, b) => b.files - a.files)
      .slice(0, 10);

    const hasReadme =
      (await exists(join(root, "README.md"))) ||
      (await exists(join(root, "README"))) ||
      (await exists(join(root, "readme.md")));

    return {
      root,
      name: basename(root),
      isGitRepo: await exists(join(root, ".git")),
      fileCount: walked.files.length,
      totalBytes,
      totalLines,
      maxDepth: walked.maxDepth,
      largestFiles: walked.files
        .filter((f) => !GENERATED_FILE.test(basename(f.path)))
        .sort((a, b) => b.lines - a.lines)
        .slice(0, 25),
      byExtension,
      hotDirectories,
      hasTests: testFileCount > 0,
      testFileCount,
      testCommands,
      buildCommands,
      lintCommands,
      hasReadme,
      hasLockfile,
      hasIgnoreFile: ignoreText.length > 0,
      agentContextFiles,
      packageManifests,
      vendoredPaths,
      riskyTrackedFiles,
    };
  }
}

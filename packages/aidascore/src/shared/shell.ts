/**
 * Shell-aware matching.
 *
 * Commands routinely carry prose in quoted arguments, commit messages, agent
 * instructions, `echo` text. A pattern found inside one of those is being
 * *mentioned*, not executed, and treating the two the same produces exactly
 * the kind of false alarm that teaches people to ignore a tool.
 */

/**
 * Byte ranges holding heredoc bodies.
 *
 * A heredoc is the other way arbitrary text rides inside a command, script
 * bodies, SQL, patch payloads. Quote tracking cannot see them, and a heredoc
 * containing `curl … | sh` is a script being *written*, not run.
 */
function heredocSpans(cmd: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const opener = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g;

  let m: RegExpExecArray | null;
  while ((m = opener.exec(cmd)) !== null) {
    const marker = m[2];
    if (!marker) continue;

    const bodyStart = cmd.indexOf("\n", m.index);
    if (bodyStart === -1) break;

    const terminator = new RegExp(`^\\s*${marker}\\s*$`, "m");
    const rest = cmd.slice(bodyStart + 1);
    const hit = terminator.exec(rest);

    const bodyEnd = hit ? bodyStart + 1 + hit.index : cmd.length;
    spans.push([bodyStart, bodyEnd]);
    opener.lastIndex = bodyEnd;
  }
  return spans;
}

/**
 * True when the character at `index` is inert, inside a quoted string or a
 * heredoc body, and therefore data rather than an executed command.
 *
 * Quote tracking handles single and double quotes with backslash escaping,
 * which covers the shapes that appear in agent transcripts.
 */
export function insideQuotes(cmd: string, index: number): boolean {
  for (const [start, end] of heredocSpans(cmd)) {
    if (index >= start && index < end) return true;
  }

  let single = false;
  let double = false;

  for (let i = 0; i < index && i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "'" && !double) single = !single;
    else if (ch === '"' && !single) double = !double;
  }
  return single || double;
}

/**
 * Find the first match of `re` that is actually part of the command rather
 * than part of a quoted argument. Returns null when every match is quoted.
 */
export function matchOutsideQuotes(
  cmd: string,
  re: RegExp,
): { index: number; text: string } | null {
  // Clone with the global flag so every candidate can be examined.
  const scanner = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);

  let m: RegExpExecArray | null;
  while ((m = scanner.exec(cmd)) !== null) {
    if (!insideQuotes(cmd, m.index)) return { index: m.index, text: m[0] };
    if (m[0].length === 0) scanner.lastIndex++;
  }
  return null;
}

/** Convenience predicate for rules that only need a yes or no. */
export function runsOutsideQuotes(cmd: string, re: RegExp): boolean {
  return matchOutsideQuotes(cmd, re) !== null;
}

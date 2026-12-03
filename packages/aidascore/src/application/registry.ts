import type { Finding, LensId, RepoProfile, Scope, Session } from "../domain/index.js";
import type { GitFacts } from "../ports/index.js";

export interface RuleContext {
  sessions: Session[];
  repo: RepoProfile | null;
  git: GitFacts | null;
  scope: Scope;
  window: { from: number; to: number };
  now: number;
}

export interface Rule {
  id: string;
  lens: LensId;
  /** One-line description, shown by `aidascore rules`. */
  what: string;
  run(ctx: RuleContext): Finding[];
}

/**
 * Rules are registered, not hard-coded into a switch (V3 §6, §10.1). A host
 * embedding the library can add its own rules without forking the engine.
 */
const registry = new Map<string, Rule>();

export function registerRule(rule: Rule): void {
  if (registry.has(rule.id)) {
    throw new Error(`duplicate rule id: ${rule.id}`);
  }
  registry.set(rule.id, rule);
}

export function registerRules(rules: Rule[]): void {
  for (const r of rules) registerRule(r);
}

export function allRules(): Rule[] {
  return [...registry.values()];
}

export function rulesForLenses(lenses: LensId[] | null): Rule[] {
  const rules = allRules();
  if (!lenses || lenses.length === 0) return rules;
  const wanted = new Set(lenses);
  return rules.filter((r) => wanted.has(r.lens));
}

/** Test seam. Not used in production paths. */
export function clearRules(): void {
  registry.clear();
}

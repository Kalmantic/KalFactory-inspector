import { registerRules } from "../application/registry.js";
import { effectivenessRules } from "./effectiveness.js";
import { practiceRules } from "./practices.js";
import { repoRules } from "./repo.js";
import { securityRules } from "./security.js";
import { securityCodeRules } from "./security-code.js";

export { securityRules } from "./security.js";
export { securityCodeRules } from "./security-code.js";
export { practiceRules } from "./practices.js";
export { effectivenessRules } from "./effectiveness.js";
export { repoRules } from "./repo.js";
export * from "./support.js";

let installed = false;

/**
 * Install the built-in rule set. Idempotent so a host that imports the library
 * more than once does not trip the duplicate-id guard.
 */
export function installBuiltinRules(): void {
  if (installed) return;
  installed = true;
  registerRules([
    ...securityRules,
    ...securityCodeRules,
    ...practiceRules,
    ...effectivenessRules,
    ...repoRules,
  ]);
}

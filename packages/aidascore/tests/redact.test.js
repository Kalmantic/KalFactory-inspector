import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { commandShape, findSecrets, redactSecrets, stripPaths } from "../dist/shared/redact.js";

/**
 * Precision matters more than recall here. A security lens that flags ordinary
 * code trains people to ignore it, which is worse than not shipping the lens.
 */

const sampleAssignedValue = createHash("sha256")
  .update("synthetic redaction fixture")
  .digest("base64url");
const sampleBearer = ["sk", "live", "a1B2c3D4".repeat(3)].join("_");
const sampleGithub = ["ghp", "a1B2c3D4".repeat(5)].join("_");
const TRUE_POSITIVES = [
  [`curl -H "Authorization: Bearer ${sampleBearer}"`, "bearer token"],
  [`export EXAMPLE_API_KEY='${sampleAssignedValue}'`, "assigned key"],
  ["ANTHROPIC_API_KEY=sk-ant-api03-AbCdEf1234567890XyZ", "anthropic key"],
  ["aws configure set key AKIAIOSFODNN7EXAMPLE", "aws access key"],
  [`token: ${sampleGithub}`, "github token"],
];

const FALSE_POSITIVES = [
  ["const secret = generateSecretValue();", "function call, not a literal"],
  ["apiKey: process.env.ANTHROPIC_API_KEY", "env indirection is correct practice"],
  ['password: "changeme"', "placeholder"],
  ['api_key = "your-api-key-here"', "documentation placeholder"],
  ["const secret=randomTokenGenerator()", "call with no whitespace"],
  ["token: config.auth.serviceToken", "dotted config path"],
  ["ACCESS_KEY=${AWS_ACCESS_KEY}", "shell variable expansion"],
];

test("detects real credentials", () => {
  for (const [text, why] of TRUE_POSITIVES) {
    assert.ok(findSecrets(text).length > 0, `missed a real credential (${why}): ${text}`);
  }
});

test("does not flag credential-shaped code", () => {
  for (const [text, why] of FALSE_POSITIVES) {
    assert.equal(findSecrets(text).length, 0, `false positive (${why}): ${text}`);
  }
});

test("redaction removes the value but keeps the key name", () => {
  const out = redactSecrets(`export EXAMPLE_API_KEY='${sampleAssignedValue}'`);
  assert.ok(out.includes("EXAMPLE_API_KEY"), "key name should survive");
  assert.ok(!out.includes(sampleAssignedValue), "value must be gone");
  assert.ok(out.includes("redacted"));
});

test("command shape keeps program and flags, drops operands", () => {
  assert.equal(commandShape("git push --force origin main"), "git push --force");
  assert.equal(commandShape("npm run build --silent"), "npm run build --silent");
  assert.equal(
    commandShape("/usr/local/bin/node --experimental-x script.js"),
    "node --experimental-x",
  );
});

test("command shape drops inline flag values", () => {
  const shape = commandShape("curl --header=Authorization:secret https://example.com");
  assert.ok(!shape.includes("secret"), `operand leaked: ${shape}`);
});

test("stripPaths removes directory names", () => {
  const out = stripPaths("/Users/someone/work/AcmeClient/src/billing.ts");
  assert.ok(!out.includes("AcmeClient"), "client name must not survive");
  assert.ok(!out.includes("someone"), "username must not survive");
});

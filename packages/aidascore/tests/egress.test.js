import { test } from "node:test";
import assert from "node:assert/strict";

import { buildCapsule } from "../dist/application/capsule.js";
import { MODE_POLICY } from "../dist/application/modes.js";

/**
 * The egress contract test.
 *
 * This is the most important test in the suite. The product claim is that no
 * code, path, prompt, or secret can leave the machine, and this asserts that
 * structurally rather than by inspection: a report is stuffed with exactly the
 * sensitive material we promise never to send, and the capsule is checked for
 * any trace of it.
 */

const SENSITIVE = {
  homePath: "/Users/someone/work/AcmeClient",
  clientName: "AcmeClient",
  fileName: "billing-secrets.ts",
  secret: "sk-ant-api03-AbCdEf1234567890XyZ",
  promptText: "the acquisition closes on Tuesday, keep it quiet",
  commitMessage: "fix: patch the Contoso pricing exploit",
};

function reportWithSensitiveData() {
  return {
    schemaVersion: 1,
    mode: "deep",
    scope: { kind: "project", path: SENSITIVE.homePath },
    generatedAt: Date.now(),
    window: { from: Date.now() - 86_400_000, to: Date.now() },
    metrics: {
      sessions: 3,
      agents: { claude: 3 },
      projects: 1,
      totalDurationMs: 1000,
      userPrompts: 5,
      toolCalls: 10,
      toolErrors: 1,
      toolErrorRate: 0.1,
      denials: 0,
      interrupts: 0,
      apiErrors: 0,
      turnsPerIntervention: 5,
      automationIndex: 80,
      tokens: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cacheHitRate: 0.5 },
      topTools: [{ tool: "Bash", count: 4 }],
      hourHistogram: new Array(24).fill(0),
    },
    repo: {
      root: SENSITIVE.homePath,
      name: SENSITIVE.clientName,
      isGitRepo: true,
      fileCount: 10,
      totalBytes: 100,
      totalLines: 50,
      maxDepth: 3,
      largestFiles: [
        { path: `src/${SENSITIVE.fileName}`, bytes: 10, lines: 900, ext: "ts", depth: 2 },
      ],
      byExtension: { ts: { files: 10, lines: 50 } },
      hotDirectories: [{ dir: `src/${SENSITIVE.clientName}`, files: 9 }],
      hasTests: false,
      testFileCount: 0,
      testCommands: [],
      buildCommands: [],
      lintCommands: [],
      hasReadme: false,
      hasLockfile: false,
      hasIgnoreFile: false,
      agentContextFiles: [],
      packageManifests: ["package.json"],
      vendoredPaths: [`${SENSITIVE.clientName}/vendor`],
      riskyTrackedFiles: [`${SENSITIVE.clientName}/.env`],
    },
    findings: [
      {
        ruleId: "security/secret-exposed-to-agent",
        lens: "security",
        severity: "high",
        title: "credentials exposed",
        detail: `found in ${SENSITIVE.homePath}`,
        recommendation: `rotate ${SENSITIVE.secret}`,
        impact: SENSITIVE.commitMessage,
        learn: [SENSITIVE.promptText],
        cost: { occurrences: 1, sessions: 1, wastedMs: 0, wastedTokens: null },
        firstSeen: null,
        lastSeen: null,
        trend: "unknown",
        staleness: "active",
        disclaimer: null,
        evidence: [
          {
            sessionId: "abc",
            project: SENSITIVE.clientName,
            ts: Date.now(),
            snippet: `${SENSITIVE.secret} in ${SENSITIVE.homePath}/${SENSITIVE.fileName}`,
          },
        ],
      },
    ],
    guidance: null,
    warnings: [`could not read ${SENSITIVE.homePath}/x`],
  };
}

for (const mode of ["analysis", "deep"]) {
  test(`${mode} capsule leaks nothing sensitive`, () => {
    const capsule = buildCapsule(reportWithSensitiveData(), MODE_POLICY[mode]);
    const serialized = JSON.stringify(capsule);

    for (const [label, value] of Object.entries(SENSITIVE)) {
      assert.ok(!serialized.includes(value), `${mode} capsule leaked ${label}: ${value}`);
    }
  });
}

test("capsule keeps the signal it is supposed to carry", () => {
  const capsule = buildCapsule(reportWithSensitiveData(), MODE_POLICY.analysis);

  assert.equal(capsule.findings.length, 1, "rule findings must survive");
  assert.equal(capsule.findings[0].ruleId, "security/secret-exposed-to-agent");
  assert.equal(capsule.metrics.automationIndex, 80, "metrics must survive");
  assert.equal(capsule.repo.fileCount, 10, "repo shape must survive");
  assert.equal(capsule.repo.largestFileLines[0], 900, "file sizes must survive");
});

test("capsule carries no evidence snippets at all", () => {
  const capsule = buildCapsule(reportWithSensitiveData(), MODE_POLICY.deep);
  assert.equal(capsule.findings[0].evidence, undefined, "evidence must not be in the capsule");
  assert.equal(capsule.findings[0].detail, undefined, "free text must not be in the capsule");
});

test("light mode declares zero egress", () => {
  assert.equal(MODE_POLICY.light.intelligence, false);
  assert.equal(MODE_POLICY.light.requiresAccount, false);
  assert.match(MODE_POLICY.light.egress.join(" "), /Nothing/i);
});

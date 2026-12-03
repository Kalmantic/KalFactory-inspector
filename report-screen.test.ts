import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AnalysisReport } from "aidascore";
import { reportScope, screenReport } from "./report-screen.ts";

function report(): AnalysisReport {
  return {
    schemaVersion: 1,
    mode: "light",
    scope: { kind: "all", path: null },
    generatedAt: 1_700_000_000_000,
    window: { from: 1_699_000_000_000, to: 1_700_000_000_000 },
    metrics: {
      sessions: 4,
      agents: { claude: 4 },
      projects: 1,
      totalDurationMs: 1_000,
      medianSessionMs: 60_000,
      userPrompts: 2,
      toolCalls: 8,
      toolErrors: 0,
      toolErrorRate: 0,
      denials: 0,
      interrupts: 0,
      apiErrors: 0,
      turnsPerIntervention: 3,
      automationIndex: 70,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cacheHitRate: null },
      topTools: [{ tool: "Bash", count: 8 }],
      hourHistogram: new Array(24).fill(0),
    },
    repo: null,
    findings: [
      {
        ruleId: "practices/repeated-failure-loop",
        lens: "practices",
        severity: "high",
        title: "Stuck loop",
        detail: "The same command failed again.",
        recommendation: "Stop and restate the goal.",
        impact: "",
        learn: [],
        cost: { occurrences: 2, sessions: 1, wastedMs: 60_000, wastedTokens: null },
        firstSeen: null,
        lastSeen: null,
        trend: "unknown",
        staleness: "active",
        disclaimer: null,
        evidence: [
          {
            sessionId: "abc",
            project: "secret-project",
            ts: null,
            snippet: "secret transcript line",
          },
        ],
      },
    ],
    artifacts: [],
    strengths: [],
    style: [],
    funFacts: [],
    readiness: null,
    ownership: { delegated: [], retained: [] },
    modelStats: {
      models: [],
      totalTokens: 2,
      overTime: { keys: [], buckets: [] },
      toolsOverTime: { keys: [], buckets: [] },
    },
    tier: null,
    badges: [],
    archetype: null,
    failureModes: [],
    goal: {
      ruleId: "practices/repeated-failure-loop",
      headline: "Stop the loop",
      current: "2 loops",
      target: "0 loops",
      why: "Retries burn the window.",
      firstStep: "Restate the goal.",
      remeasureOn: 1_700_000_000_000,
      command: "aidascore",
    },
    curriculum: [],
    guidance: null,
    warnings: [],
  };
}

describe("reportScope", () => {
  it("uses every project until a repository path is set", () => {
    assert.deepEqual(reportScope(undefined), { kind: "all", path: null });
    assert.deepEqual(reportScope("  "), { kind: "all", path: null });
    assert.deepEqual(reportScope(" /repo/app "), { kind: "project", path: "/repo/app" });
  });
});

describe("screenReport", () => {
  it("renders the nine report pages and leaves transcript snippets out", () => {
    const screen = screenReport(report());
    assert.equal(screen.goal, "Stop the loop");
    assert.match(screen.html, /Your style/);
    assert.match(screen.html, /Owning it/);
    assert.equal(screen.html.includes("secret transcript line"), false);
    assert.equal(screen.html.includes("secret-project"), false);
  });
});

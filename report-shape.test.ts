import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toProfilerReport } from "./report-shape.ts";

describe("toProfilerReport", () => {
  it("keeps titles and costs and drops evidence", () => {
    const report = toProfilerReport({
      generatedAt: 10,
      metrics: { sessions: 3 },
      goal: { headline: "Stop the loop" },
      findings: [
        {
          ruleId: "stuck-loop",
          lens: "practices",
          severity: "high",
          title: "Stuck loop",
          recommendation: "Stop and restate the goal.",
          cost: { wastedMs: 12 * 60_000, occurrences: 4 },
          disclaimer: null,
          evidence: [{ text: "secret transcript" }],
        },
      ],
      warnings: [],
    });

    assert.equal(report.goal, "Stop the loop");
    assert.deepEqual(report.findings, [
      {
        ruleId: "stuck-loop",
        lens: "practices",
        severity: "high",
        title: "Stuck loop",
        recommendation: "Stop and restate the goal.",
        costLabel: "12 min, 4 times",
        disclaimer: null,
      },
    ]);
    assert.equal("evidence" in report.findings[0], false);
  });
});

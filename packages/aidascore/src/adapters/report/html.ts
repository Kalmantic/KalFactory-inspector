/**
 * The nine-page report.
 *
 * It opens with the three pages that are purely about you — style, stats, fun
 * facts — and only then asks for work. Each page answers one question and owns
 * its concepts outright, nothing appears on two pages. Strength thresholds invert the rule thresholds
 * upstream, so a metric is either something working or something to improve
 * and can never be both; security lives only on its own page; repo findings
 * only on readiness.
 *
 * Theme and series colours are in theme.ts, SVG in art.ts, charts in
 * charts.ts. This file is composition only.
 */

import type {
  AnalysisReport,
  Badge,
  Finding,
  FunFact,
  Metrics,
  FailureMode,
  ReadinessCheck,
  Strength,
  StyleTrait,
  Tier,
} from "../../domain/index.js";
import type { ReportWriter } from "../../ports/index.js";
import { MODE_POLICY, NEVER_SENT } from "../../application/modes.js";
import { REPORT_DISCLAIMERS } from "../../application/disclaimer.js";
import { TIERS } from "../../application/gamification.js";
import { GROUP_BLURB, GROUP_LABEL } from "../../application/failure-modes.js";
import { CSS } from "./theme.js";
import { ARCHETYPE_ART, BADGE_ART, TAB_ART, TAB_LINE, art } from "./art.js";
import { compact, esc, histogram, hue, stackedChart } from "./charts.js";

function hours(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

function date(ts: number | null): string {
  return ts ? new Date(ts).toISOString().slice(0, 10) : "n/a";
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const SEV_LABEL: Record<string, string> = {
  high: "worth attention",
  medium: "worth a look",
  low: "minor",
  info: "note",
};

/**
 * Reading order.
 *
 * The first three are about you and cost nothing to read: who you are at the
 * keyboard, the numbers behind it, and the odd facts. Only then does the report
 * ask anything of you, and it opens that half with the most expensive thing
 * first. Ids run in display order, so `p4` is always the fourth tab.
 */
const TABS: Array<[string, string]> = [
  ["p1", "Your style"],
  ["p2", "Stats"],
  ["p3", "Fun facts"],
  ["p4", "Holding it back"],
  ["p5", "Why agents fail"],
  ["p6", "What works"],
  ["p7", "Repo readiness"],
  ["p8", "Coding practices"],
  ["p9", "Owning it"],
];

// ---------------------------------------------------------------------------
// Fragments
// ---------------------------------------------------------------------------

/**
 * The mark that opens a tab.
 *
 * Emitted as a sibling carrying the same `pageN` class as the content, so it is
 * shown and hidden by the existing tab rule and no page function has to know it
 * exists.
 */
function tabHead(id: string, label: string): string {
  return `<div class="page ${id.replace("p", "page")} tabhead"><div class="th">
  <span class="th-mark">${TAB_ART[id] ?? ""}</span>
  <span><span class="th-t">${esc(label)}</span><span class="th-s">${esc(TAB_LINE[id] ?? "")}</span></span>
</div></div>`;
}

function tiles(items: Array<{ v: string; k: string }>): string {
  return `<div class="tiles">${items
    .map(
      (t) =>
        `<div class="tile"><div class="v">${esc(t.v)}</div><div class="k">${esc(t.k)}</div></div>`,
    )
    .join("")}</div>`;
}

function traitCard(t: StyleTrait): string {
  return `<div class="card"><h3>${esc(t.label)}</h3>
  <span class="bignum">${esc(t.stat)}</span>
  <p class="why">${esc(t.detail)}</p></div>`;
}

function strengthCard(s: Strength): string {
  return `<div class="card win"><h3><span class="badge win">working</span>${esc(s.title)}</h3>
  <span class="bignum">${esc(s.stat)}</span>
  <p class="why">${esc(s.detail)}</p></div>`;
}

function factCard(f: FunFact): string {
  return `<div class="card"><h3>${esc(f.headline)}</h3>
  <span class="bignum">${esc(f.stat)}</span>
  <p class="why">${esc(f.detail)}</p></div>`;
}

function checkRow(c: ReadinessCheck): string {
  return `<div class="check">
  <div class="mark ${c.pass ? "y" : "n"}">${c.pass ? "✓" : "×"}</div>
  <div class="body"><b>${esc(c.label)}</b><span>${esc(c.note)}</span></div></div>`;
}

function badgeTile(b: Badge): string {
  return `<div class="ach${b.earned ? "" : " locked"}">
  <div class="ico">${art(BADGE_ART, b.id)}</div>
  <b>${esc(b.label)}</b>
  <span>${esc(b.stat)}</span>
  <em>${esc(b.description)}</em></div>`;
}

function findingCard(f: Finding, rank: number, maxWaste: number): string {
  const cost: string[] = [`${f.cost.occurrences}×`];
  if (f.cost.sessions > 0) cost.push(plural(f.cost.sessions, "session"));
  if (f.cost.wastedMs > 0) cost.push(`~${hours(f.cost.wastedMs)} lost`);
  if (f.lastSeen) cost.push(`last seen ${date(f.lastSeen)}`);

  const bar =
    maxWaste > 0 && f.cost.wastedMs > 0
      ? `<div class="costbar"><i style="width:${Math.max(2, Math.round((f.cost.wastedMs / maxWaste) * 100))}%"></i></div>`
      : "";

  const evidence = f.evidence.length
    ? `<details><summary>Show ${plural(f.evidence.length, "example")}</summary>${f.evidence
        .map(
          (e) =>
            `<div class="ev"><b>${esc(e.project)}${e.ts ? ` · ${date(e.ts)}` : ""}</b>${esc(e.snippet)}</div>`,
        )
        .join("")}</details>`
    : "";

  return `<div class="card ${f.severity}">
  <h3><span class="rank">#${rank}</span><span class="badge ${f.severity}">${esc(SEV_LABEL[f.severity] ?? f.severity)}</span>${esc(f.title)}</h3>
  <div class="stat">${esc(cost.join(" · "))}</div>
  ${bar}
  <p>${esc(f.detail)}</p>
  ${f.disclaimer ? `<div class="note">${esc(f.disclaimer)}</div>` : ""}
  <p class="rec"><b>Try this</b> ${esc(f.recommendation)}</p>
  <p class="why">${esc(f.impact)}</p>
  ${evidence}</div>`;
}

/**
 * What to do, above the detail.
 *
 * The first sentence of a recommendation is the act. Voice: say the
 * constraint, then what opens it, so the page opens with the opening move.
 */
function actionList(findings: Finding[]): string {
  if (findings.length === 0) return "";
  const acts = findings.slice(0, 8).map((f, i) => {
    const first = (f.recommendation.split(". ")[0] ?? f.recommendation).trim();
    const act = first.endsWith(".") ? first : `${first}.`;
    const cost =
      f.cost.wastedMs > 0
        ? `${hours(f.cost.wastedMs)} lost · ${f.cost.occurrences}x`
        : `${f.cost.occurrences}x across ${plural(f.cost.sessions, "session")}`;
    return `<div class="act"><div class="no">${i + 1}</div>
      <div class="do"><b>${esc(act)}</b><span>${esc(cost)} · ${esc(f.ruleId)}</span></div></div>`;
  });
  return `<div class="actions">${acts.join("")}</div>`;
}

function findingList(findings: Finding[]): string {
  const maxWaste = Math.max(0, ...findings.map((f) => f.cost.wastedMs));
  return findings.map((f, i) => findingCard(f, i + 1, maxWaste)).join("");
}

function tierBlock(tier: Tier): string {
  const rungs = TIERS.map((t) => {
    const state = t.id === tier.id ? "here" : tier.tokens >= t.min ? "done" : "";
    return `<div class="rung ${state}" title="${esc(t.label)}">${esc(t.label)}</div>`;
  }).join("");

  const toNext =
    tier.next && tier.max !== null
      ? `${compact(tier.max - tier.tokens)} more tokens to ${esc(tier.next)}`
      : "Top of the ladder.";

  return `<div class="tier">
  <div class="stat">Trailing 30 days · ${compact(tier.tokens)} tokens</div>
  <div class="name">${esc(tier.label)}</div>
  <div class="blurb">${esc(tier.blurb)}</div>
  <div class="ladder">${rungs}</div>
  <div class="stat">${toNext}</div>
  <p class="why" style="margin-top:14px">This measures volume, not skill. Somebody
    running a large migration will out-token a careful reviewer every time. It is
    a scale marker, and a fun one to compare, nothing more.</p>
</div>`;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function stylePage(report: AnalysisReport, m: Metrics, days: number): string {
  const a = report.archetype;

  const archeBlock = a
    ? `<div class="arche">
      <div class="art">${art(ARCHETYPE_ART, a.art)}</div>
      <div class="body">
        <div class="eyebrow">Your working pattern</div>
        <h3>${esc(a.name)}</h3>
        <p>${esc(a.tagline)}</p>
        <ul>${a.evidence.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>
      </div></div>`
    : "";

  return `<div class="page page1">
  <p class="lede">Over <b>${days} days</b> you ran <b>${m.sessions.toLocaleString()} sessions</b>
    across <b>${m.projects} projects</b>. This is how you and your agents work —
    described from what happened, not graded.</p>

  ${archeBlock}

  <h2>Automation Index</h2>
  <div class="hero"><span class="n">${m.automationIndex}</span><span class="u">out of 100</span></div>
  <div class="meter"><i style="width:${m.automationIndex}%"></i></div>
  <p class="heronote">How far your agents get before you step in: interruptions,
    blocked actions, and failed calls. Reproducible from the transcripts, and
    re-measurable after you change something.</p>

  ${tiles([
    { v: m.sessions.toLocaleString(), k: "sessions" },
    { v: String(m.projects), k: "projects" },
    { v: compact(m.toolCalls), k: "actions taken" },
    { v: hours(m.medianSessionMs), k: "median session" },
    { v: m.userPrompts.toLocaleString(), k: "requests made" },
    { v: m.turnsPerIntervention.toFixed(0), k: "turns per step-in" },
  ])}

  <h2>Your traits</h2>
  <div class="grid2">${report.style.map(traitCard).join("")}</div>

  <h2>When you work</h2>
  ${histogram(m.hourHistogram, {
    title: "Sessions by hour",
    subtitle: "Local time, hour the session started.",
    label: (i) => String(i).padStart(2, "0"),
  })}
</div>`;
}

function statsPage(report: AnalysisReport, m: Metrics): string {
  const ms = report.modelStats;

  const modelRows = ms.models
    .slice(0, 12)
    .map((model, i) => {
      const total = model.tokensIn + model.tokensOut + model.cacheRead;
      return `<tr>
      <td class="name"><i class="dot" style="background:${i < 8 ? hue(i) : "var(--fg-faint)"}"></i>${esc(model.model)}</td>
      <td>${esc(model.vendor)}</td>
      <td class="num">${model.sessions}</td>
      <td class="num">${compact(total)}</td>
      <td class="num">${Math.round(model.share * 100)}%</td></tr>`;
    })
    .join("");

  const toolRows = m.topTools
    .slice(0, 10)
    .map(
      (t) =>
        `<tr><td class="name">${esc(t.tool)}</td>
        <td class="num">${t.count.toLocaleString()}</td>
        <td class="num">${Math.round((t.count / Math.max(m.toolCalls, 1)) * 100)}%</td></tr>`,
    )
    .join("");

  const tierBlockHtml = report.tier ? tierBlock(report.tier) : "";
  const earned = report.badges.filter((b) => b.earned).length;

  return `<div class="page page2">
  <p class="lede">Everything measured, in one place. <b>${compact(ms.totalTokens)} tokens</b>
    across <b>${plural(ms.models.length, "model")}</b> and
    <b>${m.toolCalls.toLocaleString()} actions</b>.</p>

  <h2>Where you sit</h2>
  ${tierBlockHtml}

  <h2>Achievements · ${earned} of ${report.badges.length}</h2>
  <div class="bgrid">${report.badges.map(badgeTile).join("")}</div>

  <h2>Model usage over time</h2>
  ${stackedChart(ms.overTime, {
    title: "Tokens by model, weekly",
    subtitle: "Every model you ran, stacked. Hover a band for the exact figure.",
    unit: "tokens",
  })}

  <h2>Models</h2>
  <table>
    <thead><tr><th>Model</th><th>Vendor</th><th class="num">Sessions</th>
      <th class="num">Tokens</th><th class="num">Share</th></tr></thead>
    <tbody>${modelRows}</tbody>
  </table>

  <h2>Tool usage over time</h2>
  ${stackedChart(ms.toolsOverTime, {
    title: "Tool calls by week",
    subtitle: "Share of actions by tool. Shows how your agents’ habits shift.",
    percent: true,
    unit: "calls",
  })}

  <h2>Tools</h2>
  <table>
    <thead><tr><th>Tool</th><th class="num">Calls</th><th class="num">Share</th></tr></thead>
    <tbody>${toolRows}</tbody>
  </table>
</div>`;
}

function failureRow(f: FailureMode): string {
  return `<div class="fm ${f.present ? "on" : "off"}">
  <div class="n">${f.n}</div>
  <div class="b">
    <h4>${esc(f.title)}</h4>
    <p>${esc(f.why)}</p>
    <div class="opens"><b>Opens it:</b> ${esc(f.opens)}</div>
  </div>
  <div class="flag">${f.present ? esc(f.stat) : "clear"}</div>
</div>`;
}

function failurePage(report: AnalysisReport): string {
  const modes = report.failureModes;
  const hit = modes.filter((f) => f.present).length;

  const groups = (["repo", "practice", "articulation"] as const)
    .map((g) => {
      const inGroup = modes.filter((f) => f.group === g);
      const n = inGroup.filter((f) => f.present).length;
      return `<h2>${esc(GROUP_LABEL[g])} · ${n} of ${inGroup.length}</h2>
        <p class="gblurb">${esc(GROUP_BLURB[g])}</p>
        <div class="fmgroup">${inGroup.map(failureRow).join("")}</div>`;
    })
    .join("");

  return `<div class="page page5">
  <p class="lede">Agents rarely fail because the model is weak. They fail because
    something in the work makes finishing impossible. Here are <b>25 specific ways</b>
    that happens, each checked against your own sessions.
    <b>${hit} of ${modes.length}</b> are present in your data.</p>
  ${groups}
</div>`;
}

function readinessPage(report: AnalysisReport, surface: Surface): string {
  const r = report.readiness;
  const repoFindings = report.findings.filter((f) => f.lens === "repo");

  if (!r) {
    const how =
      surface === "app"
        ? "Set Scope to <b>One repo</b>, choose a repository, and run again."
        : "Run <code>bottleneck-inspector --scope project</code> inside a repository.";
    return `<div class="page page7"><div class="empty">
      Readiness is measured per repository, and this run covered every project at once.
      <br><br>${how}</div></div>`;
  }

  return `<div class="page page7">
  <p class="lede">Autonomy is not only about the agent. A repo it can
    <b>verify, navigate, and understand</b> lets it finish work alone; one it cannot
    sends every correction back through you.</p>

  <h2>Readiness score</h2>
  <div class="hero"><span class="n">${r.score}</span><span class="u">out of 100</span></div>
  <div class="meter"><i style="width:${r.score}%"></i></div>
  <p class="heronote">Weighted by how much each property affects unsupervised work.
    Being able to verify a change counts for far more than having a README.</p>

  <h2>The checks</h2>
  <div class="checks">${r.checks.map(checkRow).join("")}</div>

  ${repoFindings.length ? `<h2>What to change here</h2>${findingList(repoFindings)}` : ""}
</div>`;
}

function worksPage(report: AnalysisReport): string {
  if (report.strengths.length === 0) {
    return `<div class="page page6"><div class="empty">Not enough data yet to call anything out.</div></div>`;
  }
  return `<div class="page page6">
  <p class="lede">Every one of these is <b>earned</b>, the number behind it is right
    there. Worth protecting when you change something else.</p>
  <div class="grid2">${report.strengths.map(strengthCard).join("")}</div>
</div>`;
}

function holdingBackPage(report: AnalysisReport): string {
  const findings = report.findings.filter((f) => f.lens !== "repo" && f.lens !== "security");
  if (findings.length === 0) {
    return `<div class="page page4"><div class="empty">Nothing in your working patterns stood out.</div></div>`;
  }

  const waste = findings.reduce((n, f) => n + f.cost.wastedMs, 0);
  const lede =
    waste > 0
      ? `About <b>${hours(waste)}</b> is accounted for by these patterns. Ranked by what they cost, not by how alarming they sound.`
      : `Ranked by what these patterns cost, not by how alarming they sound.`;

  const curriculum = report.curriculum.length
    ? `<h2>What to learn, in order</h2>
       <ol class="learn">${report.curriculum
         .map((c) => `<li><b>${esc(c.topic)}</b><span>because: ${esc(c.because)}</span></li>`)
         .join("")}</ol>`
    : "";

  return `<div class="page page4">
  <p class="lede">${lede}</p>
  <h2>Do these first</h2>
  ${actionList(findings)}
  <h2>The detail</h2>
  ${findingList(findings)}
  ${curriculum}</div>`;
}

function funPage(report: AnalysisReport): string {
  if (report.funFacts.length === 0) {
    return `<div class="page page3"><div class="empty">Nothing to celebrate yet.</div></div>`;
  }
  return `<div class="page page3">
  <p class="lede">No lessons on this page. Just <b>true things</b> about how you work.</p>
  <div class="grid2">${report.funFacts.map(factCard).join("")}</div>
</div>`;
}

function securityPage(report: AnalysisReport): string {
  const findings = report.findings.filter((f) => f.lens === "security");

  if (findings.length === 0) {
    return `<div class="page page8">
      <p class="lede">Nothing turned up. No credentials in transcripts or source, no
        sandbox escapes, no irreversible commands worth flagging.</p>
      <div class="empty">This is not a security audit, it means our checks found
        nothing, not that there is nothing to find.</div></div>`;
  }

  return `<div class="page page8">
  <p class="lede">These are <b>observations, not verdicts</b>. We report what appeared
    in your sessions and in the code your agents wrote, and explain why the mechanism
    matters. Whether it actually mattered depends on the workspace and what was at
    stake, your call, not ours.</p>
  ${findingList(findings)}</div>`;
}

function ownershipPage(report: AnalysisReport, surface: Surface): string {
  const o = report.ownership;
  const g = report.goal;

  const changes = report.artifacts.length
    ? `<h2>Levers you can pull today</h2>
       ${report.artifacts
         .map(
           (a) => `<div class="card"><h3>${esc(a.path)}</h3>
           <div class="stat">${esc(a.action)} · addresses ${esc(a.ruleIds.join(", "))}</div>
           <p class="why">${esc(a.rationale)}</p></div>`,
         )
         .join("")}
       <p class="why">${
         surface === "app"
           ? "Shown as a preview. Nothing has been written to your repository."
           : "Preview with <code>bottleneck-inspector</code>, apply with <code>bottleneck-inspector --fix</code>."
       }</p>`
    : "";

  const goalBlock = g
    ? `<h2>The loop you own</h2>
    <div class="goal">
      <div class="eyebrow">Your next 30 days</div>
      <h3>${esc(g.headline)}</h3>
      <div class="row"><div class="lab">Today</div><div class="val">${esc(g.current)}</div></div>
      <div class="row"><div class="lab">Target</div><div class="val">${esc(g.target)}</div></div>
      <div class="row"><div class="lab">First step</div><div class="val">${esc(g.firstStep)}</div></div>
      <div class="row"><div class="lab">Check on</div><div class="val">${esc(date(g.remeasureOn))}, run <code>${esc(g.command)}</code> and compare</div></div>
    </div>`
    : "";

  return `<div class="page page9">
  <p class="lede">Anyone can stand up an AI setup. What matters is whether you
    <b>own and control</b> it: what you handed over, what you kept, and which levers
    are yours to move.</p>

  <div class="split">
    <div><h2>What you handed over</h2>${o.delegated.map(traitCard).join("")}</div>
    <div><h2>What you kept</h2>${o.retained.map(traitCard).join("")}</div>
  </div>

  ${changes}
  ${goalBlock}</div>`;
}

// ---------------------------------------------------------------------------

/**
 * Where the report will be read.
 *
 * The same renderer serves the CLI and the desktop app, and telling an app user
 * to run an npx command is telling them to leave the product to do something it
 * can already do. Instructions are written for the surface they appear on.
 */
export type Surface = "cli" | "app";

export class HtmlReportWriter implements ReportWriter {
  readonly id = "html";

  constructor(private readonly surface: Surface = "cli") {}

  render(report: AnalysisReport): string {
    const m = report.metrics;
    const policy = MODE_POLICY[report.mode];
    const scope =
      report.scope.kind === "project"
        ? (report.scope.path ?? "").split("/").pop() || "this project"
        : "all your projects";

    const days =
      report.window.from && report.window.to
        ? Math.max(1, Math.round((report.window.to - report.window.from) / 86_400_000))
        : 0;

    const shell = (body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bottleneck Inspector · ${esc(scope)}</title>
<style>${CSS}</style></head><body>
<input class="t" type="radio" name="theme" id="t-auto" checked>
<input class="t" type="radio" name="theme" id="t-light">
<input class="t" type="radio" name="theme" id="t-dark">
<div class="wrap">${body}</div></body></html>`;

    // No sessions is not the same as nothing to say. A repository with no agent
    // history is exactly the one whose shape matters most — it is about to get
    // some — and readiness is measured from the tree, not from transcripts. So
    // the repo lens is still reported rather than thrown away with the rest.
    if (m.sessions === 0) {
      const why =
        report.scope.kind === "project"
          ? `No agent sessions have been recorded for <b>${esc(scope)}</b> yet, so there is nothing to say about how you work here. Its readiness is measured from the repository itself and is shown below.`
          : "No agent sessions were found on this machine.";

      const readiness = report.readiness
        ? readinessPage(report, this.surface).replace(
            'class="page page7"',
            'class="page page7 solo"',
          )
        : "";

      return shell(`<div class="topbar"><div>
  <h1>${esc(scope)}</h1>
  <div class="sub">no sessions in this window · ${esc(policy.label.toLowerCase())} analysis</div>
</div></div>
<div class="empty">${why}</div>
${readiness}`);
    }

    return shell(`
<div class="topbar">
  <div>
    <h1>You and your agents, over ${days} days</h1>
    <div class="sub">${esc(scope)} · ${date(report.window.from)} → ${date(report.window.to)} · ${esc(policy.label.toLowerCase())} analysis · nothing uploaded</div>
  </div>
  <div class="themer">
    <label for="t-auto">auto</label><label for="t-light">light</label><label for="t-dark">dark</label>
  </div>
</div>

${TABS.map(([id], i) => `<input class="tab" type="radio" name="pg" id="${id}"${i === 0 ? " checked" : ""}>`).join("\n")}
<nav>
${TABS.map(([id, label]) => `  <label for="${id}">${esc(label)}</label>`).join("\n")}
</nav>

<div class="pages">
  ${TABS.map(([id, label]) => tabHead(id, label)).join("\n  ")}
  ${stylePage(report, m, days)}
  ${statsPage(report, m)}
  ${funPage(report)}
  ${holdingBackPage(report)}
  ${failurePage(report)}
  ${worksPage(report)}
  ${readinessPage(report, this.surface)}
  ${securityPage(report)}
  ${ownershipPage(report, this.surface)}
</div>

<footer>
  ${REPORT_DISCLAIMERS.map((d) => `<p>${esc(d)}</p>`).join("")}
  <p><b>What left this machine:</b> ${policy.egress.map((e) => esc(e)).join(" ")}
     Never sent, in any mode: ${NEVER_SENT.map((e) => esc(e)).join(", ")}.</p>
  ${report.warnings.length ? `<p><b>Notes:</b> ${report.warnings.map((w) => esc(w)).join(" · ")}</p>` : ""}
  <p>Generated ${date(report.generatedAt)} · schema v${report.schemaVersion}</p>
</footer>`);
  }
}

/**
 * Report theme.
 *
 * Surfaces, ink, and accent come from the OpenFactoryAI design system so the
 * report reads as part of the same family: `--signal` teal, `--brand` blue,
 * Inter and JetBrains Mono, and the `--terminal-*` set as the dark surface.
 *
 * Series colours are a separate concern and come from the validated
 * categorical order, which clears the CVD and normal-vision floors on the
 * adjacent pairlist that stacked bars use. Brand colours are for chrome;
 * series colours are for data. Mixing the two is how charts become unreadable.
 */

/** Validated categorical order, hue follows the series key, never its rank. */
export const SERIES_LIGHT = [
  "#2a78d6",
  "#eb6834",
  "#1baf7a",
  "#eda100",
  "#e87ba4",
  "#008300",
  "#4a3aa7",
  "#e34948",
];

export const SERIES_DARK = [
  "#3987e5",
  "#d95926",
  "#199e70",
  "#c98500",
  "#d55181",
  "#008300",
  "#9085e9",
  "#e66767",
];

export const CSS = `
:root{
  color-scheme:light;
  --bg:#ffffff; --bg-subtle:#fafafa; --bg-muted:#f4f4f5;
  --fg:#0f0f11; --fg-strong:#000000; --fg-muted:#5c5c63; --fg-faint:#6b6b72;
  --border:#e8e8ea;
  --signal:#00ced1; --brand:#3d5afe;
  --parchment:#f6efdf; --parchment-text:#7a5a1e;
  --success:#0b6a72; --warning:#8a6300; --critical:#dc4c4c;
  --track:#eef0f5; --produced:#7a5a1e;
  --sans:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
${SERIES_LIGHT.map((c, i) => `  --s${i + 1}:${c};`).join("\n")}
}
/* Dark surface is the OpenFactory terminal palette. */
@media (prefers-color-scheme:dark){
  body:has(#t-auto:checked){
    color-scheme:dark;
    --parchment:#2a2618; --parchment-text:#e0c98a; --produced:#e0c98a;
    --bg:#15171c; --bg-subtle:#1b1e25; --bg-muted:#20242c;
    --fg:#e9edf2; --fg-strong:#ffffff; --fg-muted:#8290a3; --fg-faint:#6f7c8d;
    --border:#272c35;
    --success:#70e1c1; --warning:#f4c95d; --critical:#ff8b98;
    --track:#242932;
${SERIES_DARK.map((c, i) => `    --s${i + 1}:${c};`).join("\n")}
  }
}
body:has(#t-dark:checked){
  color-scheme:dark;
  --parchment:#2a2618; --parchment-text:#e0c98a; --produced:#e0c98a;
  --bg:#15171c; --bg-subtle:#1b1e25; --bg-muted:#20242c;
  --fg:#e9edf2; --fg-strong:#ffffff; --fg-muted:#8290a3; --fg-faint:#6f7c8d;
  --border:#272c35;
  --success:#70e1c1; --warning:#f4c95d; --critical:#ff8b98;
  --track:#242932;
${SERIES_DARK.map((c, i) => `  --s${i + 1}:${c};`).join("\n")}
}

*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--sans);
  font-size:15px;line-height:1.55;-webkit-font-smoothing:antialiased;
  transition:background .15s ease,color .15s ease}
.wrap{max-width:940px;margin:0 auto;padding:38px 20px 80px}

.topbar{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;
  margin-bottom:24px;flex-wrap:wrap}
h1{font-size:27px;margin:0 0 5px;letter-spacing:-.03em;font-weight:600;line-height:1.14}
.sub{color:var(--fg-muted);font-size:12.5px;font-family:var(--mono)}

/* theme switch */
input.t{position:absolute;opacity:0;pointer-events:none}
.themer{display:flex;gap:2px;border:1px solid var(--border);border-radius:8px;
  padding:2px;background:var(--bg-subtle);flex:none}
.themer label{font-size:11px;padding:4px 9px;border-radius:6px;cursor:pointer;
  color:var(--fg-muted);font-family:var(--mono);letter-spacing:.02em}
.themer label:hover{color:var(--fg)}
body:has(#t-auto:checked) .themer label[for=t-auto],
body:has(#t-light:checked) .themer label[for=t-light],
body:has(#t-dark:checked) .themer label[for=t-dark]{
  background:var(--bg);color:var(--fg);box-shadow:0 1px 2px rgba(0,0,0,.06)}

input.tab{position:absolute;opacity:0;pointer-events:none}
nav{display:flex;gap:2px;flex-wrap:wrap;border-bottom:1px solid var(--border);
  margin-bottom:30px}
nav label{padding:9px 12px;cursor:pointer;font-size:13px;font-weight:500;
  color:var(--fg-muted);border-bottom:2px solid transparent;margin-bottom:-1px;
  border-radius:6px 6px 0 0;white-space:nowrap}
nav label:hover{color:var(--fg);background:var(--bg-subtle)}
.page{display:none}
/* Shown on its own, outside the tab set, when it is the only page with content. */
.page.solo{display:block}
${[1, 2, 3, 4, 5, 6, 7, 8, 9]
  .map((i) => `#p${i}:checked~nav label[for=p${i}]`)
  .join(",")}{color:var(--fg);border-bottom-color:var(--brand)}
${[1, 2, 3, 4, 5, 6, 7, 8, 9]
  .map((i) => `#p${i}:checked~.pages .page${i}`)
  .join(",")}{display:block}
@media print{.page{display:block!important} nav,.themer{display:none}}

.tabhead{margin:0 0 26px;padding:0 0 20px;border-bottom:1px solid var(--border)}
.tabhead .th{display:flex;align-items:center;gap:16px}
/* Copper, not turquoise: a tab mark is a static thing the run produced, and
   turquoise is reserved for what is live right now (brand §03, §10). */
.tabhead .th-mark{flex:0 0 auto;display:block;width:44px;height:44px;color:var(--produced)}
.tabhead .th-mark svg{width:100%;height:100%;stroke-width:1.6}
.tabhead .th-t{display:block;font-size:16px;font-weight:600;letter-spacing:-.012em}
.tabhead .th-s{display:block;font-size:13.5px;color:var(--fg-muted);margin-top:3px;max-width:56ch}
@media print{.tabhead{break-before:page}}

.lede{font-size:17.5px;line-height:1.5;color:var(--fg-muted);margin:0 0 28px;max-width:62ch}
.lede b{color:var(--fg);font-weight:600}

.hero{display:flex;align-items:baseline;gap:12px;margin:2px 0 10px}
.hero .n{font-size:66px;font-weight:620;letter-spacing:-.045em;line-height:1}
.hero .u{color:var(--fg-muted);font-size:14px}
.meter{height:9px;background:var(--track);border-radius:5px;overflow:hidden;max-width:440px}
.meter i{display:block;height:100%;background:var(--produced);border-radius:5px}
.heronote{color:var(--fg-muted);font-size:14px;margin:12px 0 0;max-width:60ch}

.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));
  gap:1px;background:var(--border);border:1px solid var(--border);border-radius:12px;
  overflow:hidden;margin:30px 0}
.tile{background:var(--bg-subtle);padding:15px 17px}
.tile .v{font-size:24px;font-weight:600;letter-spacing:-.025em}
.tile .k{color:var(--fg-muted);font-size:11px;text-transform:uppercase;
  letter-spacing:.07em;margin-top:2px}

h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.11em;color:var(--fg-muted);
  margin:40px 0 14px;font-weight:600}
h2:first-child{margin-top:0}

.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(285px,1fr));gap:11px}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:11px}
.card{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  padding:17px 19px;margin-bottom:11px}
.grid2 .card,.grid3 .card{margin-bottom:0}
.card.win{border-left:3px solid var(--produced)}
.card.high{border-left:3px solid var(--critical)}
.card.medium{border-left:3px solid var(--warning)}
.card.low{border-left:3px solid var(--brand)}
.card.info{border-left:3px solid var(--fg-faint)}
.card h3{margin:0 0 5px;font-size:16px;font-weight:600;letter-spacing:-.012em;
  display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bignum{font-size:31px;font-weight:620;letter-spacing:-.03em;line-height:1.1;
  margin:2px 0 5px;display:block}
.stat{font-family:var(--mono);font-size:12px;color:var(--fg-muted);margin-bottom:9px}
.rank{font-family:var(--mono);font-size:12px;color:var(--fg-faint);flex:none}
.badge{font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;
  padding:2px 7px 2px 6px;border-radius:5px;border:1px solid var(--border);
  color:var(--fg-muted);white-space:nowrap;display:inline-flex;align-items:center;
  gap:5px;flex:none}
/* Status hue rides a mark, never the text, so labels always clear contrast. */
.badge::before{content:"";width:7px;height:7px;border-radius:2px;
  background:var(--fg-faint);flex:none}
.badge.high::before{background:var(--critical)}
.badge.medium::before{background:var(--warning)}
.badge.low::before{background:var(--brand)}
.badge.win::before{background:var(--produced)}
.card p{margin:0 0 9px}
.card p:last-child{margin-bottom:0}
.rec{border-left:2px solid var(--brand);padding-left:11px}
.rec b{color:var(--brand);font-weight:600}
.why{color:var(--fg-muted);font-size:14px}
.note{background:var(--bg-muted);border:1px dashed var(--border);border-radius:7px;
  padding:8px 11px;font-size:13px;color:var(--fg-muted);margin:9px 0}
.costbar{height:5px;background:var(--track);border-radius:3px;margin:0 0 11px;overflow:hidden}
.costbar i{display:block;height:100%;background:var(--produced);border-radius:3px}

details{margin-top:10px}
summary{cursor:pointer;font-size:12.5px;color:var(--fg-muted);font-family:var(--mono)}
summary:hover{color:var(--fg)}
.ev{font-family:var(--mono);font-size:11.5px;background:var(--bg-muted);
  border:1px solid var(--border);border-radius:7px;padding:9px 11px;margin-top:7px;
  white-space:pre-wrap;word-break:break-word}
.ev b{color:var(--fg-faint);display:block;margin-bottom:3px;font-weight:400;font-size:10.5px}

/* archetype */
.arche{display:flex;gap:24px;align-items:center;background:var(--bg-subtle);
  border:1px solid var(--border);border-radius:16px;padding:26px 28px;flex-wrap:wrap}
.arche .art{flex:none;width:120px;height:120px;color:var(--produced)}
.arche .body{flex:1;min-width:260px}
.arche .eyebrow{color:var(--produced);font-size:11px;text-transform:uppercase;
  letter-spacing:.1em;font-weight:600;margin-bottom:6px}
.arche h3{font-size:30px;margin:0 0 7px;letter-spacing:-.035em;font-weight:620}
.arche p{margin:0 0 12px;color:var(--fg-muted);font-size:16px}
.arche ul{margin:0;padding-left:17px;font-size:13px;color:var(--fg-muted);
  font-family:var(--mono)}

/* tier ladder */
.tier{background:var(--bg-subtle);border:1px solid var(--border);border-radius:16px;
  padding:24px 26px}
.tier .name{font-size:34px;font-weight:620;letter-spacing:-.035em;line-height:1.1}
.tier .blurb{color:var(--fg-muted);margin:6px 0 16px;font-size:15px}
.ladder{display:flex;gap:3px;margin:14px 0 8px}
.rung{flex:1;height:34px;border-radius:5px;background:var(--track);position:relative;
  display:flex;align-items:center;justify-content:center;font-size:9.5px;
  font-family:var(--mono);color:var(--fg-faint);overflow:hidden;text-align:center;
  padding:0 2px}
.rung.done{background:var(--bg-muted);color:var(--fg-muted)}
.rung.here{background:var(--signal);color:#00232b;font-weight:600}

/* badges */
.bgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(158px,1fr));gap:9px}
.ach{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  padding:14px 15px;text-align:center}
.ach.locked{opacity:.42}
.ach .ico{width:34px;height:34px;margin:0 auto 8px;color:var(--produced)}
.ach.locked .ico{color:var(--fg-faint)}
.ach b{display:block;font-size:13.5px;font-weight:600;margin-bottom:3px}
.ach span{display:block;font-size:11px;color:var(--fg-muted);font-family:var(--mono)}
.ach em{display:block;font-size:11.5px;color:var(--fg-faint);font-style:normal;margin-top:5px}

/* action list: what to do, before why */
.actions{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  padding:6px 20px;margin-bottom:26px}
.act{display:flex;gap:14px;padding:14px 0;border-top:1px solid var(--border);
  align-items:baseline}
.act:first-child{border-top:none}
.act .no{font-family:var(--mono);font-size:12px;color:var(--fg-faint);flex:none;width:20px}
.act .do{flex:1}
.act .do b{font-weight:600;display:block;margin-bottom:2px}
.act .do span{color:var(--fg-muted);font-size:13px;font-family:var(--mono)}

/* failure checklist */
.fm{display:flex;gap:13px;padding:15px 0;border-top:1px solid var(--border);
  align-items:flex-start}
.fm:first-child{border-top:none}
.fm .n{font-family:var(--mono);font-size:11px;color:var(--fg-faint);flex:none;width:22px;
  padding-top:3px}
.fm .b{flex:1}
.fm .b h4{margin:0 0 4px;font-size:15.5px;font-weight:600;letter-spacing:-.01em}
.fm .b p{margin:0 0 7px;color:var(--fg-muted);font-size:13.5px}
.fm .b .opens{font-size:13.5px}
.fm .b .opens b{color:var(--brand);font-weight:600}
.fm .flag{font-size:9.5px;font-family:var(--mono);letter-spacing:.08em;text-transform:uppercase;
  padding:3px 8px;border-radius:5px;flex:none;border:1px solid var(--border);
  color:var(--fg-muted)}
.fm.on .flag{background:var(--parchment);color:var(--parchment-text);border-color:transparent}
.fm.on .b h4{color:var(--fg)}
.fm.off{opacity:.5}
.fmgroup{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  padding:4px 20px;margin-bottom:22px}
.gblurb{color:var(--fg-muted);font-size:14px;margin:0 0 18px;max-width:64ch}

/* charts */
.chart{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  padding:20px 20px 14px}
.chart .ct{font-size:13px;font-weight:600;margin-bottom:2px}
.chart .cs{font-size:12px;color:var(--fg-muted);margin-bottom:16px}
.stack{display:flex;align-items:flex-end;gap:3px;height:170px}
.col{flex:1;display:flex;flex-direction:column-reverse;gap:2px;min-width:0}
.col i{display:block;border-radius:2px;min-height:2px}
.col i:last-child{border-radius:2px 2px 4px 4px}
.col i:first-child{border-radius:4px 4px 2px 2px}
.xaxis{display:flex;gap:3px;margin-top:8px}
.xaxis div{flex:1;text-align:center;font-size:9px;color:var(--fg-faint);
  font-family:var(--mono);overflow:hidden;white-space:nowrap}
.legend{display:flex;flex-wrap:wrap;gap:12px;margin-top:16px}
.legend span{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;
  color:var(--fg-muted);font-family:var(--mono)}
.legend i{width:9px;height:9px;border-radius:2px;flex:none}
.bars{display:flex;align-items:flex-end;gap:2px;height:110px;
  border-bottom:1px solid var(--border)}
.bars>div{flex:1;background:var(--produced);border-radius:4px 4px 0 0;min-height:2px;
  position:relative}
.bars>div span{position:absolute;top:-18px;left:50%;transform:translateX(-50%);
  font-size:10px;color:var(--fg-muted);font-family:var(--mono)}

table{width:100%;border-collapse:collapse;font-size:13.5px}
th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;
  color:var(--fg-muted);font-weight:600;padding:0 10px 9px 0;border-bottom:1px solid var(--border)}
td{padding:10px 10px 10px 0;border-bottom:1px solid var(--border);
  font-variant-numeric:tabular-nums}
td.name{font-weight:500}
td .dot{width:9px;height:9px;border-radius:2px;display:inline-block;margin-right:8px}
th.num,td.num{text-align:right;padding-right:0}

.checks{background:var(--bg-subtle);border:1px solid var(--border);border-radius:12px;
  overflow:hidden}
.check{display:flex;gap:12px;padding:13px 18px;border-top:1px solid var(--border);
  align-items:flex-start}
.check:first-child{border-top:none}
.check .mark{width:18px;height:18px;border-radius:5px;flex:none;margin-top:1px;
  display:flex;align-items:center;justify-content:center;font-size:11px;
  font-weight:700;color:#fff}
.check .mark.y{background:var(--parchment);color:var(--parchment-text)}
.check .mark.n{background:var(--critical)}
.check .body b{font-weight:600;display:block}
.check .body span{color:var(--fg-muted);font-size:13px;font-family:var(--mono)}

.goal{background:var(--bg-subtle);border:1px solid var(--border);
  border-left:3px solid var(--brand);border-radius:12px;padding:24px 26px}
.goal .eyebrow{color:var(--brand);font-size:11px;text-transform:uppercase;
  letter-spacing:.09em;font-weight:600;margin-bottom:9px}
.goal h3{font-size:21px;margin:0 0 15px;letter-spacing:-.025em;font-weight:620}
.row{display:flex;gap:12px;padding:11px 0;border-top:1px solid var(--border)}
.row .lab{flex:0 0 104px;color:var(--fg-muted);font-size:11.5px;text-transform:uppercase;
  letter-spacing:.06em;padding-top:2px}
.row .val{flex:1}
code{font-family:var(--mono);font-size:12.5px;background:var(--bg-muted);
  border:1px solid var(--border);border-radius:5px;padding:2px 6px}
ol.learn{margin:0;padding-left:22px}
ol.learn li{margin-bottom:13px}
ol.learn b{font-weight:600}
ol.learn span{display:block;color:var(--fg-muted);font-size:13px;font-family:var(--mono)}
.split{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:22px}
.empty{color:var(--fg-muted);padding:36px 0;text-align:center;font-size:15px;
  max-width:52ch;margin:0 auto}
footer{margin-top:46px;padding-top:20px;border-top:1px solid var(--border);
  color:var(--fg-faint);font-size:12.5px}
footer p{margin:0 0 9px;max-width:72ch}
`;

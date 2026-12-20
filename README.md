# KalFactory Inspector

**KalFactory Inspector — Bottleneck Inspector for KalFactory**

Learn more at [kalmantic.com/kalfactory](https://www.kalmantic.com/kalfactory).

Bottleneck Inspector analyzes coding sessions and repository readiness locally.
It provides session findings, practices/security observations, estimated waste
and repository-scoped summaries to KalFactory. The deterministic light
scan needs no API key and uploads no reports or transcripts.

## Install

Install [KalFactory-core](https://github.com/Kalmantic/KalFactory-core)
and [KalFactory-plugins](https://github.com/Kalmantic/KalFactory-plugins)
as siblings, then add this repository:

```sh
git clone https://github.com/Kalmantic/KalFactory-inspector.git
cd KalFactory-inspector
npm ci
npm ci --prefix packages/aidascore
npm run build
npm run typecheck
```

Start Core's daemon, enable plugins in Settings, and install the Inspector from
the Core checkout:

```sh
npm run cli -- plugin install ../KalFactory-inspector
npm run cli -- plugin ls
```

Open **Settings → Bottleneck Inspector**, choose all projects or a repository,
and run the report. Desktop packages built with Core's candidate script include
this plugin and its engine automatically. The runtime ID `profiler` and RPC names
remain stable for existing Factory integrations.

## Scope and evidence

The plugin uses the last 30 days, capped at 80 sessions per transcript source.
Its current transcript adapters support Claude Code, Codex and Cursor. Other
providers may run in KalFactory without having an Inspector adapter.
Missing transcripts and zero-session results do not establish a clean bill of
health. Findings are retrospective analysis, not proof that a Factory run passed.

Repository summaries are scoped by canonical folder and survive restart. Raw
reports, transcripts and paths are not persisted in those summaries. Refresh
keeps the previous successful result while new work is pending or fails.

The separate upload-enabled standalone desktop app and private report samples
are not included in this repository.

## Develop

```sh
npm run build
npm run typecheck
npm run lint
npm run test:contribution
node --experimental-strip-types --test report-screen.test.ts repo-insights-persistence.test.ts
node --test packages/aidascore/tests/redact.test.js
```

Run focused tests for your changes. GitHub Actions is disabled for this import.

## License and attribution

Licensed under [MIT](LICENSE). The engine was originally developed as AIDA Score;
its attribution is retained in [NOTICE](NOTICE) and its package license.

---

Built by [Kalmantic](https://www.kalmantic.com): Kalmantic is an applied AI lab that studies the work AI can do, builds tools that do it reliably, and publishes open research; teams use our tools or engage us to solve their applied AI problems.

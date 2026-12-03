# Dashboard usage metrics

The administrator-only **Usage** group has **Summary** and **Token metrics**
tabs. The panel registry and each metrics API enforce the administrator role.
Summary reads local token totals for today (UTC), 7 days, and 30 days; Token
metrics provides route/model filters, trends, and estimated prices.

CPA monitoring was removed in 0.4.3: no management endpoints, credential
editor, quota polling, pooled quota summary, or Bark subscription monitor.
Existing encrypted files and historical quota snapshots remain in private
storage for recovery, but the application no longer reads them. This does not
change configured inference providers or token accounting for the CPA route.

## CC Switch references

Reviewed [farion1231/cc-switch](https://github.com/farion1231/cc-switch) at
commit `ca58c0313360eae7c851fbd7553c1614c7af03e7` before implementation:

- [UsageDashboard.tsx](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src/components/usage/UsageDashboard.tsx): range, provider/model filters, metric switching.
- [UsageTrendChart.tsx](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src/components/usage/UsageTrendChart.tsx): token/cost trends, separate cache tokens, stable time buckets, accessible detail labels.
- [UsageHero.tsx](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src/components/usage/UsageHero.tsx) and [ModelStatsTable.tsx](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src/components/usage/ModelStatsTable.tsx): summary cards and model decomposition.
- [database/schema.rs](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src-tauri/src/database/schema.rs) and [dao/usage_rollup.rs](https://github.com/farion1231/cc-switch/blob/ca58c0313360eae7c851fbd7553c1614c7af03e7/src-tauri/src/database/dao/usage_rollup.rs): indexed SQLite events, deduplication, separate pricing, transaction boundaries.

This dashboard implements those patterns in its existing vanilla JavaScript
and SVG UI. It does not copy CC Switch source or add its React/Tauri runtime.
The first release retains detailed events rather than deleting them into
rollups, so pricing corrections can still recalculate historical estimates.

## OpenClaw collection

`openclaw-plugin/usage-log.js` consumes `llm_output` from the installed
`dashboard-stream` plugin, independently of whether a stream is live. It writes
`usage-YYYY-MM-DD.jsonl` beside existing activity files. The dashboard mounts
that shared directory read-only. The public activity reader only accepts
`activity-*.jsonl`; usage files are consumed separately by the metrics reader.

The hook supplies aggregate input/output/cache counts for a model attempt,
including tool continuations. One record is an attempt, not one API request.
Zero-token errors without usage are excluded, so attempt counts are not a
complete error/request counter. No prompts, responses, session keys, API
keys, commands, or file contents are written to usage files.

Routes retain their actual provider identifier, such as `cpa`, `openai`, and
`openai-codex`. Models are kept separately. Retries that report usage retain
their actual route/model. The stable event ID prevents replay from adding
usage twice. Collection starts when the plugin is installed; old transcripts
are not imported.

The Node 22 built-in SQLite module stores events, indexes, ingest cursors,
prices, and cursors. Events and cursors commit atomically;
restart, truncation, rotation, and partial writes are safe to replay. Metrics
persist under `METRICS_DATA_DIR`, a host-backed bind mount. No new npm
dependencies or native SQLite add-ons are required.

## Tokens and estimated price

The panel has 24-hour, 7-day, 30-day, and 90-day ranges, route/model filters,
stacked trend bars with tooltips, summary cards, and route/model tables.
Token totals equal fresh input + output + cache read + cache write. Daily
buckets use UTC and the browser displays local labels.

Prices are USD per million tokens, separately for each route/model and token
category. A nonzero OpenClaw configured rate can supply the initial estimate.
Zero-filled model templates are treated as unknown, not free. Administrator
rates override estimates at query time, including historical events. Explicit
zero rates are supported. Unknown prices remain visible as unpriced attempts
and are excluded from the known subtotal. These are estimates, not provider
invoices; OAuth/subscription traffic may have no per-token invoice.

## Public usage and recordings

Scene metric widgets publish local token totals only while a metric widget is
live. The source picker offers `tokens.today` and `tokens.7d`. Historical
`cpa.codex.*` widget identifiers remain readable so stored recordings and
layouts are valid; live legacy widgets receive unknown values and never poll
CPA. Existing recorded events retain their original values during replay.

The rate-limited line after a host reply reports today's tokens, estimated
costs, and paid fallback totals. It does not fetch or report remote quota.

## Verification

Server tests cover role/CSRF gates, removed endpoints returning 404, absence
of CPA network calls, replay-safe ingestion, pricing, and token widget events.
The browser checks cover administrator navigation, usage filters, responsive
layout, and the absence of CPA and subscription controls.

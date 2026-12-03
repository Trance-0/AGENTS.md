import { tokenTotals } from "../metrics/pool.js";

export const REFRESH_MS = 5 * 60 * 1000;
const TICK_MS = 30 * 1000;
const CPA_SOURCES = { "cpa.codex.5h": "fiveHour", "cpa.codex.week": "week" };

// Three significant figures, so token counters do not publish every tick of usage.
const roundTokens = value => (value < 1000 ? value : Number(value.toPrecision(3)));

export function metricValues(sources, { metrics, now }) {
  const values = {};
  const totals = [...sources].some(source => source.startsWith("tokens.")) ? tokenTotals(metrics, now) : null;
  for (const source of sources) {
    if (CPA_SOURCES[source]) {
      values[source] = { remainingPercent: null, resetAt: null, accounts: 0, total: 0, updatedAt: null };
    } else if (source === "tokens.today") values[source] = { tokens: roundTokens(totals.today) };
    else if (source === "tokens.7d") values[source] = { tokens: roundTokens(totals.week) };
  }
  return values;
}

export class MetricsBridge {
  // settings(): the scene settings' `metricRefresh` ({ minutes }); optional.
  constructor({ scene, broadcast, metrics, emit = () => {}, now = Date.now, settings = () => null }) {
    Object.assign(this, { scene, broadcast, metrics, emit, now, settings });
    this.lastCycle = 0;
    this.published = { recordingId: null, values: {} };
    this.running = null;
    scene.onChange(reason => { this.publish().catch(() => {}); if (this.sourcesInUse().size) this.cycle(); });
  }

  sourcesInUse() {
    return new Set((this.scene.liveWidgets() || []).filter(widget => widget.type === "metric").map(widget => widget.props.source));
  }

  // Publishes changed values for the sources in use; at most one event per call.
  async publish() {
    const active = this.broadcast.active;
    const sources = this.sourcesInUse();
    if (!active || !sources.size) return null;
    if (this.published.recordingId !== active.id) this.published = { recordingId: active.id, values: {} };
    const values = metricValues(sources, { metrics: this.metrics, now: this.now() });
    const changed = Object.fromEntries(Object.entries(values).filter(([source, value]) => JSON.stringify(this.published.values[source]) !== JSON.stringify(value)));
    if (!Object.keys(changed).length) return null;
    const event = this.scene.publish("dashboard", "metrics", "metrics", { values: changed }, { force: true });
    if (event) Object.assign(this.published.values, changed);
    return event;
  }

  // Publish local token totals. Legacy quota widgets receive empty values.
  refreshSettings() {
    const value = this.settings()?.metricRefresh;
    return { intervalMs: Number.isFinite(value?.minutes) ? value.minutes * 60000 : REFRESH_MS };
  }

  cycle() {
    if (this.running) return this.running;
    this.lastCycle = this.now();
    this.running = (async () => {
      const sources = this.sourcesInUse();
      if (!this.broadcast.active || !sources.size) return null;
      return this.publish();
    })().finally(() => { this.running = null; });
    return this.running;
  }

  // Ticks every 30 s and cycles once the configured interval has passed, so a
  // changed interval applies without a restart.
  due() { return this.now() - this.lastCycle >= this.refreshSettings().intervalMs; }

  start(tickMs = TICK_MS) {
    this.cycle().catch(() => {});
    const timer = setInterval(() => { if (this.due()) this.cycle().catch(() => {}); }, tickMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }
}

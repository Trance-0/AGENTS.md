import { formatTokens } from "../public/scene/format.js";

export const MIN_GAP_MS = 10_000;
const DAY = 86400000;
const PAID_ROUTE = route => route !== "cpa";

const money = value => (value < 0.01 && value > 0 ? "<$0.01" : `$${value.toFixed(2)}`);

export function usageText({ routes }) {
  const parts = [];
  const sum = (list, key) => list.reduce((total, row) => total + (row[key] ?? 0), 0);
  const paid = routes.filter(row => PAID_ROUTE(row.route));
  const tokens = sum(routes, "tokens"), paidTokens = sum(paid, "tokens");
  const priced = routes.filter(row => row.costUsd !== null), unpriced = sum(routes, "unpriced");
  const cost = priced.length ? `est. ${money(sum(priced, "costUsd"))}${unpriced ? ` known, ${unpriced} unpriced attempt${unpriced === 1 ? "" : "s"}` : ""}` : "est. cost unpriced";
  const paidCost = paid.some(row => row.costUsd !== null) ? `, est. ${money(sum(paid.filter(row => row.costUsd !== null), "costUsd"))}` : "";
  parts.push(`today ${formatTokens(tokens)} tokens, ${cost}; paid fallback ${formatTokens(paidTokens)} tokens${paidCost}`);
  return `Usage after reply: dashboard/usage — ${parts.join(" · ")}.`;
}

export class UsageLine {
  constructor({ broadcast, metrics, emit = () => {}, now = Date.now }) {
    Object.assign(this, { broadcast, metrics, emit, now });
    this.lastLine = 0;
    this.pending = null;
  }

  // Posts one line to `recordingId` if it is still live; null when skipped.
  after(recordingId) {
    if (!this.broadcast.active || this.broadcast.active.id !== recordingId) return Promise.resolve(null);
    if (this.pending || this.now() - this.lastLine < MIN_GAP_MS) return Promise.resolve(null);
    this.lastLine = this.now();
    this.pending = Promise.resolve().then(() => {
      try {
        const now = this.now();
        const routes = this.metrics.routeTotals(Math.floor(now / DAY) * DAY, now);
        const usage = {
          today: routes.map(({ route, tokens, costUsd }) => ({ route, tokens, costUsd })),
        };
        return this.broadcast.publish({ source: "dashboard", msg: usageText({ routes }), usage }, recordingId);
      } catch {
        this.emit({ source: "dashboard", level: "warn", msg: "Usage line skipped: dashboard/usage — metrics could not be read." });
        return null;
      } finally { this.pending = null; }
    });
    return this.pending;
  }
}

import { tokenTotals } from "./pool.js";

export function mountMetrics(app, { store, ...guards }) {
  const { requireAuth, requireAdmin, requireCsrf, isEnabled } = guards;
  const route = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
  const access = id => [requireAuth, requireAdmin, route(async (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!(await isEnabled(id))) return res.status(404).json({ error: "Metrics unavailable: dashboard/plugin access — panel is disabled." });
    next();
  })];
  app.get("/api/admin/metrics/usage", ...access("usage-metrics"), route((req, res) => res.json(store.report(req.query))));
  app.get("/api/admin/metrics/summary", ...access("usage-summary"), route(async (req, res) => {
    const now = Date.now();
    res.json({
      now, checkedAt: now,
      tokens: tokenTotals(store, now),
      note: "Token totals use UTC days and include cache tokens.",
    });
  }));
  app.put("/api/admin/metrics/pricing", ...access("usage-metrics"), requireCsrf, route((req, res) => {
    store.savePrice(req.body);
    res.json({ prices: store.prices() });
  }));
}

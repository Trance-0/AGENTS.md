import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mountMetrics } from "./metrics/routes.js";

test("local token metrics remain available and CPA management endpoints are removed", async () => {
  const app = express(); app.use(express.json());
  const allow = (_req, _res, next) => next();
  mountMetrics(app, {
    store: { tokensBetween: () => 42, report: () => ({ tokens: 42 }) },
    requireAuth: allow, requireAdmin: allow, requireCsrf: allow, isEnabled: async () => true,
    secrets: { read() { throw new Error("Retired CPA credentials must not be read"); } },
    fetcher() { throw new Error("Retired CPA monitor must not make requests"); },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const summary = await (await fetch(`${base}/api/admin/metrics/summary`)).json();
    assert.deepEqual(summary.tokens, { today: 42, week: 42, month: 42 });
    assert.equal(summary.codex, undefined);
    assert.equal(summary.cpa, undefined);
    for (const route of ["/api/admin/metrics/cpa", "/api/admin/metrics/cpa/refresh", "/api/admin/subscription"]) {
      for (const method of ["GET", "PUT", "POST", "DELETE"]) assert.equal((await fetch(base + route, { method })).status, 404);
    }
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

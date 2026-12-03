import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { MetricsStore } from "./metrics/store.js";
import { ingestUsage } from "./metrics/reader.js";
import { usageRecord, writeUsage } from "../openclaw-plugin/usage-log.js";

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-metrics-"));
  const logs = path.join(directory, "logs"); fs.mkdirSync(logs);
  return { directory, logs, close: () => fs.rmSync(directory, { recursive: true, force: true }) };
}
const sample = (overrides = {}) => ({ runId: "run-1", provider: "cpa", model: "claude-test", usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100 }, lastAssistant: { timestamp: Date.now(), usage: { input: 1, output: 1 }, stopReason: "stop" }, ...overrides });

test("usage exporter captures attempt totals and routes without conversation or credentials", () => {
  const event = sample({ prompt: "PRIVATE", assistantTexts: ["PRIVATE"], sessionId: "PRIVATE" });
  const config = { models: { providers: { cpa: { apiKey: "PRIVATE", models: [{ id: "claude-test", cost: { input: 3, output: 15, cacheRead: .3, cacheWrite: 3.75 } }] } } } };
  const record = usageRecord(event, { agentId: "main", sessionKey: "PRIVATE" }, config);
  assert.equal(record.total, 1800);
  assert.equal(record.input, 1000, "uses all tool-continuation calls, not lastAssistant usage");
  assert.ok(Math.abs(record.costUsd - .010935) < 1e-10);
  assert.ok(!JSON.stringify(record).includes("PRIVATE"));
  assert.equal(usageRecord(event, { agentId: "main" }, config).id, record.id);
  assert.equal(usageRecord(sample({ usage: undefined }), {}), null);
});

test("SQLite import is replay-safe across restart, partial lines, rotation and changed pricing", () => {
  const f = fixture(); let store = new MetricsStore(path.join(f.directory, "data"));
  try {
    const event = sample();
    writeUsage(f.logs, event, { agentId: "main" });
    writeUsage(f.logs, event, { agentId: "main" });
    assert.equal(ingestUsage(f.logs, store), 1);
    assert.equal(ingestUsage(f.logs, store), 0);
    let report = store.report(); assert.equal(report.summary.tokens, 1800); assert.equal(report.summary.costUsd, null); assert.equal(report.summary.unpriced, 1);
    store.savePrice({ route: "cpa", model: "claude-test", input: 3, output: 15, cacheRead: .3, cacheWrite: 3.75 });
    report = store.report(); assert.equal(report.summary.costUsd, .010935); assert.equal(report.summary.unpriced, 0);
    const row = usageRecord(sample({ runId: "two", provider: "openai", model: "gpt-test" }), { agentId: "relay" });
    const file = path.join(f.logs, fs.readdirSync(f.logs)[0]); const bytes = JSON.stringify(row) + "\n";
    fs.appendFileSync(file, bytes.slice(0, 10)); assert.equal(ingestUsage(f.logs, store), 0);
    store.close(); store = new MetricsStore(path.join(f.directory, "data"));
    fs.appendFileSync(file, bytes.slice(10)); assert.equal(ingestUsage(f.logs, store), 1);
    assert.equal(store.report().summary.tokens, 3600); assert.equal(store.report().summary.unpriced, 1);
    assert.equal(store.report({ route: "openai" }).summary.tokens, 1800);
    assert.equal(store.report({ model: "gpt-test" }).routes.length, 1);
    assert.equal(store.report().models.length, 2);
    fs.writeFileSync(file, bytes); assert.equal(ingestUsage(f.logs, store), 0, "truncated/replayed event cannot double count");
    fs.renameSync(file, file + ".old"); fs.writeFileSync(file, bytes); assert.equal(ingestUsage(f.logs, store), 0);
    assert.throws(() => store.savePrice({ route: "cpa", model: "test", input: -1 }), /prices/);
    assert.throws(() => store.report({ days: "NaN" }), /supported time range/);
    assert.throws(() => store.report({ route: "' OR 1=1" }), /valid route/);
    assert.equal(store.ingest({ ...row, id: "c".repeat(64), input: Infinity }), false);
    store.transaction(() => { assert.equal(store.ingest({ ...row, id: "d".repeat(64) }), true); });
    assert.throws(() => store.transaction(() => { store.ingest({ ...row, id: "e".repeat(64) }); throw new Error("abort"); }), /abort/);
    assert.equal(store.report().summary.attempts, 3);
  } finally { store.close(); f.close(); }
});

test("an OpenClaw output hook exports usage even without an active broadcast", async () => {
  const f = fixture();
  try {
    const { default: register } = await import("../openclaw-plugin/index.js");
    const tokenFile = path.join(f.directory, "token"); fs.writeFileSync(tokenFile, "fixture-stream-token");
    const hooks = new Map();
    register({ pluginConfig: { endpoint: "http://127.0.0.1:1", tokenFile, activityDir: f.logs }, config: {}, logger: { warn() {} }, on: (name, handler) => hooks.set(name, handler), registerTool() {} });
    // No session context means the public stream handler exits immediately;
    // metering must still consume the provider's usage independently.
    await hooks.get("llm_output")(sample(), { agentId: "main" });
    const store = new MetricsStore(path.join(f.directory, "data"));
    try { assert.equal(ingestUsage(f.logs, store), 1); assert.equal(store.report().summary.tokens, 1800); }
    finally { store.close(); }
  } finally { f.close(); }
});

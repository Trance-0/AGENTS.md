// Generated from PCP adapters/opencode/session-manager. Change the source in PCP.
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// lib/session-manager-common.ts
import { tool } from "@opencode-ai/plugin";
import * as Index from "./index-store.ts";
import * as DB from "./db.ts";
import * as Identity from "./project-identity.ts";
import * as Desktop from "./desktop.ts";
import * as Registry from "./registry.ts";

// lib/pcp.ts
var pcp_exports = {};
__export(pcp_exports, {
  MAX_CONTENT_CHARS: () => MAX_CONTENT_CHARS,
  MAX_MESSAGES_PER_REQUEST: () => MAX_MESSAGES_PER_REQUEST,
  appendMessages: () => appendMessages,
  ensureProject: () => ensureProject,
  ensureSession: () => ensureSession,
  lookupSession: () => lookupSession,
  mergeMessages: () => mergeMessages,
  probe: () => probe,
  resolveConfig: () => resolveConfig,
  saveConfig: () => saveConfig,
  syncContext: () => syncContext
});
import fsp from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
var configPath = path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "opencode", "pcp.json");
var MAX_MESSAGES_PER_REQUEST = 50;
var MAX_CONTENT_CHARS = 1e5;
async function readJSON(file) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch {
    return null;
  }
}
async function resolveConfig() {
  const own = await readJSON(configPath);
  const baseURL = typeof own?.baseURL === "string" ? own.baseURL.trim().replace(/\/+$/, "") : "";
  return {
    baseURL,
    scopedToken: typeof own?.scopedToken === "string" ? own.scopedToken.trim() : "",
    exportDir: typeof own?.exportDir === "string" ? own.exportDir.trim() : ""
  };
}
async function saveConfig(patch) {
  const current = await readJSON(configPath) ?? {};
  const next = { ...current, ...patch };
  await fsp.mkdir(path.dirname(configPath), { recursive: true });
  await fsp.writeFile(configPath, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 384 });
  return resolveConfig();
}
async function call(url, token, method, body) {
  const response = await fetch(url, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(3e4),
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...body === void 0 ? {} : { "content-type": "application/json" }
    },
    body: body === void 0 ? void 0 : JSON.stringify(body)
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: text };
  }
  if (!response.ok)
    throw new Error(`PCP ${method} failed (${response.status}): ${parsed?.error ?? text}`);
  return parsed;
}
async function manager(config, method, route, body) {
  if (!config.baseURL || !config.scopedToken) {
    throw new Error("PCP is not configured \u2014 set the base URL and scoped token on the Session Manager settings tab");
  }
  return await call(`${config.baseURL}/api/v1${route}`, config.scopedToken, method, body);
}
async function ensureSession(config, externalKey, title, mode = "exact") {
  return manager(config, "POST", "/manager/sessions", { external_key: externalKey, title, mode });
}
async function lookupSession(config, externalKey) {
  return manager(
    config,
    "GET",
    `/manager/sessions/by-key/${encodeURIComponent(externalKey)}`
  );
}
async function appendMessages(config, sessionID, accessToken, messages) {
  if (!accessToken) {
    throw new Error("PCP did not return a session access token \u2014 the scoped token needs the mint_tokens permission");
  }
  if (messages.length === 0)
    return null;
  return call(
    `${config.baseURL}/api/v1/agent/sessions/${encodeURIComponent(sessionID)}/messages`,
    accessToken,
    "POST",
    { messages }
  );
}
async function probe(config) {
  return manager(config, "GET", "/manager/tree");
}
function ensureProject(config, body) {
  return manager(config, "POST", "/manager/projects", body);
}
function syncContext(config, externalKey, body) {
  return manager(config, "PATCH", `/manager/sessions/by-key/${encodeURIComponent(externalKey)}/context`, body);
}
function mergeMessages(config, externalKey, device, messages) {
  return manager(config, "POST", `/manager/sessions/by-key/${encodeURIComponent(externalKey)}/merge-messages`, { device_id: device, messages });
}

// lib/session-manager-common.ts
import * as Logs from "./logs.ts";
import * as Archive from "./archive.ts";
import * as Progress from "./progress.ts";
import * as Transfer from "./session-transfer.ts";
import * as DirectorySync from "./directory-sync.ts";
import { LARGE_FILE_BYTES, readTurns, scanAll } from "./sources.ts";
import { local as localDevice } from "./device.ts";
import { DATA_DIR } from "./paths.ts";
import path2 from "node:path";
import fsp2 from "node:fs/promises";
var PLUGIN_ID = "session-manager";
var SWEEP_KEY = Symbol.for("@dsh/opencode-session-manager-sweep");
var MAX_TURNS = 4e3;
var RESCAN_INTERVAL_MS = 10 * 60 * 1e3;
var EXPORT_DIR = path2.join(DATA_DIR, "session-exports");
function summarize(entry) {
  return {
    key: entry.key,
    kind: entry.kind,
    device: entry.device,
    title: entry.title,
    // The name the originating tool shows, when it keeps one of its own.
    // Codex titles a thread with a summary that never appears in the
    // transcript, so without this the session is unfindable by the only name
    // the user knows it by.
    sourceTitle: entry.sourceTitle ?? null,
    directory: entry.directory,
    remote: entry.remote ?? null,
    branch: entry.branch ?? null,
    model: entry.model || null,
    modified: new Date(entry.modified).toISOString(),
    sizeKB: Math.round(entry.size / 1024),
    imported: entry.imported ? entry.imported.sessionID : null,
    project: entry.imported ? entry.imported.projectID : null,
    conflict: entry.conflict ?? null,
    missing: entry.missing ?? false
  };
}
var SOURCE_LABEL = {
  opencode: "opencode",
  claude: "Claude Code",
  codex: "Codex",
  dsh: "dsh"
};
var PROJECT_STATUS = ["conflict", "pending", "synced"];
function projectStatus(state) {
  if (state.conflicts > 0)
    return "conflict";
  if (state.pending > 0)
    return "pending";
  return "synced";
}
var REVIEW_STATE = ["rewritten", "grown", "pending", "empty"];
var REVIEW_LIMIT = 200;
function reviewState(entry) {
  if (entry.conflict === "rewritten")
    return "rewritten";
  if (entry.conflict === "grown")
    return "grown";
  if (entry.emptyAt === entry.fingerprint)
    return "empty";
  return "pending";
}
function normalize(directory) {
  return directory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
function splitInput(input) {
  if (!input)
    return ["", ""];
  const at = input.indexOf("=");
  if (at === -1)
    return [input.trim(), ""];
  return [input.slice(0, at).trim(), input.slice(at + 1).trim()];
}

// lib/pcp-project-sync.ts
import crypto from "node:crypto";

// lib/pcp-redact.ts
var patterns = [
  [/-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/g, "<REDACTED:private_key>"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer <REDACTED>"],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+(@)/gi, "$1<REDACTED>$2"],
  [/\bpcps_[0-9a-f]{16,}\b/g, "<REDACTED>"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "<REDACTED>"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, "<REDACTED>"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, "<REDACTED>"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "<REDACTED>"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "<REDACTED>"],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g, "<REDACTED>"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<REDACTED:jwt>"],
  [/\b((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, "$1<REDACTED>"],
  [/\b(api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|pwd|passphrase)("?\s*[:=]\s*"?)([^\s"',]{6,})/gi, "$1$2<REDACTED>"]
];
function redactForPcp(value) {
  for (const [pattern, replacement] of patterns)
    value = value.replace(pattern, replacement);
  return value;
}

// lib/pcp-project-sync.ts
function messagesWithIdentity(entry, turns) {
  const seen = /* @__PURE__ */ new Map();
  return turns.map((turn) => {
    const hash = crypto.createHash("sha256").update(JSON.stringify([entry.kind, entry.nativeID, turn.role, turn.time ?? null, turn.text])).digest("hex");
    const occurrence = seen.get(hash) || 0;
    seen.set(hash, occurrence + 1);
    return {
      external_id: `${hash}:${occurrence}`,
      role: turn.role,
      content: redactForPcp(turn.text).slice(0, MAX_CONTENT_CHARS),
      provider: entry.kind,
      base_model: entry.model || void 0,
      ...turn.time && Number.isFinite(turn.time) && turn.time >= 9466848e5 ? { provider_timestamp: new Date(turn.time).toISOString() } : {}
    };
  });
}
function projectRegistration(entry, identity) {
  const directory = identity.directory;
  const realDirectory = (directory.startsWith("/") || /^[A-Za-z]:\//.test(directory)) && !directory.includes("/.codex/worktrees/") && !directory.includes("/session-manager/projects/");
  const kind = /^[A-Za-z]:\//.test(directory) ? "windows" : directory.startsWith("/Users/") ? "macos" : "linux";
  return {
    canonical_key: identity.remote ? `git:${identity.remote.toLowerCase()}` : `name:${identity.name.toLowerCase()}`,
    display_name: identity.name,
    ...identity.remote ? { git_remotes: [`https://${identity.remote}`] } : {},
    ...realDirectory ? { workspace: {
      device_id: entry.device,
      device_kind: kind,
      directory,
      ...entry.branch ? { default_branch: entry.branch } : {},
      seen_at: new Date(entry.modified).toISOString()
    } } : {}
  };
}
async function pushTranscript(entry, config, turns, identity, force) {
  const externalKey = `${entry.device}:${entry.kind}:${entry.nativeID}`;
  const previous = entry.pcp;
  if (!turns.length)
    return { key: entry.key, externalKey, status: "empty" };
  if (previous && !force && turns.length < previous.turns)
    throw new Error(`Transcript cannot sync: session-manager/PCP source identity \u2014 ${entry.key} was rewritten; review it before forcing a replay`);
  const remote = await ensureSession(config, externalKey, entry.title, "exact");
  const registered = await ensureProject(config, projectRegistration(entry, identity));
  const context = await syncContext(config, externalKey, {
    project_id: registered.project.id,
    context_title: entry.sourceTitle || entry.title,
    updated_at: new Date(entry.modified).toISOString(),
    device_id: entry.device
  });
  const all = messagesWithIdentity(entry, turns);
  const start = force || previous?.identityVersion !== 2 ? 0 : previous.turns;
  let added = 0;
  for (let offset = start; offset < all.length; offset += MAX_MESSAGES_PER_REQUEST) {
    const result = await mergeMessages(config, externalKey, entry.device, all.slice(offset, offset + MAX_MESSAGES_PER_REQUEST));
    added += result.appended;
  }
  entry.pcp = {
    identityVersion: 2,
    sessionID: remote.session_id,
    accessToken: remote.access_token ?? previous?.accessToken,
    turns: turns.length,
    fingerprint: entry.fingerprint,
    pushedAt: Date.now()
  };
  return {
    key: entry.key,
    externalKey,
    status: added ? "pushed" : "up-to-date",
    sessionID: remote.session_id,
    projectID: registered.project.id,
    turns: turns.length,
    added,
    conflicts: context.conflicts
  };
}

// lib/session-manager-operations.ts
function createSessionOperations(log, sweepState, directory) {
  async function projectBacklog(projects) {
    const state = /* @__PURE__ */ new Map();
    const byDirectory = /* @__PURE__ */ new Map();
    for (const project of projects) {
      state.set(project.id, { pending: 0, conflicts: 0, imported: 0 });
      for (const directory2 of [project.worktree, ...project.directories]) {
        if (directory2)
          byDirectory.set(normalize(directory2), project.id);
      }
    }
    const index = await Index.load().catch(() => null);
    if (!index)
      return state;
    for (const entry of Object.values(index.entries)) {
      if (entry.missing)
        continue;
      const projectID = entry.imported?.projectID ?? byDirectory.get(normalize(entry.directory));
      const counts = projectID ? state.get(projectID) : void 0;
      if (!counts)
        continue;
      if (entry.conflict)
        counts.conflicts++;
      else if (entry.imported)
        counts.imported++;
      else if (entry.emptyAt !== entry.fingerprint)
        counts.pending++;
    }
    return state;
  }
  async function resolverFor(index) {
    const resolver = Identity.createResolver();
    await resolver.learn(Object.values(index.entries));
    return resolver;
  }
  async function importOne(entry, resolver, force) {
    const turns = (await readTurns(entry, LARGE_FILE_BYTES)).slice(0, MAX_TURNS);
    if (turns.length === 0) {
      entry.emptyAt = entry.fingerprint;
      return { key: entry.key, status: "empty" };
    }
    delete entry.emptyAt;
    const target = await resolver.identify(entry.directory || directory);
    const db = DB.open();
    try {
      if (entry.imported && !force && !entry.conflict && DB.sessionExists(db, entry.imported.sessionID)) {
        return { key: entry.key, status: "skipped", sessionID: entry.imported.sessionID };
      }
      if (entry.imported && entry.conflict === "grown" && DB.sessionExists(db, entry.imported.sessionID)) {
        const already = entry.imported.turns;
        const tail = turns.slice(already);
        if (tail.length === 0) {
          entry.imported.fingerprint = entry.fingerprint;
          delete entry.conflict;
          return { key: entry.key, status: "up-to-date", sessionID: entry.imported.sessionID };
        }
        const added = DB.appendTurns(db, {
          sessionID: entry.imported.sessionID,
          target,
          turns: tail,
          model: entry.model,
          source: entry.kind
        });
        entry.imported.turns = turns.length;
        entry.imported.fingerprint = entry.fingerprint;
        delete entry.conflict;
        log("info", `merged ${added} new turns into ${entry.imported.sessionID}`, { key: entry.key });
        return { key: entry.key, status: "merged", sessionID: entry.imported.sessionID, added };
      }
      const branched = Boolean(entry.imported);
      const result = DB.importSession(db, {
        target,
        // The tool's own name when it has one: Codex writes a short summary
        // like "Debug slow Python extension load", which is far better than
        // the raw first prompt this otherwise falls back to. Both are kept —
        // `sourceTitle` below preserves the original regardless.
        title: entry.sourceTitle || entry.title,
        turns,
        created: entry.created,
        model: entry.model,
        source: entry.kind,
        sourceID: entry.nativeID,
        device: entry.device,
        branch: entry.branch,
        sourceTitle: entry.sourceTitle
      });
      entry.imported = {
        sessionID: result.sessionID,
        projectID: result.projectID,
        projectSource: target.source,
        fingerprint: entry.fingerprint,
        turns: turns.length,
        importedAt: Date.now(),
        device: entry.device
      };
      delete entry.conflict;
      log("info", `imported ${entry.key} as ${result.sessionID}`, { turns: turns.length, project: target.projectID });
      return {
        key: entry.key,
        status: branched ? "branched" : "imported",
        sessionID: result.sessionID,
        projectID: result.projectID,
        projectSource: target.source,
        turns: turns.length
      };
    } finally {
      db.close();
    }
  }
  async function pushOne(entry, config, force) {
    const turns = (await readTurns(entry, LARGE_FILE_BYTES)).slice(0, MAX_TURNS);
    const identity = await Identity.resolve({ directory: entry.directory, recordedRemote: entry.remote });
    const result = await pushTranscript(entry, config, turns, identity, force);
    if ("added" in result && (result.added ?? 0) > 0)
      log("info", `pushed ${result.added} turns of ${entry.key} to ${result.sessionID}`);
    return result;
  }
  function pendingImports(index, source) {
    return Object.values(index.entries).filter((entry) => !entry.missing).filter((entry) => source ? entry.kind === source : true).filter((entry) => entry.emptyAt !== entry.fingerprint).filter((entry) => !entry.imported || entry.conflict).sort((a, b) => b.modified - a.modified);
  }
  function pendingPushes(index) {
    return Object.values(index.entries).filter((entry) => !entry.missing).filter((entry) => !entry.pcp || entry.pcp.fingerprint !== entry.fingerprint).sort((a, b) => b.modified - a.modified);
  }
  async function importBatch(index, planned, progress, aborted) {
    const tally = { imported: 0, merged: 0, branched: 0, skipped: 0, empty: 0, failed: 0 };
    const failures = [];
    const resolver = await resolverFor(index);
    for (const [position, entry] of planned.entries()) {
      if (aborted?.())
        break;
      progress?.(position + 1, planned.length, tally);
      try {
        const result = await importOne(entry, resolver, false);
        if (result.status === "empty")
          tally.empty++;
        else if (result.status === "merged")
          tally.merged++;
        else if (result.status === "branched")
          tally.branched++;
        else if (result.status === "imported")
          tally.imported++;
        else
          tally.skipped++;
      } catch (error) {
        tally.failed++;
        const message = error instanceof Error ? error.message : String(error);
        failures.push({ key: entry.key, error: message });
        log("warn", `import failed for ${entry.key}: ${message}`);
      }
      if (position % 20 === 19)
        await Index.save(index);
    }
    await Index.save(index);
    log("info", "sync complete", { ...tally });
    return { tally, failures };
  }
  async function pushBatch(index, config, planned, progress, aborted) {
    const tally = { pushed: 0, "up-to-date": 0, empty: 0, failed: 0 };
    const results = [];
    for (const [position, entry] of planned.entries()) {
      if (aborted?.())
        break;
      progress?.(position + 1, planned.length, tally);
      try {
        const result = await pushOne(entry, config, false);
        tally[result.status] = (tally[result.status] ?? 0) + 1;
        results.push(result);
      } catch (error) {
        tally.failed++;
        const message = error instanceof Error ? error.message : String(error);
        results.push({ key: entry.key, status: "failed", error: message });
        log("warn", `PCP push failed for ${entry.key}: ${message}`);
      }
      if (position % 20 === 19)
        await Index.save(index);
    }
    await Index.save(index);
    log("info", "PCP sync complete", { ...tally });
    return { tally, results };
  }
  async function archiveBatch(file, planned, progress, aborted) {
    return Transfer.exportLocal(file, planned, progress, aborted);
  }
  async function legacyArchiveBatch(file, planned, progress, aborted) {
    const written = [];
    const failures = [];
    const device = await localDevice();
    const result = await Archive.writeTarGz(
      file,
      async function* () {
        for (const [position, entry] of planned.entries()) {
          if (aborted?.())
            break;
          progress?.(position + 1, planned.length);
          let turns;
          try {
            turns = (await readTurns(entry, LARGE_FILE_BYTES)).slice(0, MAX_TURNS);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            failures.push({ key: entry.key, error: message });
            log("warn", `archive failed for ${entry.key}: ${message}`);
            continue;
          }
          if (turns.length === 0)
            continue;
          const name = `sessions/${entry.kind}/${entry.nativeID}.json`;
          written.push({ key: entry.key, name, turns: turns.length });
          yield {
            name,
            mtime: entry.modified,
            data: JSON.stringify({ session: summarize(entry), turns }, null, 2)
          };
        }
        yield {
          name: "manifest.json",
          data: JSON.stringify(
            {
              version: 1,
              exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
              device: { id: device.id, hostname: device.hostname },
              sessions: written.length,
              failures,
              files: written
            },
            null,
            2
          )
        };
      }()
    );
    log("info", `archived ${written.length} sessions to ${file}`, { bytes: result.bytes });
    return { file, ...result, sessions: written.length, failures };
  }
  async function importArchive(file, handle) {
    return Transfer.importLocal(file, handle);
  }
  async function legacyImportArchive(file, handle) {
    const tally = { imported: 0, merged: 0, skipped: 0, empty: 0, failed: 0 };
    const index = await Index.load();
    const resolver = await resolverFor(index);
    let total = 0;
    for await (const entry of Archive.readTarGz(file)) {
      if (entry.name !== "manifest.json")
        total++;
    }
    handle.step(0, total, `Importing ${total} sessions from ${path2.basename(file)}`);
    handle.log(`reading ${file}`);
    let done = 0;
    for await (const file_ of Archive.readTarGz(file)) {
      if (file_.name === "manifest.json")
        continue;
      done++;
      let parsed;
      try {
        parsed = JSON.parse(file_.data.toString("utf8"));
      } catch {
        tally.failed++;
        handle.log(`${file_.name}: not valid JSON`, "warn");
        continue;
      }
      const descriptor = parsed.session ?? {};
      const key = typeof descriptor.key === "string" ? descriptor.key : "";
      const turns = (parsed.turns ?? []).filter(
        (turn) => (turn?.role === "user" || turn?.role === "assistant") && typeof turn.text === "string"
      );
      if (!key) {
        tally.failed++;
        handle.log(`${file_.name}: no session key`, "warn");
        continue;
      }
      handle.step(done, total, `Importing ${done}/${total}: ${String(descriptor.title ?? key).slice(0, 60)}`);
      if (turns.length === 0) {
        tally.empty++;
        continue;
      }
      const existing = index.entries[key];
      const entry = existing ?? {
        key,
        kind: descriptor.kind ?? "claude",
        nativeID: String(descriptor.key ?? key).split(":").slice(1).join(":") || key,
        file: `${file}!${file_.name}`,
        directory: typeof descriptor.directory === "string" ? descriptor.directory : "",
        remote: descriptor.remote ?? null,
        branch: descriptor.branch ?? null,
        device: typeof descriptor.device === "string" ? descriptor.device : "archive",
        title: typeof descriptor.title === "string" ? descriptor.title : key,
        sourceTitle: descriptor.sourceTitle ?? null,
        model: typeof descriptor.model === "string" ? descriptor.model : "",
        created: Date.parse(String(descriptor.created ?? "")) || file_.mtime || Date.now(),
        modified: Date.parse(String(descriptor.modified ?? "")) || file_.mtime || Date.now(),
        size: file_.data.length,
        fingerprint: `${file_.data.length}:${file_.mtime ?? 0}`,
        missing: true
      };
      try {
        const already = entry.imported;
        const db = DB.open();
        try {
          const live = already && DB.sessionExists(db, already.sessionID);
          if (live && turns.length <= already.turns) {
            tally.skipped++;
            continue;
          }
          if (live) {
            const added = DB.appendTurns(db, {
              sessionID: already.sessionID,
              target: await resolver.identify(entry.directory || directory),
              turns: turns.slice(already.turns),
              model: entry.model,
              source: entry.kind
            });
            already.turns = turns.length;
            tally.merged++;
            handle.log(`merged ${added} new turns into ${already.sessionID}`);
          } else {
            const target = await resolver.identify(entry.directory || directory);
            const result = DB.importSession(db, {
              target,
              title: entry.sourceTitle || entry.title,
              turns,
              created: entry.created,
              model: entry.model,
              source: entry.kind,
              sourceID: entry.nativeID,
              device: entry.device,
              branch: entry.branch,
              sourceTitle: entry.sourceTitle
            });
            entry.imported = {
              sessionID: result.sessionID,
              projectID: result.projectID,
              projectSource: target.source,
              fingerprint: entry.fingerprint,
              turns: turns.length,
              importedAt: Date.now(),
              device: entry.device
            };
            tally.imported++;
          }
        } finally {
          db.close();
        }
        index.entries[key] = entry;
      } catch (error) {
        tally.failed++;
        const message = error instanceof Error ? error.message : String(error);
        handle.log(`${key}: ${message}`, "error");
        log("warn", `archive import failed for ${key}: ${message}`);
      }
      if (done % 20 === 0)
        await Index.save(index);
    }
    await Index.save(index);
    log("info", `archive import complete from ${file}`, { ...tally });
    return tally;
  }
  async function sweep(reason) {
    if (reason !== "manual" && (await DirectorySync.config()).mode === "directory")
      return null;
    if (!Registry.isEnabled(PLUGIN_ID))
      return null;
    if (sweepState.running)
      return null;
    const forced = reason === "manual" || reason === "load";
    const now = Date.now();
    if (!forced && now - sweepState.last < RESCAN_INTERVAL_MS)
      return null;
    sweepState.running = true;
    try {
      const device = await localDevice();
      const index = await Index.load();
      const scanned = await scanAll();
      const diff = Index.reconcile(index, scanned, device.id);
      await Index.save(index);
      sweepState.last = Date.now();
      const changed = diff.added.length + diff.grown.length + diff.rewritten.length;
      if (changed > 0 || reason === "manual") {
        log(
          "info",
          `${reason} scan: ${scanned.length} transcripts, ${diff.added.length} new, ${diff.grown.length} grown, ${diff.rewritten.length} rewritten`
        );
      }
      const counts = Index.stats(index);
      const pending = counts.total - counts.imported;
      if (pending > 0 && changed > 0) {
        log("info", `${pending} transcripts are not yet imported \u2014 run session_sync_all to bring them in`);
      }
      return { scanned: scanned.length, ...diff };
    } catch (error) {
      log("warn", `scan failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      sweepState.running = false;
    }
  }
  return { projectBacklog, resolverFor, importOne, pushOne, pendingImports, pendingPushes, importBatch, pushBatch, archiveBatch, legacyArchiveBatch, importArchive, legacyImportArchive, sweep };
}

// lib/session-manager-panel.ts
function registerSessionPanel(operations, log, client) {
  const { projectBacklog, resolverFor, importOne, pushOne, pendingImports, pendingPushes, importBatch, pushBatch, archiveBatch, legacyArchiveBatch, importArchive, legacyImportArchive, sweep } = operations;
  Registry.register({
    id: "session-manager",
    title: "Session Manager",
    description: "Index Claude Code, Codex and dsh transcripts and import them into opencode.",
    async settings() {
      const syncConfig = await DirectorySync.config();
      const config = await pcp_exports.resolveConfig();
      const index = await Index.load();
      const counts = Index.stats(index);
      const pending = counts.total - counts.imported - counts.empty;
      const unpushed = Object.values(index.entries).filter(
        (entry) => !entry.missing && (!entry.pcp || entry.pcp.fingerprint !== entry.fingerprint)
      ).length;
      return [
        { group: "Directory sync", expanded: true, key: "sync.directory", label: "Sync folder", type: "string", value: syncConfig.directory },
        {
          group: "Directory sync",
          key: "sync.mode",
          label: "Sync mode",
          type: "select",
          value: syncConfig.mode,
          options: [{ value: "manual", label: "Manual \u2014 no active merge" }, { value: "local", label: "Local only \u2014 merge local AI agent stores" }, { value: "directory", label: "Directory \u2014 merge configured folder only" }, { value: "auto", label: "Auto \u2014 local agents and optional directory" }],
          description: "Directory layout: projects/<name-id>/imported/<session-id>/<device-revision>.json; retained conflicts, raw provider records and operation history are content-addressed under history/. One-time .tar.gz export is separate. The remote folder defaults to blank."
        },
        { group: "Directory sync", key: "sync-directory", label: "Sync / read folder now", type: "action", action: "sync-directory" },
        // Indexing is maintenance, so it lives with the settings rather than
        // on the Info tab, which is for reading.
        {
          key: "scan",
          label: "Rescan stores",
          type: "action",
          action: "scan",
          description: `Re-reads the Claude Code, Codex and dsh stores. Runs on its own after a session finishes and every ${RESCAN_INTERVAL_MS / 6e4} minutes; this forces one now. Currently ${counts.total} transcripts, ${counts.imported} imported.`
        },
        // Importing and pushing are the plugin's two bulk operations, and both
        // were previously reachable only by asking a model to call the tool.
        // They are the reason the settings page exists, so they belong here.
        {
          group: "Import from Claude Code, Codex and dsh",
          expanded: true,
          key: "import-all",
          label: pending > 0 ? `Import ${pending} pending sessions` : "Import pending sessions",
          type: "action",
          action: "import-all",
          description: pending > 0 ? `${pending} indexed transcripts are not in opencode yet. Importing scans first, then writes every one of them into opencode's database; sessions with fewer than two turns are skipped.` : "Every indexed transcript is already in opencode. Rescan first if a new one should have appeared."
        },
        // The offline destination. Unlike PCP this needs no server, which is
        // what makes it the one usable as a backup or to carry work onto a
        // machine that has nothing set up yet.
        {
          group: "Export to a local archive",
          expanded: true,
          key: "exportDir",
          label: "Archive folder",
          type: "string",
          value: config.exportDir,
          placeholder: EXPORT_DIR,
          description: `Where the .tar.gz is written. Empty uses ${EXPORT_DIR}.`
        },
        {
          group: "Export to a local archive",
          key: "archive-all",
          label: "Export complete session history to .tar.gz",
          type: "action",
          action: "archive-all",
          description: "Exports native and imported OpenCode sessions, messages, tool records, events, source payloads and retained revisions. Unavailable source pointers remain recorded."
        },
        {
          group: "Export to a local archive",
          key: "import-archive",
          label: "Import from .tar.gz\u2026",
          type: "action",
          action: "import-archive",
          prompt: "Path to the archive. Leave empty for the newest one in the folder above.",
          description: "Imports a full-history version 2 archive. Stable record IDs merge duplicates; newer revisions update records while both histories are retained. Older text-only archives require a fresh export."
        },
        {
          group: "Export to PCP",
          expanded: true,
          key: "baseURL",
          label: "PCP base URL",
          type: "string",
          value: config.baseURL,
          placeholder: "https://\u2026"
        },
        {
          group: "Export to PCP",
          key: "scopedToken",
          label: "PCP scoped token",
          type: "string",
          value: config.scopedToken,
          secret: true,
          placeholder: "pcp_\u2026"
        },
        {
          group: "Export to PCP",
          key: "export-all",
          label: unpushed > 0 ? `Push ${unpushed} sessions to PCP` : "Push sessions to PCP",
          type: "action",
          action: "export-all",
          description: unpushed > 0 ? `${unpushed} transcripts have not reached PCP, or grew since they last did. Each resumes from its own remote cursor, so only the new turns are uploaded.` : "Every indexed transcript has reached PCP at its current length."
        }
      ];
    },
    async update(key, value) {
      const text = String(value).trim();
      if (key === "sync.directory") {
        await DirectorySync.configure({ directory: text });
        return;
      }
      if (key === "sync.mode") {
        await DirectorySync.configure({ mode: text });
        return;
      }
      if (key === "exportDir") {
        await pcp_exports.saveConfig({ exportDir: text });
        return;
      }
      if (key !== "baseURL" && key !== "scopedToken")
        throw new Error(`unknown setting: ${key}`);
      if (!text)
        throw new Error(`${key} cannot be empty`);
      await pcp_exports.saveConfig({ [key]: text });
    },
    async status() {
      const index = await Index.load();
      const counts = Index.stats(index);
      const device = await localDevice();
      let live = { sessions: 0, projects: 0, bySource: {} };
      try {
        const db = DB.open(true);
        try {
          live = DB.counts(db);
        } finally {
          db.close();
        }
      } catch {
      }
      const native = live.bySource.opencode ?? 0;
      return [
        { label: "sources", value: counts.total, tone: "muted" },
        { label: "imported", value: counts.imported, tone: counts.imported > 0 ? "ok" : "muted" },
        { label: "pending", value: counts.total - counts.imported - counts.empty, tone: counts.total - counts.imported - counts.empty > 0 ? "warn" : "muted" },
        { label: "conflicts", value: counts.conflicts, tone: counts.conflicts > 0 ? "error" : "muted" },
        { label: "opencode sessions", value: live.sessions, tone: "ok" },
        { label: "native", value: native, tone: "muted" },
        { label: "projects", value: live.projects, tone: "muted" },
        { label: "device", value: device.id, tone: "muted" }
      ];
    },
    /**
     * The Info tab: search, the pending queue, and the projects tree.
     *
     * The pending table is deliberately not a second copy of the tree. The tree
     * answers "where is this session"; the table answers "what still has to be
     * reviewed", which is a homogeneous list of the same four facts per row —
     * exactly the shape cards are worst at and a table is for.
     */
    async panels() {
      let projects = [];
      try {
        const db = DB.open(true);
        try {
          projects = DB.listProjects(db);
        } finally {
          db.close();
        }
      } catch {
      }
      const backlog = await projectBacklog(projects);
      const mergeTargets = projects.map((project) => ({
        value: project.id,
        label: `${project.name} (${project.sessions})`
      }));
      const index = await Index.load().catch(() => null);
      const review = index ? Object.values(index.entries).filter((entry) => !entry.missing).filter((entry) => entry.conflict || !entry.imported).sort((a, b) => b.modified - a.modified) : [];
      return [
        {
          key: "review",
          type: "table",
          noun: "session",
          title: "Pending review",
          description: review.length ? `${review.length} transcripts are not in opencode at their current length. Import one to bring it in, or read it first to see what it holds.` : "Every indexed transcript is in opencode at its current length.",
          columns: [
            { label: "state" },
            { label: "source" },
            { label: "size", align: "right" },
            { label: "modified" },
            { label: "device" }
          ],
          // The same vocabulary the projects tree uses, so "pending" means one
          // thing across the page.
          filters: [...REVIEW_STATE],
          empty: "Nothing pending \u2014 every transcript is imported and unchanged since.",
          action: "import-all",
          items: review.slice(0, REVIEW_LIMIT).map((entry) => {
            const state = reviewState(entry);
            const tone = state === "rewritten" ? "error" : state === "empty" ? "muted" : "warn";
            return {
              title: entry.sourceTitle || entry.title || "(untitled)",
              subtitle: entry.directory || void 0,
              group: state,
              tone,
              fields: [
                { label: "state", value: state, tone },
                { label: "source", value: SOURCE_LABEL[entry.kind] ?? entry.kind },
                { label: "size", value: entry.size < 1024 ? `${entry.size} B` : `${Math.round(entry.size / 1024)} KB` },
                { label: "modified", value: new Date(entry.modified).toISOString().slice(0, 16).replace("T", " ") },
                { label: "device", value: entry.device || "\u2014" }
              ],
              // An empty source has nothing to import, so it gets no button
              // that could only report having done nothing.
              controls: state === "empty" ? [] : [{ type: "button", action: "import-one", label: "Import", input: entry.key }]
            };
          })
        },
        {
          key: "projects",
          type: "tree",
          title: "Projects",
          description: `${projects.length} projects across ${projects.reduce((n, p) => n + p.sessions, 0)} opencode sessions. Expand a project to load its sessions; each card is labelled with the source it came from. Use the \u22EF menu to rename a project, add a directory, or merge it into another.`,
          items: [],
          // Which projects still owe work, without expanding each one. The
          // counts come from the index, so a project whose Codex transcript
          // grew is visible as such before anything is imported.
          filters: [...PROJECT_STATUS],
          groups: projects.map((project) => {
            const state = backlog.get(project.id) ?? { pending: 0, conflicts: 0, imported: 0 };
            return {
              id: project.id,
              title: project.name,
              group: projectStatus(state),
              subtitle: project.directories.length > 1 ? `${project.worktree}  (+${project.directories.length - 1} more)` : project.worktree,
              count: project.sessions,
              tone: state.conflicts > 0 ? "error" : state.pending > 0 ? "warn" : void 0,
              fields: [
                ...Object.entries(project.bySource).sort((a, b) => b[1] - a[1]).map(([source, n]) => ({ label: source, value: String(n) })),
                ...state.pending > 0 ? [{ label: "pending", value: String(state.pending), tone: "warn" }] : [],
                ...state.conflicts > 0 ? [{ label: "conflicts", value: String(state.conflicts), tone: "error" }] : [],
                ...project.lastActivity ? [{ label: "active", value: new Date(project.lastActivity).toISOString().slice(0, 10) }] : []
              ],
              menu: [
                {
                  type: "button",
                  action: "open-project",
                  label: "Open in opencode",
                  input: project.id
                },
                {
                  type: "prompt",
                  action: "rename-project",
                  label: "Rename project\u2026",
                  input: project.id,
                  prompt: `New name for "${project.name}"`,
                  value: project.name
                },
                {
                  type: "prompt",
                  action: "add-directory",
                  label: "Add folder or remote URL\u2026",
                  input: project.id,
                  prompt: "Local folder path or remote URL to associate with this project",
                  value: ""
                },
                {
                  type: "select",
                  action: "merge-project",
                  label: "Merge into\u2026",
                  input: project.id,
                  options: mergeTargets.filter((target) => target.value !== project.id)
                }
              ]
            };
          }),
          empty: "No projects yet \u2014 import some sessions first.",
          /**
           * One project's sessions, fetched when the group is expanded.
           *
           * Clicking a card opens the transcript in this dashboard. The
           * opencode desktop app cannot be asked to focus a specific session —
           * its deep-link handler accepts only `open-project` and
           * `new-session` — so there is nothing to redirect to yet.
           */
          async children(projectID) {
            const db = DB.open(true);
            try {
              return DB.listSessions(db, projectID).map((session) => ({
                title: session.title || "(untitled)",
                subtitle: session.directory || void 0,
                tone: session.source === "opencode" ? "ok" : "muted",
                fields: [
                  { label: "source", value: SOURCE_LABEL[session.source] ?? session.source },
                  // Shown only once it has diverged: opencode's title starts
                  // as the source's, and repeating it would be noise. After
                  // session-rename rewrites one, this is how the session can
                  // still be recognised by the name its tool gave it.
                  ...session.sourceTitle && session.sourceTitle !== session.title ? [{ label: "source title", value: session.sourceTitle }] : [],
                  { label: "turns", value: String(session.turns) },
                  { label: "updated", value: new Date(session.updated).toISOString().slice(0, 16).replace("T", " ") },
                  ...session.device ? [{ label: "device", value: session.device }] : []
                ],
                link: { view: "session", arg: session.id }
              }));
            } finally {
              db.close();
            }
          }
        }
      ];
    },
    /**
     * Full-text search over every opencode session.
     *
     * Reads the message bodies, so it finds sessions by what was discussed in
     * them rather than by title — which for an imported transcript is only the
     * first prompt and often says nothing about the work.
     */
    search: {
      placeholder: 'Search every session\u2026 (use "quotes" for a phrase)',
      async run(query) {
        const db = DB.open(true);
        let hits;
        try {
          hits = DB.search(db, query, { limit: 60, matchesPerSession: 5 });
        } finally {
          db.close();
        }
        return hits.map((hit) => ({
          title: hit.title,
          // The header carries the session's identity; the matched messages
          // below carry the evidence, so the snippet is not repeated here.
          subtitle: hit.directory || void 0,
          tone: hit.source === "opencode" ? "ok" : "muted",
          fields: [
            { label: "project", value: hit.projectName },
            { label: "source", value: SOURCE_LABEL[hit.source] ?? hit.source },
            { label: "matches", value: String(hit.matches), tone: "ok" },
            { label: "updated", value: new Date(hit.updated).toISOString().slice(0, 16).replace("T", " ") }
          ],
          link: { view: "session", arg: hit.sessionID },
          // The card body: each matching message, with the offsets to
          // highlight and the message id a fork would start from.
          sessionID: hit.sessionID,
          matchCount: hit.matches,
          hits: hit.hits,
          tokens: hit.tokens,
          cost: hit.cost,
          model: hit.model
        }));
      }
    },
    actions: {
      "sync-directory": { label: "Sync / read folder now", hidden: true, run: () => DirectorySync.sync(() => Registry.get(PLUGIN_ID).actions["import-all"].run()) },
      scan: {
        label: "Rescan stores",
        async run() {
          if (!Registry.isEnabled(PLUGIN_ID))
            return "session-manager is disabled";
          const result = await sweep("manual");
          if (!result)
            return "a scan is already running";
          return `scanned ${result.scanned}; ${result.added.length} new, ${result.grown.length} grown`;
        }
      },
      /**
       * The importer and the exporter, as buttons.
       *
       * Both were previously reachable only through `session_sync_all` and
       * `pcp_sync` — a model had to be asked to run the plugin's own bulk
       * operation, which is not something the Settings tab should require.
       */
      "import-all": {
        label: "Import pending sessions",
        async run() {
          if (!Registry.isEnabled(PLUGIN_ID))
            return "session-manager is disabled";
          if (Progress.running(PLUGIN_ID, "import-all"))
            return "An import is already running.";
          const handle = Progress.start(PLUGIN_ID, "import-all", "Scanning the session stores\u2026");
          try {
            const device = await localDevice();
            const index = await Index.load();
            Index.reconcile(index, await scanAll(), device.id);
            const planned = pendingImports(index);
            if (planned.length === 0) {
              await Index.save(index);
              handle.finish("done", "Nothing to import \u2014 everything is already in opencode.");
              return "Nothing to import \u2014 every indexed transcript is already in opencode.";
            }
            handle.step(0, planned.length, `Importing ${planned.length} sessions`);
            const { tally, failures } = await importBatch(
              index,
              planned,
              (done, total) => handle.step(done, total, `Importing ${done}/${total}: ${planned[done - 1].title.slice(0, 60)}`)
            );
            for (const failure of failures)
              handle.log(`${failure.key}: ${failure.error}`, "error");
            const written = tally.imported + tally.merged + tally.branched;
            const summary = `Imported ${tally.imported}, merged ${tally.merged}, branched ${tally.branched} of ${planned.length}` + (failures.length ? `; ${failures.length} failed.` : ".");
            handle.finish(failures.length ? "failed" : "done", summary);
            return summary + (written > 0 ? " Restart opencode to see them in the session picker." : "");
          } catch (error) {
            handle.finish("failed", error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
      },
      /**
       * Import one transcript, from its row in the pending table.
       *
       * The row-level counterpart of `import-all`: reviewing a queue usually
       * means acting on one entry, not on all of it.
       */
      "import-one": {
        label: "Import this session",
        hidden: true,
        async run(input) {
          const [key] = splitInput(input);
          if (!key)
            throw new Error("Pick a session to import");
          const index = await Index.load();
          const entry = index.entries[key];
          if (!entry)
            throw new Error(`Unknown session key: ${key}`);
          if (entry.missing)
            throw new Error(`Source file for ${key} no longer exists`);
          const result = await importOne(entry, await resolverFor(index), false);
          await Index.save(index);
          log("info", `${result.status}: ${key}`);
          return `${result.status}: ${entry.sourceTitle || entry.title}`;
        }
      },
      "archive-all": {
        label: "Export sessions to .tar.gz",
        async run() {
          if (!Registry.isEnabled(PLUGIN_ID))
            return "session-manager is disabled";
          if (Progress.running(PLUGIN_ID, "archive-all"))
            return "An export is already running.";
          const handle = Progress.start(PLUGIN_ID, "archive-all", "Scanning the session stores\u2026");
          try {
            const config = await pcp_exports.resolveConfig();
            const device = await localDevice();
            const index = await Index.load();
            Index.reconcile(index, await scanAll(), device.id);
            await Index.save(index);
            const planned = Object.values(index.entries).filter((entry) => !entry.missing).sort((a, b) => b.modified - a.modified);
            const stamp = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace(/[:T]/g, "-");
            const file = path2.join(config.exportDir || EXPORT_DIR, `sessions-${device.id}-${stamp}.tar.gz`);
            handle.step(0, planned.length, `Exporting ${planned.length} sessions`);
            handle.log(`writing ${file}`);
            const result = await archiveBatch(
              file,
              planned,
              (done, total) => handle.step(done, total, `Exporting history ${done}/${total}`)
            );
            for (const failure of result.failures)
              handle.log(`${failure.key}: ${failure.error}`, "warn");
            const mb = (result.bytes / 1024 / 1024).toFixed(1);
            const summary = `Exported ${result.sessions} sessions (${mb} MB) to ${result.file}` + (result.failures.length ? `; ${result.failures.length} could not be read.` : ".");
            handle.finish("done", summary);
            return summary;
          } catch (error) {
            handle.finish("failed", error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
      },
      /**
       * Read an archive back in.
       *
       * Given no path it takes the newest archive in the configured folder,
       * which is what "restore what I just exported" means; a path names any
       * other file, including one carried from another device.
       */
      "import-archive": {
        label: "Import from .tar.gz",
        async run(input) {
          if (!Registry.isEnabled(PLUGIN_ID))
            return "session-manager is disabled";
          if (Progress.running(PLUGIN_ID, "import-archive"))
            return "An archive import is already running.";
          const handle = Progress.start(PLUGIN_ID, "import-archive", "Opening the archive\u2026");
          try {
            const config = await pcp_exports.resolveConfig();
            const folder = config.exportDir || EXPORT_DIR;
            const [named] = splitInput(input);
            let file = named.trim();
            if (!file) {
              const entries = await fsp2.readdir(folder).catch(() => []);
              const archives = entries.filter((name) => name.endsWith(".tar.gz")).sort();
              if (archives.length === 0) {
                handle.finish("failed", `No .tar.gz found in ${folder}`);
                return `No archive found in ${folder} \u2014 export one first, or give a path.`;
              }
              file = path2.join(folder, archives[archives.length - 1]);
              handle.log(`no path given \u2014 using the newest archive in ${folder}`);
            } else if (!path2.isAbsolute(file)) {
              file = path2.join(folder, file);
            }
            await fsp2.access(file);
            const tally = await importArchive(file, handle);
            const summary = `Imported ${tally.imported}, merged ${tally.merged}, skipped ${tally.skipped} already current` + (tally.failed ? `; ${tally.failed} failed.` : ".");
            handle.finish(tally.failed ? "failed" : "done", summary);
            return summary + (tally.imported + tally.merged > 0 ? " Restart opencode to see them in the session picker." : "");
          } catch (error) {
            handle.finish("failed", error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
      },
      "export-all": {
        label: "Push sessions to PCP",
        async run() {
          if (!Registry.isEnabled(PLUGIN_ID))
            return "session-manager is disabled";
          if (Progress.running(PLUGIN_ID, "export-all"))
            return "A push is already running.";
          const handle = Progress.start(PLUGIN_ID, "export-all", "Scanning the session stores\u2026");
          try {
            const config = await pcp_exports.resolveConfig();
            const device = await localDevice();
            const index = await Index.load();
            Index.reconcile(index, await scanAll(), device.id);
            const planned = pendingPushes(index);
            if (planned.length === 0) {
              await Index.save(index);
              handle.finish("done", "Nothing to push \u2014 PCP is up to date.");
              return "Nothing to push \u2014 PCP holds every indexed transcript at its current length.";
            }
            handle.step(0, planned.length, `Pushing ${planned.length} sessions to ${config.baseURL}`);
            const { tally, results } = await pushBatch(
              index,
              config,
              planned,
              (done, total) => handle.step(done, total, `Pushing ${done}/${total}: ${planned[done - 1].title.slice(0, 60)}`)
            );
            for (const result of results) {
              if (result.status === "failed")
                handle.log(`${result.key}: ${result.error}`, "error");
            }
            const summary = `Pushed ${tally.pushed} of ${planned.length} to ${config.baseURL}` + (tally.failed ? `; ${tally.failed} failed.` : ".");
            handle.finish(tally.failed ? "failed" : "done", summary);
            return summary;
          } catch (error) {
            handle.finish("failed", error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
      },
      /**
       * Branch a new session from one message of an existing one.
       *
       * Finding the turn where something was decided is usually the point of
       * searching; continuing from there, without the turns that came after,
       * is what makes that useful. opencode's own fork endpoint does the copy,
       * so the branch is a first-class session rather than a transcript this
       * plugin reassembled.
       */
      "fork-session": {
        label: "Fork from this message",
        hidden: true,
        async run(input) {
          const [sessionID, messageID] = splitInput(input);
          if (!sessionID || !messageID)
            throw new Error("Pick a message to fork from");
          const db = DB.open(true);
          let directory = null;
          try {
            const row = db.prepare(`SELECT directory FROM "session" WHERE id = ?`).get(sessionID);
            if (!row)
              throw new Error(`Unknown session: ${sessionID}`);
            directory = row.directory ?? null;
          } finally {
            db.close();
          }
          const response = await client.session.fork({
            path: { id: sessionID },
            body: { messageID },
            ...directory ? { query: { directory } } : {}
          });
          if (response.error) {
            const message = typeof response.error === "string" ? response.error : JSON.stringify(response.error);
            throw new Error(`Fork failed: ${message.slice(0, 200)}`);
          }
          const forked = response.data ?? {};
          log("info", `forked ${sessionID} at ${messageID} \u2192 ${forked.id ?? "?"}`);
          return forked.id ? `Forked into ${forked.title || forked.id}. Open it from the opencode session picker.` : "Forked.";
        }
      },
      /**
       * Project edits, driven by the ⋯ menu on the Projects panel.
       *
       * Each receives `"<projectID>=<value>"` (or a bare id) from the menu
       * control. opencode reads the project list at startup, so every one of
       * these ends by telling the user to restart before the change shows up
       * in the app itself.
       */
      /**
       * Hand a project to the desktop app.
       *
       * This opens the project, not a specific session: the app's deep-link
       * handler accepts only `open-project` and `new-session`, so there is no
       * way to focus one session from here. Session cards therefore open their
       * transcript in this dashboard instead.
       */
      "open-project": {
        label: "Open in opencode",
        // Needs a project, so it is offered by the ⋯ menu that knows which one.
        hidden: true,
        async run(input) {
          const [projectID] = splitInput(input);
          if (!projectID)
            throw new Error("Pick a project to open");
          const db = DB.open(true);
          let project;
          try {
            project = DB.listProjects(db).find((entry) => entry.id === projectID);
          } finally {
            db.close();
          }
          if (!project)
            throw new Error(`Unknown project: ${projectID}`);
          await Desktop.openProject(project.worktree);
          log("info", `opened project ${project.name} in the desktop app`);
          return `Opening ${project.name} in opencode.`;
        }
      },
      "rename-project": {
        label: "Rename project",
        hidden: true,
        async run(input) {
          const [projectID, name] = splitInput(input);
          if (!projectID || !name)
            throw new Error("Pick a project and enter a name");
          const db = DB.open();
          try {
            DB.renameProject(db, projectID, name);
          } finally {
            db.close();
          }
          log("info", `renamed project ${projectID} to ${name}`);
          return `Renamed to "${name}" \u2014 restart opencode to see it in the app.`;
        }
      },
      "add-directory": {
        label: "Add folder",
        hidden: true,
        async run(input) {
          const [projectID, directory] = splitInput(input);
          if (!projectID || !directory)
            throw new Error("Pick a project and enter a folder or URL");
          const db = DB.open();
          try {
            DB.addProjectDirectory(db, projectID, directory);
          } finally {
            db.close();
          }
          log("info", `added directory ${directory} to ${projectID}`);
          return `Added ${directory} \u2014 restart opencode to see it in the app.`;
        }
      },
      "merge-project": {
        label: "Merge project",
        hidden: true,
        async run(input) {
          const [fromID, intoID] = splitInput(input);
          if (!fromID || !intoID)
            throw new Error("Pick a project to merge into");
          const db = DB.open();
          let result;
          try {
            result = DB.mergeProjects(db, fromID, intoID);
          } finally {
            db.close();
          }
          log("info", `merged ${fromID} into ${intoID}`, { moved: result.moved });
          return `Moved ${result.moved} sessions \u2014 backup at ${result.backup}. Restart opencode to see the merge in the app.`;
        }
      }
    }
  });
}

// ../../core/pcp-client.mjs
function normalizeBaseUrl(value) {
  const u = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
  if (!(u.protocol === "https:" || loopback && u.protocol === "http:") || u.username || u.password || u.search || u.hash || u.pathname !== "/") {
    throw Error("PCP needs an HTTPS origin (HTTP is allowed on loopback only)");
  }
  return u.origin;
}
async function lookup(config, key) {
  if (!key || key.length > 200 || /[\x00-\x1f\x7f]/.test(key))
    throw Error("Invalid PCP external key");
  const res = await call2(config, `/api/v1/manager/sessions/by-key/${encodeURIComponent(key)}`, config.scopedToken);
  const row = await res.json();
  if (row.external_key !== key || row.found !== false && !(row.found === true && typeof row.session_id === "string" && row.session_id))
    throw Error("Unexpected PCP lookup result");
  return row;
}
async function call2(config, route, token, init = {}) {
  const res = await (config.request || fetch)(normalizeBaseUrl(config.baseUrl) + route, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(3e4),
    headers: { ...init.headers, Authorization: `Bearer ${token}` }
  });
  if (!res.ok)
    throw Error(`PCP ${init.method || "GET"} returned HTTP ${res.status}`);
  return res;
}
async function resumeRemote(config, key) {
  const row = await lookup(config, key);
  if (!row.found)
    throw Error("Session is absent or outside the credential scope");
  if (!(row.visible_message_count > 0))
    throw Error("PCP has no recorded turns. Resume natively on the source device or sync the transcript first.");
  const id = encodeURIComponent(row.session_id);
  const res = await call2(config, `/api/v1/manager/sessions/${id}/tokens`, config.scopedToken, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purpose: "resume" })
  });
  const grant = await res.json();
  if (grant.session_id !== row.session_id || grant.purpose !== "resume" || !grant.token_id?.startsWith("resume_") || !grant.access_token || !(Date.parse(grant.expires_at) > Date.now()))
    throw Error("PCP did not grant transcript-only access");
  const transcript = await call2(config, `/r/${id}/transcript`, grant.access_token);
  if (!transcript.headers.get("content-type")?.startsWith("text/markdown"))
    throw Error("PCP did not return a transcript");
  return { sessionId: row.session_id, transcript: await transcript.text() };
}

// lib/session-manager-tools.ts
function createSessionHooks(operations, log) {
  const { projectBacklog, resolverFor, importOne, pushOne, pendingImports, pendingPushes, importBatch, pushBatch, archiveBatch, legacyArchiveBatch, importArchive, legacyImportArchive, sweep } = operations;
  return {
    /**
     * A finished session is the moment its transcript stops changing, which is
     * exactly when re-indexing is worth doing — and when opencode is idle
     * enough to afford it.
     */
    event: async ({ event }) => {
      if (!Registry.isEnabled(PLUGIN_ID))
        return;
      if (event.type !== "session.idle")
        return;
      await sweep("idle");
    },
    tool: {
      session_scan: tool({
        description: "Rescan the Claude Code, Codex and dsh session stores on this device and refresh the session index. Reports what was added, what grew since it was last imported, what was rewritten, and what disappeared. This never writes to opencode's database \u2014 run session_import or session_sync_all to do that.",
        args: {},
        async execute() {
          const device = await localDevice();
          const index = await Index.load();
          const scanned = await scanAll();
          const diff = Index.reconcile(index, scanned, device.id);
          await Index.save(index);
          const counts = Index.stats(index);
          log("info", "scan complete", { total: counts.total, added: diff.added.length });
          return {
            title: `Indexed ${counts.total} sessions`,
            output: JSON.stringify(
              {
                device: { id: device.id, hostname: device.hostname },
                scanned: scanned.length,
                // What this scan changed, kept separate from the index totals:
                // spreading `counts` over these silently replaced `missing`
                // with the index-wide figure, so the scan reported a number it
                // had not just measured.
                changed: {
                  added: diff.added.length,
                  grown: diff.grown.length,
                  rewritten: diff.rewritten.length,
                  unchanged: diff.unchanged.length,
                  missing: diff.missing.length
                },
                ...counts,
                pending: [...diff.added, ...diff.grown, ...diff.rewritten].slice(0, 25)
              },
              null,
              2
            )
          };
        }
      }),
      session_search: tool({
        description: 'Search the full text of every opencode session \u2014 both natively created ones and imported Claude Code, Codex and dsh transcripts \u2014 for sessions whose conversation contains all the given terms. Quote a phrase ("rate limit") to match it as a unit. Unlike session_list, which only matches titles and directories, this reads the message bodies. Results are ranked by how often a session matched.',
        args: {
          query: tool.schema.string().describe('Terms to find, all of which must appear. Use "quotes" for a phrase.'),
          project: tool.schema.string().optional().describe("Restrict to one project id (see session_projects)."),
          source: tool.schema.enum(["opencode", "claude", "codex", "dsh"]).optional().describe("Restrict to one source; 'opencode' means natively created sessions."),
          limit: tool.schema.number().int().min(1).max(200).optional().describe("Max sessions (default 40).")
        },
        async execute(args) {
          const terms = DB.parseQuery(args.query);
          if (terms.length === 0)
            throw new Error("Enter at least one term to search for");
          const db = DB.open(true);
          let hits;
          try {
            hits = DB.search(db, args.query, {
              projectID: args.project,
              source: args.source,
              limit: args.limit
            });
          } finally {
            db.close();
          }
          return {
            title: hits.length ? `${hits.length} sessions match ${terms.map((t) => `"${t}"`).join(" + ")}` : "No matches",
            output: JSON.stringify(
              {
                terms,
                matched: hits.length,
                sessions: hits.map((hit) => ({
                  sessionID: hit.sessionID,
                  title: hit.title,
                  project: hit.projectName,
                  projectID: hit.projectID,
                  source: hit.source,
                  matches: hit.matches,
                  updated: new Date(hit.updated).toISOString().slice(0, 16).replace("T", " "),
                  directory: hit.directory || null,
                  snippet: hit.snippet
                }))
              },
              null,
              2
            )
          };
        }
      }),
      session_list: tool({
        description: "List indexed sessions, newest first. Filter by source (claude, codex, dsh), by whether they have been imported into opencode, or by a substring match on the title or directory.",
        args: {
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          imported: tool.schema.boolean().optional().describe("true for imported only, false for not-yet-imported."),
          search: tool.schema.string().optional().describe("Case-insensitive substring of the title or directory."),
          limit: tool.schema.number().int().min(1).max(200).optional().describe("Max rows (default 30).")
        },
        async execute(args) {
          const index = await Index.load();
          const needle = args.search?.toLowerCase() ?? "";
          const rows = Object.values(index.entries).filter((entry) => args.source ? entry.kind === args.source : true).filter((entry) => args.imported === void 0 ? true : Boolean(entry.imported) === args.imported).filter(
            (entry) => needle ? `${entry.title} ${entry.sourceTitle ?? ""} ${entry.directory}`.toLowerCase().includes(needle) : true
          ).sort((a, b) => b.modified - a.modified);
          const limit = args.limit ?? 30;
          return {
            title: `${rows.length} matching sessions`,
            output: JSON.stringify(
              { matched: rows.length, showing: Math.min(limit, rows.length), sessions: rows.slice(0, limit).map(summarize) },
              null,
              2
            )
          };
        }
      }),
      session_read: tool({
        description: "Read the transcript of one indexed session by its key (as reported by session_list, e.g. 'codex:0199...'). Returns normalised user/assistant turns without importing anything.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          limit: tool.schema.number().int().min(1).max(500).optional().describe("Max turns to return (default 40)."),
          offset: tool.schema.number().int().min(0).optional().describe("Turn offset to start from.")
        },
        async execute(args) {
          const index = await Index.load();
          const entry = index.entries[args.key];
          if (!entry)
            throw new Error(`Unknown session key: ${args.key}`);
          const turns = await readTurns(entry, LARGE_FILE_BYTES);
          const offset = args.offset ?? 0;
          const limit = args.limit ?? 40;
          return {
            title: entry.title,
            output: JSON.stringify(
              {
                ...summarize(entry),
                totalTurns: turns.length,
                turns: turns.slice(offset, offset + limit).map((turn) => ({
                  role: turn.role,
                  text: turn.text.length > 4e3 ? turn.text.slice(0, 4e3) + "\n\u2026[truncated]" : turn.text
                }))
              },
              null,
              2
            )
          };
        }
      }),
      session_import: tool({
        description: "Import one indexed session into opencode's database so it appears in the session picker. A source that only grew since its last import merges its new turns into the existing session; a source that was rewritten branches into a new session instead of overwriting.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          force: tool.schema.boolean().optional().describe("Re-import even if unchanged, creating a new session.")
        },
        async execute(args) {
          const index = await Index.load();
          const entry = index.entries[args.key];
          if (!entry)
            throw new Error(`Unknown session key: ${args.key}`);
          if (entry.missing)
            throw new Error(`Source file for ${args.key} no longer exists`);
          const result = await importOne(entry, await resolverFor(index), args.force === true);
          await Index.save(index);
          return { title: `${result.status}: ${entry.title}`, output: JSON.stringify(result, null, 2) };
        }
      }),
      pcp_resume: tool({
        description: "Read the explicitly selected PCP session's recorded turns as prior context for this conversation.",
        args: { key: tool.schema.string().describe("Full origin external key: device:kind:native-id") },
        async execute({ key }) {
          const config = await pcp_exports.resolveConfig();
          const result = await resumeRemote({ baseUrl: config.baseURL, scopedToken: config.scopedToken }, key);
          return { title: `PCP history: ${result.sessionId}`, output: result.transcript };
        }
      }),
      pcp_status: tool({
        description: "Check PCP connectivity using the configured scoped token.",
        args: {},
        async execute() {
          const config = await pcp_exports.resolveConfig();
          const result = await pcp_exports.probe(config);
          return { title: "PCP connected", output: JSON.stringify({ baseURL: config.baseURL, tree: result }, null, 2) };
        }
      }),
      pcp_push: tool({
        description: "Push one indexed external session to PCP. Retries are idempotent by device/kind/native session key.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          force: tool.schema.boolean().optional().describe("Replay every turn into a fresh remote cursor.")
        },
        async execute(args) {
          const config = await pcp_exports.resolveConfig();
          const index = await Index.load();
          const entry = index.entries[args.key];
          if (!entry)
            throw new Error(`Unknown session key: ${args.key}`);
          const result = await pushOne(entry, config, args.force === true);
          await Index.save(index);
          return { title: `${result.status}: ${entry.title}`, output: JSON.stringify(result, null, 2) };
        }
      }),
      session_export: tool({
        description: "Write indexed transcripts to a local .tar.gz archive: one JSON file per session holding its descriptor and normalised turns, plus a manifest. Needs no server or database to read back, so this is the destination to use for a backup or to move sessions onto a machine with nothing set up.",
        args: {
          file: tool.schema.string().optional().describe("Archive path. Omit for a timestamped file in the configured folder."),
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          pendingOnly: tool.schema.boolean().optional().describe("Export only transcripts not yet imported at their current length (default false)."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to write.")
        },
        async execute(args, context) {
          const config = await pcp_exports.resolveConfig();
          const device = await localDevice();
          const index = await Index.load();
          Index.reconcile(index, await scanAll(), device.id);
          await Index.save(index);
          const candidates = (args.pendingOnly ? pendingImports(index, args.source) : Object.values(index.entries)).filter((entry) => !entry.missing).filter((entry) => args.source ? entry.kind === args.source : true).sort((a, b) => b.modified - a.modified);
          const planned = args.limit ? candidates.slice(0, args.limit) : candidates;
          const stamp = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace(/[:T]/g, "-");
          const file = args.file || path2.join(config.exportDir || EXPORT_DIR, `sessions-${device.id}-${stamp}.tar.gz`);
          const result = await archiveBatch(
            file,
            planned,
            (done, total) => context.metadata({
              title: `Archiving history ${done}/${total}`,
              metadata: { progress: done, total }
            }),
            () => context.abort.aborted
          );
          return {
            title: `Wrote ${result.sessions} sessions to ${path2.basename(result.file)}`,
            output: JSON.stringify(result, null, 2)
          };
        }
      }),
      pcp_sync: tool({
        description: "Push every indexed session whose transcript has not yet reached PCP, resuming from each session's remote cursor.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report the plan without uploading."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to push this pass.")
        },
        async execute(args, context) {
          const config = await pcp_exports.resolveConfig();
          const device = await localDevice();
          const index = await Index.load();
          Index.reconcile(index, await scanAll(), device.id);
          const pending = pendingPushes(index);
          const planned = args.limit ? pending.slice(0, args.limit) : pending;
          if (args.dryRun) {
            await Index.save(index);
            return {
              title: `${planned.length} sessions pending for PCP`,
              output: JSON.stringify({ dryRun: true, pending: planned.length, sessions: planned.slice(0, 40).map(summarize) }, null, 2)
            };
          }
          const { tally, results } = await pushBatch(
            index,
            config,
            planned,
            (done, total, counts) => context.metadata({
              title: `Pushing ${done}/${total}: ${planned[done - 1].title.slice(0, 60)}`,
              metadata: { progress: done, total, ...counts }
            }),
            () => context.abort.aborted
          );
          return {
            title: `Pushed ${tally.pushed} sessions to PCP`,
            output: JSON.stringify({ planned: planned.length, ...tally, results: results.slice(0, 40) }, null, 2)
          };
        }
      }),
      session_sync_all: tool({
        description: "Scan every source store and import all pending sessions into opencode in one pass. Use dryRun first to see the plan. Progress is written to the opencode log as it goes. Filter by source or cap the count to keep the first run manageable.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report the plan without writing (default false)."),
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to import this pass.")
        },
        async execute(args, context) {
          const device = await localDevice();
          const index = await Index.load();
          const scanned = await scanAll();
          Index.reconcile(index, scanned, device.id);
          const pending = pendingImports(index, args.source);
          const planned = args.limit ? pending.slice(0, args.limit) : pending;
          if (args.dryRun) {
            await Index.save(index);
            return {
              title: `${planned.length} sessions pending`,
              output: JSON.stringify(
                {
                  dryRun: true,
                  pending: planned.length,
                  byKind: planned.reduce((acc, entry) => {
                    acc[entry.kind] = (acc[entry.kind] ?? 0) + 1;
                    return acc;
                  }, {}),
                  sessions: planned.slice(0, 40).map(summarize)
                },
                null,
                2
              )
            };
          }
          const { tally, failures } = await importBatch(
            index,
            planned,
            (done, total, counts2) => context.metadata({
              title: `Importing ${done}/${total}: ${planned[done - 1].title.slice(0, 60)}`,
              metadata: { progress: done, total, ...counts2 }
            }),
            () => context.abort.aborted
          );
          const counts = Index.stats(index);
          return {
            title: `Synced ${tally.imported + tally.merged + tally.branched} sessions`,
            output: JSON.stringify({ planned: planned.length, ...tally, failures: failures.slice(0, 20), index: counts }, null, 2)
          };
        }
      }),
      session_projects: tool({
        description: "Group the indexed sessions into projects the way an import would, showing how sessions from different devices and different directories merge. Projects are keyed by git remote when one is known, then by root commit, then by directory name.",
        args: {
          resolve: tool.schema.boolean().optional().describe("Consult git for directories present on this device (slower, more accurate). Default true.")
        },
        async execute(args) {
          const index = await Index.load();
          const entries = Object.values(index.entries);
          const groups = /* @__PURE__ */ new Map();
          const resolver = Identity.createResolver({ consultGit: args.resolve !== false });
          await resolver.learn(entries);
          for (const entry of entries) {
            const identity = await resolver.identify(entry.directory);
            const group = groups.get(identity.projectID) ?? {
              projectID: identity.projectID,
              source: identity.source,
              remote: identity.remote,
              name: identity.name,
              sessions: 0,
              imported: 0,
              devices: /* @__PURE__ */ new Set(),
              directories: /* @__PURE__ */ new Set()
            };
            group.sessions++;
            if (entry.imported)
              group.imported++;
            if (entry.device)
              group.devices.add(entry.device);
            if (entry.directory)
              group.directories.add(entry.directory);
            groups.set(identity.projectID, group);
          }
          const rows = [...groups.values()].sort((a, b) => b.sessions - a.sessions).map((group) => ({
            projectID: group.projectID,
            name: group.name,
            mergedBy: group.source,
            remote: group.remote,
            sessions: group.sessions,
            imported: group.imported,
            devices: [...group.devices],
            directories: [...group.directories]
          }));
          return {
            title: `${rows.length} projects across ${entries.length} sessions`,
            output: JSON.stringify(
              {
                projects: rows.length,
                sessions: entries.length,
                mergedBy: rows.reduce((acc, row) => {
                  acc[row.mergedBy] = (acc[row.mergedBy] ?? 0) + 1;
                  return acc;
                }, {}),
                multiDirectory: rows.filter((row) => row.directories.length > 1).length,
                multiDevice: rows.filter((row) => row.devices.length > 1).length,
                items: rows
              },
              null,
              2
            )
          };
        }
      }),
      session_register_projects: tool({
        description: "Make imported projects visible in the opencode desktop app. The desktop keeps its own project list in opencode.global.dat rather than reading the database, so a project only appears once its worktree is registered there. Adds every project that owns imported sessions; existing entries are left untouched. Restart the desktop app afterwards to see them.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report what would be added without writing."),
          onlyExisting: tool.schema.boolean().optional().describe("Skip worktrees that no longer exist on this device (default true)."),
          minSessions: tool.schema.number().int().min(1).optional().describe("Only register projects with at least this many sessions (default 1).")
        },
        async execute(args) {
          const db = DB.open(true);
          let rows;
          try {
            rows = db.prepare(
              `SELECT p.worktree AS worktree, p.name AS name, COUNT(s.id) AS n
                 FROM "project" p JOIN "session" s ON s.project_id = p.id
                 WHERE p.id != 'global'
                 GROUP BY p.id ORDER BY n DESC`
            ).all();
          } finally {
            db.close();
          }
          const minSessions = args.minSessions ?? 1;
          const candidates = rows.filter((row) => row.n >= minSessions);
          const checkExists = args.onlyExisting !== false;
          const live = [];
          const gone = [];
          for (const row of candidates) {
            if (!checkExists) {
              live.push(row);
              continue;
            }
            try {
              await (await import("node:fs/promises")).access(row.worktree);
              live.push(row);
            } catch {
              gone.push(row);
            }
          }
          const already = new Set(
            (await Desktop.listProjects()).map((entry) => entry.worktree.replace(/\//g, "\\").toLowerCase())
          );
          const pending = live.filter((row) => !already.has(Desktop.toNative(row.worktree).toLowerCase()));
          if (args.dryRun) {
            return {
              title: `${pending.length} projects would be registered`,
              output: JSON.stringify(
                {
                  dryRun: true,
                  statePath: Desktop.globalStatePath(),
                  alreadyRegistered: already.size,
                  wouldAdd: pending.map((row) => ({ worktree: row.worktree, name: row.name, sessions: row.n })),
                  skippedMissingWorktree: gone.map((row) => row.worktree)
                },
                null,
                2
              )
            };
          }
          const result = await Desktop.registerProjects(live.map((row) => row.worktree));
          log("info", `registered ${result.added.length} desktop projects`, { total: result.total });
          return {
            title: `Registered ${result.added.length} projects (${result.total} total)`,
            output: JSON.stringify(
              {
                ...result,
                skippedMissingWorktree: gone.map((row) => row.worktree),
                note: "Restart the opencode desktop app for these to appear."
              },
              null,
              2
            )
          };
        }
      }),
      session_status: tool({
        description: "Report the session index: where each source store lives, how many sessions each holds, how many have been imported into opencode, and which entries have unresolved conflicts.",
        args: {},
        async execute() {
          const device = await localDevice();
          const index = await Index.load();
          const counts = Index.stats(index);
          const conflicts = Object.values(index.entries).filter((entry) => entry.conflict);
          const db = DB.open(true);
          let dbSessions = 0;
          let dbProjects = 0;
          try {
            dbSessions = db.prepare(`SELECT COUNT(*) c FROM "session"`).get().c;
            dbProjects = db.prepare(`SELECT COUNT(*) c FROM "project"`).get().c;
          } finally {
            db.close();
          }
          return {
            title: `${counts.imported}/${counts.total} imported`,
            output: JSON.stringify(
              {
                device: { id: device.id, hostname: device.hostname, platform: device.platform },
                knownDevices: index.devices ?? {},
                indexUpdatedAt: index.updatedAt ? new Date(index.updatedAt).toISOString() : null,
                ...counts,
                opencode: { sessions: dbSessions, projects: dbProjects },
                conflicts: conflicts.slice(0, 20).map(summarize)
              },
              null,
              2
            )
          };
        }
      })
    }
  };
}

// plugin/session-manager.ts
var SessionManager = async ({ client, directory }) => {
  await Registry.init();
  const sweepState = globalThis[SWEEP_KEY] ??= {
    running: false,
    last: 0,
    scheduled: false
  };
  const log = (level, message, extra) => {
    Logs.log(PLUGIN_ID, extra ? `${message} ${JSON.stringify(extra)}` : message, level === "debug" ? "info" : level);
    client.app.log({ body: { service: PLUGIN_ID, level, message, ...extra ? { extra } : {} } }).catch(() => {
    });
  };
  const operations = createSessionOperations(log, sweepState, directory);
  const { sweep } = operations;
  registerSessionPanel(operations, log, client);
  DirectorySync.start(() => Registry.get(PLUGIN_ID).actions["import-all"].run());
  if (!sweepState.scheduled) {
    sweepState.scheduled = true;
    const initial = setTimeout(() => void sweep("load"), 0);
    const repeat = setInterval(() => void sweep("periodic"), RESCAN_INTERVAL_MS);
    if (typeof initial.unref === "function")
      initial.unref();
    if (typeof repeat.unref === "function")
      repeat.unref();
    log("info", `loaded \u2014 watching ${Object.keys(SOURCE_LABEL).length - 1} source stores, scanning now`);
  }
  return createSessionHooks(operations, log);
};
export {
  SessionManager
};

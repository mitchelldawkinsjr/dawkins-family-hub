// Dawkins Family Hub — travel companion reference service (development/CI).
// This is the LAN service the travel PWA talks to. It is COMPLETELY SEPARATE
// from router administration (AGENTS.md): no admin routes, no shell exec, no
// firmware writes, its own storage directory and its own sessions.
//
// On-router deployment is owner-gated (see docs/travel/pwa-offline-deployment.md).
// This Node implementation is the reference used for automated tests; it
// speaks plain HTTP so tests run on loopback (a secure context), while a
// router deployment must sit behind trusted HTTPS enforced by config.

import http from "node:http";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "../../web/travel/lib/core.js";
import { ConfigError, validateConfig } from "./config.mjs";
import { createAuth } from "./auth.mjs";
import { createFamilyStore } from "./store.mjs";
import { createAttemptLimiter } from "../rate-limit.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024; // covers a full push batch (50 x 16 KiB)

// Exact allowlist of static assets this service may serve. No directory
// listings, no guessing, no traversal — anything else is 404 (fail closed).
const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
  "/lib/core.js": { file: "lib/core.js", type: "text/javascript; charset=utf-8" },
  "/lib/store.js": { file: "lib/store.js", type: "text/javascript; charset=utf-8" },
  "/lib/sync-client.js": { file: "lib/sync-client.js", type: "text/javascript; charset=utf-8" },
};

const DEFAULT_WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/travel");

// Applied to every response (API and static). The app is vanilla JS with no
// inline scripts/styles, so a strict same-origin policy is possible.
const SECURITY_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; " +
    "form-action 'self'; frame-ancestors 'none'",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

async function readJsonBody(req, res) {
  const contentType = req.headers["content-type"] ?? "";
  if (!/^application\/json(;|$)/.test(contentType.trim())) {
    sendJson(res, 415, { error: "content_type_json_required" });
    return null;
  }
  const chunks = [];
  let size = 0;
  let overLimit = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (overLimit) continue; // keep draining so the client sees the response
    if (size > MAX_BODY_BYTES) {
      overLimit = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (overLimit) {
    sendJson(res, 413, { error: "body_too_large", maxBodyBytes: MAX_BODY_BYTES });
    return null;
  }
  if (chunks.length === 0) {
    sendJson(res, 400, { error: "body_json_required" });
    return null;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  } catch {
    sendJson(res, 400, { error: "body_invalid_json" });
    return null;
  }
}

function bearerToken(req) {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer ([0-9a-f]{64})$/.exec(header.trim());
  return match ? match[1] : null;
}

export function createTravelServer(rawConfig) {
  const config = validateConfig({ webRoot: DEFAULT_WEB_ROOT, ...rawConfig });
  const auth = createAuth({
    familyId: config.familyId,
    parentPasscode: config.parentPasscode,
    kidPasscode: config.kidPasscode,
    salt: randomBytes(16).toString("hex"),
    bootstrapEnrollCode: config.bootstrapEnrollCode,
    enrollTtlMs: config.enrollTtlMs,
    sessionTtlMs: config.sessionTtlMs,
    bootstrapTtlMs: config.bootstrapTtlMs,
    now: config.now,
  });
  const store = createFamilyStore({
    familyId: config.familyId,
    limits: config.limits,
  });

  // Failed-attempt lockout (429). Per-device stops guessing a known device ID's
  // passcode (child pulls expose parent device IDs via updatedBy); per-source
  // stops spraying across devices/codes. Sources are socket peers only.
  // shortcut: in-memory, resets on restart, and peers behind one reverse proxy
  // share a source key; upgrade if the proxy needs per-client keys.
  const attempts = config.attempts;
  const deviceLimiter = createAttemptLimiter({ maxAttempts: attempts.perDevice, windowMs: attempts.windowMs, now: config.now });
  const sourceLimiter = createAttemptLimiter({ maxAttempts: attempts.perSource, windowMs: attempts.windowMs, now: config.now });

  function throttled(res, deviceKey, source) {
    if (sourceLimiter.isBlocked(source) || (deviceKey && deviceLimiter.isBlocked(deviceKey))) {
      const retryAfterSeconds = Math.ceil(attempts.windowMs / 1000);
      res.setHeader("Retry-After", String(retryAfterSeconds));
      sendJson(res, 429, { error: "too_many_attempts", retryAfterSeconds });
      return true;
    }
    return false;
  }

  const persistFile = config.persist ? join(config.dataDir, "family.json") : null;

  // Single writer for family.json: one atomic snapshot of auth + records.
  // Saves are serialized so two concurrent pushes cannot write snapshots out
  // of order (which would silently roll back the second mutation).
  let saveChain = Promise.resolve();

  async function writeSnapshot() {
    if (!persistFile) return;
    const state = {
      schemaVersion: SCHEMA_VERSION,
      familyId: config.familyId,
      auth: auth.exportState(),
      store: store.exportState(),
    };
    const tmp = `${persistFile}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { encoding: "utf-8", mode: 0o600 });
    await rename(tmp, persistFile);
  }

  function saveAll() {
    // Keep the chain healthy after a failed write: the next caller still
    // gets a chance, and the original error is returned to its caller.
    const run = saveChain.then(writeSnapshot, writeSnapshot);
    saveChain = run.catch(() => {});
    return run;
  }

  async function hydrate() {
    if (!persistFile) return;
    await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
    let raw = null;
    try {
      raw = await readFile(persistFile, "utf-8");
    } catch {
      raw = null; // first run
    }
    if (!raw) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("family.json is corrupt — refusing to start (fail closed)");
    }
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      throw new Error("persisted state written by a newer schema — refusing to start (fail closed)");
    }
    if (parsed.familyId !== config.familyId) {
      throw new Error("persisted state belongs to another family — refusing to start (fail closed)");
    }
    auth.restoreState(parsed.auth);
    store.restoreState(parsed.store); // throws (fail closed) on schema mismatch
  }

  // --- handlers -------------------------------------------------------------

  async function handleEnroll(req, res, body) {
    const source = req.socket.remoteAddress ?? "unknown";
    if (throttled(res, null, source)) return;
    const result = auth.consumeEnrollCode(body.code, body.deviceName);
    if (!result.ok) {
      sourceLimiter.recordFailure(source);
      sendJson(res, 403, { error: result.reason });
      return;
    }
    await saveAll();
    sendJson(res, 200, { familyId: config.familyId, deviceId: result.device.id, schemaVersion: SCHEMA_VERSION });
  }

  async function handleSession(req, res, body) {
    const source = req.socket.remoteAddress ?? "unknown";
    // Unknown device IDs share one bucket so they cannot grow the map unbounded.
    const key = typeof body.deviceId === "string" && auth.hasDevice(body.deviceId) ? `dev:${body.deviceId}` : "dev:unknown";
    // Checked BEFORE authenticate: a locked device never reaches the passcode compare.
    if (throttled(res, key, source)) return;
    const result = auth.authenticate({ deviceId: body.deviceId, passcode: body.passcode });
    if (!result.ok) {
      deviceLimiter.recordFailure(key);
      sourceLimiter.recordFailure(source);
      sendJson(res, 403, { error: result.reason });
      return;
    }
    deviceLimiter.reset(key);
    sendJson(res, 200, {
      sessionToken: result.session.token,
      role: result.session.role,
      expiresAt: result.session.expiresAt,
      schemaVersion: SCHEMA_VERSION,
      limits: config.limits,
    });
  }

  function requireSession(req, res, { role = null } = {}) {
    const token = bearerToken(req);
    const session = token ? auth.resolveSession(token) : null;
    if (!session) {
      sendJson(res, 401, { error: "unauthorized" });
      return null;
    }
    if (role && session.role !== role) {
      sendJson(res, 403, { error: "role_forbidden" });
      return null;
    }
    return session;
  }

  async function handleEnrollCodes(req, res, body) {
    const session = requireSession(req, res, { role: "parent" });
    if (!session) return;
    const role = body.role;
    if (role !== "parent" && role !== "child") {
      sendJson(res, 400, { error: "role_invalid" });
      return;
    }
    const minted = auth.addEnrollCode({ role, ttlMs: config.enrollTtlMs });
    await saveAll();
    sendJson(res, 200, { code: minted.code, role, expiresAt: minted.expiresAt });
  }

  async function handleRevoke(req, res, body) {
    const session = requireSession(req, res, { role: "parent" });
    if (!session) return;
    const result = auth.revokeDevice(body.deviceId);
    if (!result.ok) {
      sendJson(res, 404, { error: result.reason });
      return;
    }
    await saveAll();
    sendJson(res, 200, { revoked: true });
  }

  async function handlePull(req, res, url) {
    const anonymousView = config.openRead && !req.headers.authorization;
    const session = anonymousView ? null : requireSession(req, res);
    if (!anonymousView && !session) return;
    const cursor = Number.parseInt(url.searchParams.get("cursor") ?? "0", 10);
    const limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
    // Role decides redaction: only parents receive booking refs / document numbers.
    const result = store.pull(
      Number.isNaN(cursor) ? 0 : cursor,
      Number.isNaN(limit) ? undefined : limit,
      session?.role ?? null
    );
    if (result.stale) {
      sendJson(res, 409, { error: "cursor_stale", resync: true });
      return;
    }
    sendJson(res, 200, { ...result, usage: store.usage() });
  }

  async function handlePush(req, res, body) {
    const session = requireSession(req, res);
    if (!session) return;
    if (!Array.isArray(body.changes)) {
      sendJson(res, 400, { error: "changes_invalid" });
      return;
    }
    const result = store.push(body.changes, { deviceId: session.deviceId, role: session.role });
    if (result.error) {
      sendJson(res, 400, { error: result.error, maxPushBatch: result.maxPushBatch });
      return;
    }
    await saveAll();
    sendJson(res, 200, { results: result.results, cursor: store.currentSeq(), usage: result.usage });
  }

  async function handleStatic(req, res, pathname) {
    const entry = STATIC_FILES[pathname];
    if (!entry) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    try {
      const content = await readFile(join(config.webRoot, entry.file));
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": entry.type,
        "Content-Length": content.length,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(content);
    } catch {
      sendJson(res, 404, { error: "not_found" });
    }
  }

  // --- routing --------------------------------------------------------------
  // Every mutating route requires an exact same-origin Origin header (CSRF:
  // a cross-site page cannot forge our Origin) plus a bearer session token
  // (never a cookie). GET routes require the bearer only.

  async function handle(req, res) {
    const url = new URL(req.url, config.origin);
    const pathname = url.pathname;

    if (req.method === "GET") {
      if (pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "travel-companion", schemaVersion: SCHEMA_VERSION });
        return;
      }
      if (pathname === "/api/travel/sync/pull") {
        await handlePull(req, res, url);
        return;
      }
      if (pathname === "/api/travel/devices") {
        // Parent-only, bearer-authenticated read: lets a parent assign packing
        // items to a phone that has joined but not written anything yet.
        if (requireSession(req, res, { role: "parent" })) sendJson(res, 200, { devices: auth.listDevices() });
        return;
      }
      await handleStatic(req, res, pathname);
      return;
    }

    if (req.method === "POST") {
      // CSRF: non-browser clients must send the exact same Origin.
      if (req.headers.origin !== config.origin) {
        sendJson(res, 403, { error: "origin_forbidden" });
        return;
      }
      if (pathname === "/api/travel/enroll") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        await handleEnroll(req, res, body);
        return;
      }
      if (pathname === "/api/travel/session") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        await handleSession(req, res, body);
        return;
      }
      if (pathname === "/api/travel/devices/enroll-codes") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        await handleEnrollCodes(req, res, body);
        return;
      }
      if (pathname === "/api/travel/devices/revoke") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        await handleRevoke(req, res, body);
        return;
      }
      if (pathname === "/api/travel/sync/push") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        await handlePush(req, res, body);
        return;
      }
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    sendJson(res, 405, { error: "method_not_allowed" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal" });
      else res.end();
    });
  });

  server.on("clientError", (_err, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  async function listen({ port = config.port, host = config.bind } = {}) {
    // Double gate: even a caller mistake can never reach the WAN.
    const validatedHost = validateConfig({ webRoot: config.webRoot, ...rawConfig, bind: host }).bind;
    const validatedPort = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : config.port;
    await new Promise((resolvePromise, rejectPromise) => {
      server.once("error", rejectPromise);
      server.listen(validatedPort, validatedHost, () => resolvePromise());
    });
    return { port: server.address().port, host: validatedHost };
  }

  return {
    server,
    listen,
    auth,
    store,
    config,
    hydrate,
    async close() {
      await saveAll();
      if (!server.listening) return;
      await new Promise((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}

export { ConfigError };
export const staticRouteAllowlist = Object.keys(STATIC_FILES);

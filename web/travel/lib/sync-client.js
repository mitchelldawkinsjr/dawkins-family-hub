// Dawkins Family Hub — travel companion sync client.
// Pull/push against the travel service. SECURITY INVARIANT: the session
// token exists only inside this closure (memory). It is never written to
// localStorage/IndexedDB/Cache API, so a stolen or offline-read device cache
// contains no credentials. Re-authentication needs the family passcode.
//
// The Origin header is set explicitly so the Node test harness behaves like
// a browser; browsers ignore attempts to set Origin (it is a forbidden
// header name) and send the correct value automatically.

import { LIMITS, SENSITIVE_FIELDS } from "./core.js";

export function createSyncClient({ store, fetchImpl, baseUrl, requestPasscode = null }) {
  if (typeof fetchImpl !== "function") throw new Error("createSyncClient requires fetchImpl");
  const base = baseUrl !== undefined && baseUrl !== null ? String(baseUrl) : "";

  // MEMORY ONLY — never persisted anywhere.
  let session = null;

  function isNetworkError(err) {
    return (
      err instanceof TypeError ||
      (err && typeof err === "object" && (err.code === "ECONNREFUSED" || err.code === "UND_ERR_CONNECT_TIMEOUT"))
    );
  }

  async function api(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    if (typeof location !== "undefined" && location.origin) headers.Origin = location.origin;
    let res;
    try {
      res = await fetchImpl(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (err) {
      if (isNetworkError(err)) throw err; // transport failure => offline
      throw err;
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON error body */
    }
    return { status: res.status, ok: res.ok, json };
  }

  async function enrollDevice({ code, deviceName }) {
    const r = await api("/api/travel/enroll", {
      method: "POST",
      body: { code, deviceName },
    });
    if (!r.ok) return { ok: false, reason: r.json && r.json.error ? r.json.error : "enroll_failed" };
    if (typeof r.json.deviceId !== "string" || typeof r.json.familyId !== "string") {
      return { ok: false, reason: "enroll_failed" };
    }
    store.setDeviceId(r.json.deviceId);
    return { ok: true, deviceId: r.json.deviceId, familyId: r.json.familyId };
  }

  function hasRedactedCopies() {
    return Object.entries(SENSITIVE_FIELDS).some(([type, keys]) =>
      store.listRecords(type).some((record) => keys.some((key) => !(key in record.fields)))
    );
  }

  async function authenticate({ passcode }) {
    const deviceId = store.getDeviceId();
    if (!deviceId) return { ok: false, reason: "device_not_enrolled" };
    const r = await api("/api/travel/session", {
      method: "POST",
      body: { deviceId, passcode },
    });
    if (!r.ok) return { ok: false, reason: r.json && r.json.error ? r.json.error : "invalid_passcode" };
    session = { token: r.json.sessionToken, role: r.json.role, expiresAt: r.json.expiresAt };
    // A wallet record missing a sensitive key may be a redacted copy from an
    // earlier anonymous/child pull: a parent re-snapshots so it gets replaced.
    if (session.role === "parent" && hasRedactedCopies()) store.setCursor(0);
    return { ok: true, role: session.role };
  }

  async function flushOutbox() {
    const rejected = [];
    if (!session) return { ok: false, reason: "session_expired", rejected };
    for (;;) {
      const outbox = store.outbox();
      if (outbox.length === 0) break;
      const batch = outbox.slice(0, LIMITS.maxPushBatch);
      const r = await api("/api/travel/sync/push", {
        method: "POST",
        token: session.token,
        body: { changes: batch.map((entry) => entry.record) },
      });
      if (r.status === 401) {
        session = null; // expired/revoked — user must re-authenticate
        return { ok: false, reason: "session_expired", rejected };
      }
      if (!r.ok) return { ok: false, reason: (r.json && r.json.error) || "push_failed", rejected };

      const results = Array.isArray(r.json && r.json.results) ? r.json.results : [];
      // Defensive: the server must answer once per batch entry; a partial
      // answer means we cannot map results to outbox slots — stop, keep the
      // outbox intact and retry later.
      if (results.length !== batch.length) {
        return { ok: false, reason: "push_failed", rejected };
      }
      // Batch order is preserved, so result i maps to outbox index i. Every
      // entry is now resolved — applied/superseded landed on the server,
      // and rejections (role_forbidden, record_too_large, family_record_cap,
      // schema_version_ahead, ...) are permanent for this build: drop the
      // entry and surface the reason.
      results.forEach((result, index) => {
        if (!result || (result.status !== "applied" && result.status !== "superseded")) {
          rejected.push(result || { status: "rejected", reason: "invalid_record" });
          // Keyed by the id we sent, not the one echoed back.
          store.revert(batch[index].record.id, result && result.record);
        }
      });
      for (let index = results.length - 1; index >= 0; index--) store.outboxRemoveAt(index);
    }
    return { ok: true, rejected };
  }

  async function pullOnce() {
    const cursor = store.getCursor();
    const limit = LIMITS.maxPullPage;
    const r = await api(`/api/travel/sync/pull?cursor=${cursor}&limit=${limit}`, { token: session ? session.token : undefined });
    if (r.status === 401) {
      session = null;
      return { ok: false, reason: "session_expired" };
    }
    if (r.status === 409 && r.json && r.json.error === "cursor_stale") {
      // We fell behind the server's pull-log window: reset to cursor 0 and
      // let the caller loop immediately so this sync still re-snapshots
      // instead of waiting for the next manual sync.
      store.setCursor(0);
      return { ok: true, stale: true, changes: 0, applied: { quarantined: 0 }, truncated: true };
    }
    if (!r.ok) return { ok: false, reason: (r.json && r.json.error) || "pull_failed" };
    const changes = Array.isArray(r.json.changes) ? r.json.changes : [];
    const applied = store.applyRemote(changes);
    store.setCursor(r.json.cursor ?? cursor);
    return { ok: true, changes: changes.length, applied, truncated: r.json.truncated === true };
  }

  async function syncOnce() {
    if (!session) {
      if (typeof requestPasscode !== "function") return { ok: false, reason: "needs_passcode" };
      const passcode = await requestPasscode();
      if (!passcode) return { ok: false, reason: "needs_passcode" };
      const auth = await authenticate({ passcode });
      if (!auth.ok) return { ok: false, reason: auth.reason };
    }
    try {
      const flushed = await flushOutbox();
      if (!flushed.ok) return { ok: false, reason: flushed.reason, rejected: flushed.rejected };
      let pulled = 0;
      let quarantined = 0;
      for (;;) {
        const pull = await pullOnce();
        if (!pull.ok) return { ok: false, reason: pull.reason, pulled, quarantined, rejected: flushed.rejected };
        pulled += pull.changes;
        quarantined += pull.applied ? pull.applied.quarantined : 0;
        if (!pull.truncated) break;
      }
      return { ok: true, pulled, quarantined, rejected: flushed.rejected };
    } catch (err) {
      if (isNetworkError(err)) return { ok: false, offline: true, reason: "offline" };
      throw err;
    }
  }

  // Read-only refresh for a phone that has not joined; works only where the hub allows open viewing.
  async function viewOnce() {
    try {
      for (;;) {
        const pull = await pullOnce();
        if (!pull.ok || !pull.truncated) return pull;
      }
    } catch (err) {
      if (isNetworkError(err)) return { ok: false, offline: true, reason: "offline" };
      throw err;
    }
  }

  // Parent-only device management (Captain's cabin). The server enforces the role.
  async function mintEnrollCode(role) {
    if (!session) return { ok: false, reason: "needs_session" };
    const r = await api("/api/travel/devices/enroll-codes", { method: "POST", body: { role }, token: session.token });
    if (!r.ok || !r.json || typeof r.json.code !== "string") {
      return { ok: false, reason: (r.json && r.json.error) || "mint_failed" };
    }
    return { ok: true, code: r.json.code, expiresAt: r.json.expiresAt };
  }

  // Parent-only: enrolled phones (id, name, role) for the packing assignee picker.
  async function listDevices() {
    if (!session) return { ok: false, reason: "needs_session" };
    const r = await api("/api/travel/devices", { token: session.token });
    if (!r.ok || !r.json || !Array.isArray(r.json.devices)) return { ok: false, reason: (r.json && r.json.error) || "list_failed" };
    return { ok: true, devices: r.json.devices };
  }

  async function revokeDevice(deviceId) {
    if (!session) return { ok: false, reason: "needs_session" };
    const r = await api("/api/travel/devices/revoke", { method: "POST", body: { deviceId }, token: session.token });
    return r.ok ? { ok: true } : { ok: false, reason: (r.json && r.json.error) || "revoke_failed" };
  }

  return {
    enrollDevice,
    mintEnrollCode,
    listDevices,
    revokeDevice,
    authenticate,
    syncOnce,
    viewOnce,
    hasSession: () => session !== null,
    sessionRole: () => (session ? session.role : null),
    clearSession() {
      session = null;
    },
    // Exposed for the security test only: confirms the token never leaves memory.
    tokenForTest: () => (session ? session.token : null),
  };
}

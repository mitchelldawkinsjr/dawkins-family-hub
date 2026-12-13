// Dawkins Family Hub — travel companion server-side family store.
// Owns the authoritative merge (same conflict policy as the client, from the
// shared core module), the pull log (global seq cursor per family) and the
// storage limits. Trust boundaries enforced here:
//   * familyId and updatedBy are re-stamped from the authenticated session —
//     a client can never claim another family or another device;
//   * role rules (authorizeMutation) run BEFORE the merge, so a refused
//     mutation never touches the store or burns a seq;
//   * only a parent session pulls SENSITIVE_FIELDS (booking references,
//     document numbers); child and anonymous reads get copies without them.

import {
  LIMITS,
  RecordError,
  SCHEMA_VERSION,
  SENSITIVE_FIELDS,
  authorizeMutation,
  mergeRecords,
  recordBytes,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

// Returns a copy without the sensitive fields; never mutates the stored record.
export function redactForRole(record, role) {
  const keys = SENSITIVE_FIELDS[record.type];
  if (role === "parent" || !keys || !record.fields) return record;
  const fields = { ...record.fields };
  for (const key of keys) delete fields[key];
  return { ...record, fields };
}

// An edit made from a redacted copy omits the sensitive key entirely (an
// explicit "" still clears it): carry the stored value over instead of erasing it.
function keepOmittedSensitive(existing, record) {
  const keys = SENSITIVE_FIELDS[record.type];
  if (!keys || record.deleted || existing.deleted || existing.type !== record.type || !existing.fields) return record;
  let fields = null;
  for (const key of keys) {
    if (!(key in record.fields) && typeof existing.fields[key] === "string") {
      fields = fields ?? { ...record.fields };
      fields[key] = existing.fields[key];
    }
  }
  return fields ? { ...record, fields } : record;
}

export function createFamilyStore({ familyId, limits = LIMITS }) {
  const records = new Map(); // recordId -> envelope
  const changelog = []; // [{ seq, record }]
  let seq = 0;

  // --- persistence support --------------------------------------------------
  // The service (app.mjs) owns the single family.json file and snapshots
  // both the auth state and this store; export/restore are pure.

  function exportState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      familyId,
      seq,
      records: [...records.values()],
      changelog,
    };
  }

  function restoreState(state) {
    if (!state || typeof state !== "object") return;
    if (state.schemaVersion !== SCHEMA_VERSION) {
      // A store written by a NEWER schema must not be silently downgraded.
      throw new Error(
        `family store schema ${state.schemaVersion} unsupported by this build (expected ${SCHEMA_VERSION}) — upgrade the service first (fail closed)`
      );
    }
    if (state.familyId !== familyId) {
      throw new Error("family store belongs to a different familyId — refusing to start (fail closed)");
    }
    for (const record of state.records ?? []) {
      // Tampered or hand-edited state must fail closed rather than seed the
      // store with an envelope this build cannot interpret.
      validateEnvelope(record);
      records.set(record.id, record);
    }
    for (const entry of state.changelog ?? []) {
      if (!entry || !Number.isInteger(entry.seq)) {
        throw new Error("family store changelog is malformed — refusing to start (fail closed)");
      }
      validateEnvelope(entry.record);
      changelog.push({ seq: entry.seq, record: entry.record });
    }
    seq = Number.isInteger(state.seq) ? state.seq : 0;
  }

  // --- queries --------------------------------------------------------------

  // role: the session role, or null for an anonymous openRead view (redacted).
  function pull(cursor, limit, role = null) {
    const redact = (record) => redactForRole(record, role);
    const page = Math.max(1, Math.min(limit ?? limits.maxPullPage, limits.maxPullPage));
    if (!Number.isInteger(cursor) || cursor < 0) cursor = 0;
    // Fresh device (or a cursor ahead of us): full snapshot of current state.
    // The family store is capped (maxRecordsPerFamily), so a snapshot is one
    // bounded response; pagination applies to delta pulls.
    if (cursor === 0 || cursor > seq) {
      return { changes: [...records.values()].map(redact), cursor: seq, snapshot: true, truncated: false };
    }
    // Delta pull from the changelog. If the client's cursor predates the
    // evicted log window, it must re-snapshot (client resets to cursor 0).
    const missedWindow = cursor < seq && (changelog.length === 0 || changelog[0].seq > cursor + 1);
    if (missedWindow) return { stale: true };
    const entries = changelog.filter((entry) => entry.seq > cursor);
    const pageEntries = entries.slice(0, page);
    const lastSeq = pageEntries.length > 0 ? pageEntries[pageEntries.length - 1].seq : cursor;
    return {
      changes: pageEntries.map((entry) => redact(entry.record)),
      cursor: lastSeq,
      snapshot: false,
      truncated: entries.length > pageEntries.length,
    };
  }

  function totalBytes() {
    let bytes = 0;
    for (const record of records.values()) bytes += recordBytes(record);
    return bytes;
  }

  // The cap applies to LIVE records. Tombstones stay in the map/changelog so
  // every device converges, but they do not consume a family slot — otherwise
  // a family could never replace a deleted trip.
  function liveCount() {
    let count = 0;
    for (const record of records.values()) if (!record.deleted) count += 1;
    return count;
  }

  function usage() {
    return {
      records: liveCount(),
      tombstones: records.size - liveCount(),
      recordCap: limits.maxRecordsPerFamily,
      bytes: totalBytes(),
    };
  }

  // --- mutations ------------------------------------------------------------

  // records: raw envelopes from a device; author: { deviceId, role } from the
  // authenticated session. Every envelope is re-stamped before validation.
  function push(rawRecords, author) {
    const results = [];
    if (!Array.isArray(rawRecords) || rawRecords.length === 0) {
      return { results, usage: usage() };
    }
    if (rawRecords.length > limits.maxPushBatch) {
      return { error: "push_batch_too_large", maxPushBatch: limits.maxPushBatch };
    }
    for (const raw of rawRecords) {
      const recordId = raw && typeof raw.id === "string" ? raw.id : null;
      // A refusal returns the hub's copy (redacted like a pull) so the device
      // can drop its refused local version; no record means "discard yours".
      const reject = (reason) => {
        const current = recordId ? records.get(recordId) : undefined;
        results.push({ id: recordId, status: "rejected", reason, ...(current ? { record: redactForRole(current, author.role) } : {}) });
      };
      try {
        if (!raw || typeof raw !== "object") throw new RecordError("invalid_envelope");
        // Trust boundary: authorship and family are derived from the session.
        const record = { ...raw, familyId, updatedBy: author.deviceId };
        validateEnvelope(record);
        const existing = records.get(record.id) ?? null;
        const decision = authorizeMutation(record, author.role, existing);
        if (!decision.ok) {
          reject(decision.reason);
          continue; // refused mutation never reaches the store or the pull log
        }
        const existingLive = existing !== null && !existing.deleted;
        if (!record.deleted && !existingLive && liveCount() >= limits.maxRecordsPerFamily) {
          reject("family_record_cap");
          continue;
        }
        const winner = existing ? mergeRecords(existing, record) : record;
        if (winner === existing) {
          // Either an idempotent replay (identical writer tuple — no seq
          // burn, client gets the authoritative record back) or a losing
          // conflict: the incumbent stays and the pusher learns it lost.
          const idempotent =
            existing.updatedAt === record.updatedAt &&
            existing.updatedBy === record.updatedBy &&
            existing.version === record.version;
          results.push({ id: recordId, status: idempotent ? "applied" : "superseded", record: existing });
          continue;
        }
        const stored = existing ? keepOmittedSensitive(existing, winner) : winner;
        records.set(record.id, stored);
        seq += 1;
        changelog.push({ seq, record: stored });
        while (changelog.length > limits.maxChangelogEntries) changelog.shift(); // evict oldest
        results.push({ id: recordId, status: "applied", record: stored });
      } catch (err) {
        reject(err instanceof RecordError ? err.reason : "invalid_envelope");
      }
    }
    return { results, usage: usage() };
  }

  return {
    exportState,
    restoreState,
    pull,
    push,
    usage,
    getRecord: (id) => records.get(id) ?? null,
    recordCount: () => records.size,
    currentSeq: () => seq,
  };
}

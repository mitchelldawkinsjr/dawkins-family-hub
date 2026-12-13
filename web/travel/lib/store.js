// Dawkins Family Hub — travel companion local store.
// Local-first, localStorage-backed cache of trip records plus an offline
// outbox. SECURITY INVARIANT: this store only ever persists trip data, the
// non-secret device id and the sync cursor. Passcodes, session tokens and
// enrollment codes live in memory only (see docs/travel/threat-model.md).

import { LIMITS, RecordError, SENSITIVE_FIELDS, mergeRecords, recordBytes, validateEnvelope } from "./core.js";

// Same writer tuple, but the cached copy was pulled redacted (child/anonymous)
// and the incoming one carries the sensitive values: the fuller copy wins.
function fillsRedacted(existing, record) {
  if (existing.version !== record.version || existing.updatedAt !== record.updatedAt) return false;
  if (existing.updatedBy !== record.updatedBy || !existing.fields || !record.fields) return false;
  return (SENSITIVE_FIELDS[record.type] || []).some((key) => key in record.fields && !(key in existing.fields));
}

export const STORAGE_KEYS = {
  records: "dfh.travel.records.v1",
  outbox: "dfh.travel.outbox.v1",
  device: "dfh.travel.device.v1",
  deviceName: "dfh.travel.device-name.v1",
  cursor: "dfh.travel.cursor.v1",
  quarantine: "dfh.travel.quarantine.v1",
  // Non-secret freshness marker for the read-only schedule. No credential or
  // API response is ever written here.
  lastSync: "dfh.travel.lastsync.v1",
};

// The complete allowlist of storage keys this app may write. Tests scan the
// dump against this list, so any new key must be justified here.
export const STORAGE_KEY_ALLOWLIST = Object.values(STORAGE_KEYS);

export class StorageFullError extends Error {
  constructor(cause) {
    super("local storage is full");
    this.name = "StorageFullError";
    this.reason = "storage_full";
    this.cause = cause ?? null;
  }
}

export class OutboxFullError extends Error {
  constructor(cap) {
    super(`offline queue is full (${cap} entries)`);
    this.name = "OutboxFullError";
    this.reason = "outbox_full";
    this.cap = cap;
  }
}

function readJson(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback; // unreadable cache never blocks cold start
  }
}

function writeJson(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch (err) {
    throw new StorageFullError(err);
  }
}

export function createLocalStore({ storage, limits = LIMITS }) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw new Error("createLocalStore requires a storage implementation");
  }

  function recordsMap() {
    return readJson(storage, STORAGE_KEYS.records, {});
  }

  function saveRecords(map) {
    writeJson(storage, STORAGE_KEYS.records, map);
  }

  function liveCount(map) {
    let count = 0;
    for (const record of Object.values(map)) if (!record.deleted) count += 1;
    return count;
  }

  return {
    getDeviceId() {
      const value = readJson(storage, STORAGE_KEYS.device, null);
      return typeof value === "string" ? value : null;
    },
    setDeviceId(id) {
      writeJson(storage, STORAGE_KEYS.device, id);
    },
    getDeviceName() {
      const value = readJson(storage, STORAGE_KEYS.deviceName, "");
      return typeof value === "string" ? value : "";
    },
    setDeviceName(name) {
      writeJson(storage, STORAGE_KEYS.deviceName, String(name).slice(0, 60));
    },
    getCursor() {
      return readJson(storage, STORAGE_KEYS.cursor, 0);
    },
    setCursor(seq) {
      writeJson(storage, STORAGE_KEYS.cursor, seq);
    },
    getLastSyncedAt() {
      const value = readJson(storage, STORAGE_KEYS.lastSync, null);
      return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
    },
    setLastSyncedAt(at) {
      if (typeof at !== "number" || !Number.isInteger(at) || at < 0) return;
      writeJson(storage, STORAGE_KEYS.lastSync, at);
    },

    getRecord(id) {
      return recordsMap()[id] ?? null;
    },

    listRecords(type, { tripId } = {}) {
      const all = recordsMap();
      const list = Object.values(all).filter((record) => {
        if (record.type !== type || record.deleted) return false;
        if (tripId && record.fields && record.fields.tripId !== tripId) return false;
        return true;
      });
      list.sort((a, b) => a.updatedAt - b.updatedAt || String(a.id).localeCompare(String(b.id)));
      return list;
    },

    // Merge an envelope into the local cache; returns what won.
    upsert(record) {
      validateEnvelope(record);
      const map = recordsMap();
      const existing = map[record.id] ?? null;
      const existingLive = existing !== null && !existing.deleted;
      if (!record.deleted && !existingLive && liveCount(map) >= limits.maxRecordsPerFamily) {
        // Mirror the server cap locally so an offline device cannot grow
        // without bound and then be unable to sync.
        throw new RecordError("family_record_cap");
      }
      const winner = !existing || fillsRedacted(existing, record) ? record : mergeRecords(existing, record);
      map[record.id] = winner;
      saveRecords(map);
      return { applied: winner === record, record: winner };
    },

    // Undo a local write the hub refused. The refused copy may out-rank the
    // hub's in mergeRecords, so it is overwritten (not merged) with the hub's
    // copy, or dropped when the hub has none or sends one this build rejects.
    revert(id, hubRecord) {
      const map = recordsMap();
      let keep = null;
      try {
        if (hubRecord && hubRecord.id === id) {
          validateEnvelope(hubRecord);
          keep = hubRecord;
        }
      } catch {
        keep = null;
      }
      if (keep) map[id] = keep;
      else delete map[id];
      saveRecords(map);
    },

    // --- offline outbox -----------------------------------------------------

    outbox() {
      const list = readJson(storage, STORAGE_KEYS.outbox, []);
      return Array.isArray(list) ? list : [];
    },

    enqueue(record) {
      validateEnvelope(record);
      const list = this.outbox();
      if (list.length >= limits.clientOutboxCap) throw new OutboxFullError(limits.clientOutboxCap);
      list.push({ record });
      writeJson(storage, STORAGE_KEYS.outbox, list);
    },

    outboxRemoveAt(index) {
      const list = this.outbox();
      if (index < 0 || index >= list.length) return false;
      list.splice(index, 1);
      writeJson(storage, STORAGE_KEYS.outbox, list);
      return true;
    },

    outboxClear() {
      storage.removeItem(STORAGE_KEYS.outbox);
    },

    // --- inbound sync -------------------------------------------------------

    applyRemote(records) {
      const summary = { applied: 0, superseded: 0, quarantined: 0 };
      const quarantined = readJson(storage, STORAGE_KEYS.quarantine, []);
      for (const record of Array.isArray(records) ? records : []) {
        try {
          const result = this.upsert(record);
          if (result.applied) summary.applied += 1;
          else summary.superseded += 1;
        } catch (err) {
          // Fail closed: records this build cannot understand are quarantined
          // (kept out of the cache the UI renders) instead of being merged.
          summary.quarantined += 1;
          // Never copy an oversized envelope into persistent storage: the
          // reason and id are enough to diagnose it later.
          let safeRecord = null;
          try {
            if (record && recordBytes(record) <= limits.maxRecordBytes) safeRecord = record;
          } catch {
            safeRecord = null;
          }
          quarantined.push({
            reason: err instanceof RecordError ? err.reason : "invalid_record",
            receivedAt: Date.now(),
            recordId: record && typeof record.id === "string" ? record.id : null,
            record: safeRecord,
          });
        }
      }
      const cap = limits.maxQuarantineEntries ?? LIMITS.maxQuarantineEntries;
      while (quarantined.length > cap) quarantined.shift();
      writeJson(storage, STORAGE_KEYS.quarantine, quarantined);
      return summary;
    },

    quarantine() {
      const list = readJson(storage, STORAGE_KEYS.quarantine, []);
      return Array.isArray(list) ? list : [];
    },

    // --- observability ------------------------------------------------------

    usage() {
      const all = recordsMap();
      let bytes = 0;
      for (const record of Object.values(all)) bytes += recordBytes(record);
      return {
        records: liveCount(all),
        tombstones: Object.keys(all).length - liveCount(all),
        bytes,
        recordCap: limits.maxRecordsPerFamily,
      };
    },

    // Full dump of everything this app persists. Used by the security test
    // (no credentials in cache) and by the manual export feature.
    dump() {
      const out = {};
      for (const key of STORAGE_KEY_ALLOWLIST) {
        const raw = storage.getItem(key);
        if (raw !== null && raw !== undefined) out[key] = raw;
      }
      return out;
    },
  };
}

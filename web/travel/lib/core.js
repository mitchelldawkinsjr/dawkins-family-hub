// Dawkins Family Hub — travel companion core.
// Single definition of the local-first trip data model, storage limits and
// conflict policy. This module is imported by the browser app AND by the
// reference server (server/travel/*), so client and server always agree.
// Pure ES module: no Node-only or browser-only APIs at import time.

export const SCHEMA_VERSION = 1;

// Shared limits (see docs/travel/architecture.md "Storage limits").
export const LIMITS = {
  maxRecordBytes: 16 * 1024, // one envelope (JSON bytes)
  maxRecordsPerFamily: 2000, // server-side family store cap (live records)
  maxPushBatch: 50, // records per push request
  maxChangelogEntries: 10000, // server pull log length before eviction
  maxPullPage: 500, // records per pull response
  clientOutboxCap: 500, // offline queue length on a device
  maxQuarantineEntries: 200, // unreadable/future records kept aside on a device
};

export const ROLES = ["parent", "child"];

// Enrollment codes are generated from an unambiguous alphabet (no I/L/O/0/1)
// and always have the shape TRV-XXXX-XXXX. Keep the validator in the shared
// module so the browser and the service cannot disagree.
export const ENROLL_CODE_RE = /^TRV-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

export function isValidEnrollCode(value) {
  return typeof value === "string" && ENROLL_CODE_RE.test(value);
}

export class RecordError extends Error {
  constructor(reason, details) {
    super(reason);
    this.name = "RecordError";
    this.reason = reason;
    this.details = details ?? null;
  }
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const RECORD_TYPES = ["trip", "journal-entry", "packing-item"];

export function isValidId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

export function recordBytes(record) {
  return new TextEncoder().encode(JSON.stringify(record)).length;
}

export function newRecord({ type, id, fields, version, updatedAt, updatedBy, deleted = false }) {
  const record = { schema: SCHEMA_VERSION, type, id, fields, version, updatedAt, updatedBy, deleted };
  return record;
}

// Field validators ----------------------------------------------------------

function str(value, { label, required, max }) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new RecordError("invalid_fields", `${label} is required`);
    return;
  }
  if (typeof value !== "string") throw new RecordError("invalid_fields", `${label} must be a string`);
  if (value.length > max) throw new RecordError("invalid_fields", `${label} longer than ${max} chars`);
}

function validateFields(type, fields) {
  if (type === "trip") {
    str(fields.title, { label: "title", required: true, max: 120 });
    str(fields.destination, { label: "destination", required: false, max: 120 });
    if (fields.startDate !== undefined && fields.startDate !== "" && !DATE_RE.test(fields.startDate)) {
      throw new RecordError("invalid_fields", "startDate must be YYYY-MM-DD");
    }
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    return;
  }
  if (type === "journal-entry") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.text, { label: "text", required: true, max: 4000 });
    if (typeof fields.at !== "number" || !Number.isInteger(fields.at) || fields.at < 0) {
      throw new RecordError("invalid_fields", "at must be an epoch ms integer");
    }
    return;
  }
  if (type === "packing-item") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.label, { label: "label", required: true, max: 200 });
    if (typeof fields.packed !== "boolean") throw new RecordError("invalid_fields", "packed must be boolean");
    return;
  }
  throw new RecordError("unknown_type", type);
}

// Envelope validation -------------------------------------------------------

export function validateEnvelope(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new RecordError("invalid_envelope");
  }
  if (record.schema !== SCHEMA_VERSION) {
    if (typeof record.schema === "number" && record.schema > SCHEMA_VERSION) {
      // Fail closed: a future schema must never be merged by this build.
      throw new RecordError("schema_version_ahead", record.schema);
    }
    throw new RecordError("schema_version_unsupported", record.schema);
  }
  if (!RECORD_TYPES.includes(record.type)) throw new RecordError("unknown_type", record.type);
  if (!isValidId(record.id)) throw new RecordError("invalid_id");
  if (record.familyId !== undefined && record.familyId !== null) {
    if (typeof record.familyId !== "string" || record.familyId.length < 1 || record.familyId.length > 64) {
      throw new RecordError("invalid_family_id");
    }
  }
  if (!record.fields || typeof record.fields !== "object" || Array.isArray(record.fields)) {
    throw new RecordError("invalid_fields");
  }
  if (typeof record.version !== "number" || !Number.isInteger(record.version) || record.version < 1) {
    throw new RecordError("invalid_version");
  }
  if (typeof record.updatedAt !== "number" || !Number.isInteger(record.updatedAt) || record.updatedAt < 0) {
    throw new RecordError("invalid_updated_at");
  }
  if (typeof record.updatedBy !== "string" || record.updatedBy.length < 1 || record.updatedBy.length > 64) {
    throw new RecordError("invalid_updated_by");
  }
  if (record.deleted !== undefined && typeof record.deleted !== "boolean") {
    throw new RecordError("invalid_deleted");
  }
  validateFields(record.type, record.fields);
  const bytes = recordBytes(record);
  if (bytes > LIMITS.maxRecordBytes) throw new RecordError("record_too_large", bytes);
}

// Version migrations --------------------------------------------------------
// v1 is the first schema, so there is nothing older to migrate yet. The hook
// exists so future versions have one obvious place to upgrade inbound data;
// anything newer than SCHEMA_VERSION is rejected above (fail closed).

export function migrateRecord(record) {
  if (record.schema === SCHEMA_VERSION) return record;
  throw new RecordError("schema_version_unsupported", record.schema);
}

// Conflict policy -----------------------------------------------------------
// Last-writer-wins with a deterministic tiebreak on (version, updatedAt,
// updatedBy). `version` is a per-record Lamport counter: a writer always
// bumps from the highest version it has seen. Tombstones are ordinary
// records with deleted=true and win the same way. Because journal entries
// and packing items are append-only types, concurrent offline edits rarely
// collide; when they do, the loser is reported as "superseded" and the
// server returns the authoritative record so every device converges.

function sameRecord(a, b) {
  return a.version === b.version && a.updatedAt === b.updatedAt && a.updatedBy === b.updatedBy;
}

export function mergeRecords(a, b) {
  if (sameRecord(a, b)) return a; // identical writer — keep incumbent (idempotent replay)
  if (b.version !== a.version) return b.version > a.version ? b : a;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt > a.updatedAt ? b : a;
  return b.updatedBy > a.updatedBy ? b : a; // deterministic final tiebreak (clock skew)
}

// Role policy ---------------------------------------------------------------

export function authorizeMutation(record, role, existing) {
  if (role === "parent") return { ok: true };
  if (role !== "child") return { ok: false, reason: "role_forbidden" };
  if (record.deleted) return { ok: false, reason: "role_forbidden" }; // children cannot tombstone
  if (record.type !== "journal-entry" && record.type !== "packing-item") {
    return { ok: false, reason: "role_forbidden" }; // children cannot create/edit trips
  }
  // Children may only mutate records they authored (server re-stamps
  // updatedBy to the authenticated device before this check runs).
  if (existing && existing.updatedBy !== record.updatedBy) {
    return { ok: false, reason: "role_forbidden" };
  }
  return { ok: true };
}

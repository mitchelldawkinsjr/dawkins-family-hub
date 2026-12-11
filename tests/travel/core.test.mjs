// Unit tests for the shared core module (schema, limits, conflict policy,
// role rules) used by BOTH the browser app and the reference server.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS,
  RecordError,
  SCHEMA_VERSION,
  authorizeMutation,
  isValidId,
  mergeRecords,
  migrateRecord,
  newRecord,
  recordBytes,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

function tripRecord(overrides = {}) {
  return newRecord({
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Cabin Weekend", destination: "Blue Ridge", startDate: "2026-07-04", notes: "" },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...overrides,
  });
}

test("validateEnvelope accepts a well-formed trip and stamps schema version", () => {
  const record = tripRecord();
  validateEnvelope(record);
  assert.equal(record.schema, SCHEMA_VERSION);
});

test("validateEnvelope rejects future schema versions (fail closed)", () => {
  const record = tripRecord({ version: 1 });
  record.schema = SCHEMA_VERSION + 1;
  assert.throws(() => validateEnvelope(record), (err) => {
    assert.ok(err instanceof RecordError);
    assert.equal(err.reason, "schema_version_ahead");
    return true;
  });
});

test("validateEnvelope rejects unsupported/older schema versions", () => {
  const record = tripRecord();
  record.schema = 0;
  assert.throws(() => validateEnvelope(record), (err) => err.reason === "schema_version_unsupported");
});

test("migrateRecord passes current schema through and fails closed otherwise", () => {
  const record = tripRecord();
  assert.equal(migrateRecord(record), record);
  assert.throws(() => migrateRecord({ ...record, schema: SCHEMA_VERSION + 2 }), (err) => err.reason !== null);
});

test("validateEnvelope rejects unknown record types and bad ids", () => {
  assert.throws(() => validateEnvelope(tripRecord({ type: "hotel-booking" })), (e) => e.reason === "unknown_type");
  assert.throws(() => validateEnvelope(tripRecord({ id: "not-a-uuid" })), (e) => e.reason === "invalid_id");
  assert.equal(isValidId("not-a-uuid"), false);
});

test("journal entries require a trip id and text", () => {
  const tripId = crypto.randomUUID();
  const base = { type: "journal-entry", fields: { tripId, text: "hi", at: 5 }, version: 1, updatedAt: 1, updatedBy: "d_child" };
  const entry = newRecord({ ...base, id: crypto.randomUUID() });
  validateEnvelope(entry);
  assert.throws(() => validateEnvelope(newRecord({ ...base, id: crypto.randomUUID(), fields: { text: "hi", at: 5 } })), RecordError);
  assert.throws(
    () => validateEnvelope(newRecord({ ...base, id: crypto.randomUUID(), fields: { tripId: "nope", text: "hi", at: 1 } })),
    RecordError
  );
});

test("oversized envelopes are rejected by the shared byte limit", () => {
  const record = tripRecord();
  // Valid short text fields plus an unconstrained extra field: the byte cap
  // is the backstop for content the type schema does not enumerate.
  record.fields.blob = "x".repeat(LIMITS.maxRecordBytes);
  assert.throws(() => validateEnvelope(record), (err) => err.reason === "record_too_large");
  assert.ok(recordBytes(tripRecord()) < LIMITS.maxRecordBytes);
});

test("conflict policy: higher version wins regardless of clock", () => {
  const older = tripRecord({ version: 3, updatedAt: 5_000 });
  const newer = tripRecord({ version: 4, updatedAt: 1_000 });
  assert.equal(mergeRecords(older, newer), newer);
  // The winner is the same regardless of argument order (convergence).
  assert.equal(mergeRecords(newer, older), newer);
});

test("conflict policy: equal versions break ties by updatedAt, then updatedBy", () => {
  const a = tripRecord({ version: 4, updatedAt: 5_000, updatedBy: "d_a" });
  const b = tripRecord({ version: 4, updatedAt: 6_000, updatedBy: "d_a" });
  assert.equal(mergeRecords(a, b), b);
  const c = tripRecord({ version: 4, updatedAt: 6_000, updatedBy: "d_b" });
  assert.equal(mergeRecords(a, c), c); // deterministic even with clock skew
  assert.equal(mergeRecords(c, a), c); // symmetric
});

test("conflict policy: identical writer tuple is an idempotent replay", () => {
  const a = tripRecord({ version: 4, updatedAt: 5_000, updatedBy: "d_a" });
  const b = { ...a, fields: { ...a.fields } };
  assert.equal(mergeRecords(a, b), a);
});

test("conflict policy: tombstones win like any record", () => {
  const alive = tripRecord({ version: 5, updatedAt: 5_000, updatedBy: "d_parent", deleted: false });
  const tombstone = tripRecord({ version: 6, updatedAt: 4_000, updatedBy: "d_parent", deleted: true });
  assert.equal(mergeRecords(alive, tombstone), tombstone);
  assert.equal(mergeRecords(tombstone, alive), tombstone);
});

test("role rules: parents mutate anything, children are append-only on their own records", () => {
  const trip = tripRecord();
  const entry = newRecord({
    type: "journal-entry",
    id: crypto.randomUUID(),
    fields: { tripId: trip.id, text: "my note", at: 1 },
    version: 1,
    updatedAt: 1,
    updatedBy: "d_child",
  });
  assert.deepEqual(authorizeMutation(trip, "parent", null), { ok: true });
  assert.deepEqual(authorizeMutation(entry, "child", null), { ok: true });
  assert.deepEqual(authorizeMutation(entry, "child", { updatedBy: "d_child" }), { ok: true });
  // child cannot touch trips, tombstone anything, or edit someone else's record
  assert.equal(authorizeMutation(trip, "child", null).reason, "role_forbidden");
  assert.equal(authorizeMutation({ ...entry, deleted: true }, "child", null).reason, "role_forbidden");
  assert.equal(authorizeMutation(entry, "child", { updatedBy: "d_parent" }).reason, "role_forbidden");
  assert.equal(authorizeMutation(entry, "guest", null).reason, "role_forbidden");
});

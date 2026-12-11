// WS3 shared-model tests: ticket, reservation and travel-document envelopes
// must validate identically in the browser and the reference service, reject
// bad cross-field dates, stay inside the 16 KiB record bound, and remain
// parent-only for children.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DOCUMENT_KINDS,
  RECORD_TYPES,
  RESERVATION_KINDS,
  RecordError,
  SENSITIVE_FIELDS,
  TICKET_KINDS,
  authorizeMutation,
  newRecord,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

function record(type, fields, overrides = {}) {
  return newRecord({
    type,
    id: crypto.randomUUID(),
    fields,
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...overrides,
  });
}

function ticket(overrides = {}) {
  return record("ticket", {
    tripId: TRIP_ID,
    kind: "flight",
    title: "AF 1234 to Rome",
    provider: "Air France",
    confirmation: "CONF-FLIGHT-7788",
    passenger: "Maya Dawkins",
    date: "2026-12-20",
    time: "09:15",
    timeZone: "Europe/Paris",
    endDate: "2026-12-20",
    endTime: "11:30",
    location: "CDG Terminal 2E",
    destination: "FCO",
    seat: "12A",
    gate: "B7",
    notes: "Boarding closes 20 minutes before departure.",
    ...overrides,
  });
}

function reservation(overrides = {}) {
  return record("reservation", {
    tripId: TRIP_ID,
    kind: "lodging",
    title: "Hotel Lutetia",
    provider: "Hotel Lutetia",
    confirmation: "CONF-HOTEL-4455",
    date: "2026-12-20",
    time: "15:00",
    timeZone: "Europe/Paris",
    endDate: "2026-12-24",
    address: "45 Boulevard Raspail, Paris",
    phone: "+33 1 49 54 46 00",
    notes: "Late check-in requested.",
    ...overrides,
  });
}

function document(overrides = {}) {
  return record("travel-document", {
    kind: "passport",
    title: "Maya passport",
    holder: "Maya Dawkins",
    number: "P12345678",
    issuingCountry: "USA",
    issueDate: "2018-05-01",
    expiryDate: "2028-05-01",
    notes: "Kept in the blue travel folder.",
    ...overrides,
  });
}

function reasonOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof RecordError, `expected RecordError, got ${err}`);
    return err.reason;
  }
  assert.fail("expected validation to throw");
}

test("ticket, reservation and travel-document envelopes validate and round-trip", () => {
  for (const type of ["ticket", "reservation", "travel-document"]) {
    assert.ok(RECORD_TYPES.includes(type), `${type} must be a shared record type`);
  }
  assert.ok(TICKET_KINDS.includes("flight"));
  assert.ok(RESERVATION_KINDS.includes("lodging"));
  assert.ok(DOCUMENT_KINDS.includes("passport"));

  const samples = [ticket(), reservation(), document()];
  for (const sample of samples) {
    assert.doesNotThrow(() => validateEnvelope(sample));
    assert.doesNotThrow(() => validateEnvelope(JSON.parse(JSON.stringify(sample))));
  }

  // Sensitive fields are defined once and match the renderer's contract.
  assert.deepEqual(SENSITIVE_FIELDS.ticket, ["confirmation"]);
  assert.deepEqual(SENSITIVE_FIELDS.reservation, ["confirmation"]);
  assert.deepEqual(SENSITIVE_FIELDS["travel-document"], ["number"]);
});

test("wallet records reject missing, unknown or malformed fields", () => {
  assert.equal(reasonOf(() => validateEnvelope(ticket({ tripId: "not-an-id" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ kind: "spaceship" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ title: "" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ title: "x".repeat(161) }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ date: "2026-02-30" }))), "invalid_date");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ time: "24:00" }))), "invalid_time");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ timeZone: "+05:30" }))), "invalid_time_zone");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ timeZone: "Not/AZone" }))), "invalid_time_zone");

  assert.equal(reasonOf(() => validateEnvelope(reservation({ kind: "castle" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(reservation({ date: "2026-13-01" }))), "invalid_date");
  assert.equal(reasonOf(() => validateEnvelope(reservation({ phone: "1".repeat(41) }))), "invalid_fields");

  assert.equal(reasonOf(() => validateEnvelope(document({ kind: "library-card" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(document({ title: "" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(document({ issueDate: "2029-01-01", expiryDate: "2028-01-01" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(document({ number: "9".repeat(65) }))), "invalid_fields");
});

test("cross-field date and time ordering is enforced", () => {
  assert.equal(reasonOf(() => validateEnvelope(ticket({ endDate: "2026-12-19" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ endTime: "08:00" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(ticket({ endDate: "2026-12-20", endTime: "08:00" }))), "invalid_fields");
  // An overnight arrival (next date) may have an earlier wall-clock time.
  assert.doesNotThrow(() =>
    validateEnvelope(ticket({ endDate: "2026-12-21", endTime: "01:00" }))
  );
  assert.equal(reasonOf(() => validateEnvelope(reservation({ endDate: "2026-12-19" }))), "invalid_fields");
});

test("an oversized envelope is rejected instead of entering the cache", () => {
  const huge = ticket();
  huge.padding = "x".repeat(17_000);
  assert.equal(reasonOf(() => validateEnvelope(huge)), "record_too_large");
});

test("children can read but never create, edit or tombstone wallet records", () => {
  for (const sample of [ticket(), reservation(), document()]) {
    assert.deepEqual(authorizeMutation(sample, "parent", null), { ok: true });
    assert.deepEqual(authorizeMutation(sample, "child", null), {
      ok: false,
      reason: "role_forbidden",
    });

    const tombstone = { ...sample, deleted: true, version: 2 };
    assert.deepEqual(authorizeMutation(tombstone, "child", sample), {
      ok: false,
      reason: "role_forbidden",
    });
  }

  // Child append-only types keep working exactly as before.
  const entry = record("journal-entry", { tripId: TRIP_ID, text: "Pool day", at: 1_000 });
  assert.deepEqual(authorizeMutation(entry, "child", null), { ok: true });
});

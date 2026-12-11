// Family remote check-ins: an additive record type kids may create but not delete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeMutation, newRecord, validateEnvelope, RecordError } from "../../web/travel/lib/core.js";

const tripId = "11111111-1111-4111-8111-111111111111";
const checkIn = (fields, extra = {}) =>
  newRecord({
    type: "check-in",
    id: "22222222-2222-4222-8222-222222222222",
    fields: { tripId, place: "Deck 15 · Lido & pools", who: "Maya", at: 1, ...fields },
    version: 1,
    updatedAt: 1,
    updatedBy: "d_kid",
    ...extra,
  });

test("check-in validates place (max 120), who (max 60) and at", () => {
  validateEnvelope(checkIn({}));
  assert.throws(() => validateEnvelope(checkIn({ place: "" })), RecordError);
  assert.throws(() => validateEnvelope(checkIn({ place: "x".repeat(121) })), RecordError);
  assert.throws(() => validateEnvelope(checkIn({ who: "x".repeat(61) })), RecordError);
  assert.throws(() => validateEnvelope(checkIn({ at: "now" })), RecordError);
});

test("kids may check in but not delete a check-in", () => {
  assert.equal(authorizeMutation(checkIn({}), "child", null).ok, true);
  assert.equal(authorizeMutation(checkIn({}, { deleted: true }), "child", null).ok, false);
  assert.equal(authorizeMutation(checkIn({}, { deleted: true }), "parent", null).ok, true);
});

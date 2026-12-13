// Travel M2 WS5 core tests. The shared module is imported by the browser and
// the reference service, so these checks define the contract both sides obey:
// packing categories/assignments, one-way notices, child-safe permissions and
// deterministic checklist convergence.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PACKING_CATEGORIES,
  RecordError,
  authorizeMutation,
  mergeRecords,
  newRecord,
  packingCategoryLabel,
  sortAnnouncements,
  sortPackingItems,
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

function packing(fieldOverrides = {}, envelopeOverrides = {}) {
  return record(
    "packing-item",
    {
      tripId: TRIP_ID,
      label: "Passports",
      packed: false,
      category: "documents",
      assignedTo: "d_child",
      ...fieldOverrides,
    },
    envelopeOverrides
  );
}

function announcement(fieldOverrides = {}, envelopeOverrides = {}) {
  return record(
    "announcement",
    {
      tripId: TRIP_ID,
      text: "Meet at the cabin at 5pm.",
      who: "Mom",
      at: 1_000,
      ...fieldOverrides,
    },
    envelopeOverrides
  );
}

test("packing items accept a closed category and one bounded device assignment", () => {
  const item = packing();
  validateEnvelope(item);
  assert.equal(item.fields.category, "documents");
  assert.equal(item.fields.assignedTo, "d_child");

  // Category and assignment are optional, so older packing items stay valid.
  validateEnvelope(packing({ category: undefined, assignedTo: undefined }));
  validateEnvelope(packing({ category: "", assignedTo: "" }));

  for (const category of PACKING_CATEGORIES) {
    validateEnvelope(packing({ category }));
  }
  assert.equal(packingCategoryLabel("prep"), "Trip prep");
  assert.equal(packingCategoryLabel("unknown"), "Other");

  assert.throws(
    () => validateEnvelope(packing({ category: "souvenirs" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(packing({ assignedTo: "<img src=x>" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(packing({ assignedTo: "x".repeat(65) })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
});

test("announcements are parent-authored one-way notices with no reply or delivery field", () => {
  const notice = announcement();
  validateEnvelope(notice);
  assert.equal("recipients" in notice.fields, false);
  assert.equal("replyTo" in notice.fields, false);
  assert.equal("delivered" in notice.fields, false);

  validateEnvelope(announcement({ pinned: true }));
  assert.throws(
    () => validateEnvelope(announcement({ text: "" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(announcement({ text: "x".repeat(1001) })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(announcement({ at: "now" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(announcement({ pinned: "yes" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
});

test("a child may tick only their own or assigned packing item and cannot post notices", () => {
  const original = packing({ packed: false, assignedTo: "d_child" });
  const tick = {
    ...original,
    fields: { ...original.fields, packed: true },
    version: 2,
    updatedAt: 2_000,
    updatedBy: "d_child",
  };
  assert.deepEqual(authorizeMutation(tick, "child", original), { ok: true });

  // Authored by the child, even without an assignment: still tickable.
  const own = packing({ packed: false, assignedTo: "" }, { updatedBy: "d_child" });
  assert.deepEqual(
    authorizeMutation({ ...own, fields: { ...own.fields, packed: true }, version: 2, updatedAt: 2_000 }, "child", own),
    { ok: true }
  );

  // Re-label, re-categorise or re-assign is refused even on a tickable item.
  for (const changed of [
    { ...tick, fields: { ...tick.fields, label: "Sunscreen" } },
    { ...tick, fields: { ...tick.fields, category: "gear" } },
    { ...tick, fields: { ...tick.fields, assignedTo: "d_parent" } },
    { ...tick, fields: { ...tick.fields, hiddenNote: "smuggled" } },
  ]) {
    assert.deepEqual(authorizeMutation(changed, "child", original), {
      ok: false,
      reason: "role_forbidden",
    });
  }

  // Someone else's unassigned item is not tickable.
  const parents = packing({ packed: false, assignedTo: "" }, { updatedBy: "d_parent" });
  assert.deepEqual(
    authorizeMutation(
      { ...parents, fields: { ...parents.fields, packed: true }, version: 2, updatedBy: "d_child" },
      "child",
      parents
    ),
    { ok: false, reason: "role_forbidden" }
  );

  // A child may add their own item but cannot assign it to another device.
  assert.deepEqual(authorizeMutation(packing({ assignedTo: "" }, { updatedBy: "d_child" }), "child", null), {
    ok: true,
  });
  assert.deepEqual(authorizeMutation(packing({ assignedTo: "d_child" }, { updatedBy: "d_child" }), "child", null), {
    ok: true,
  });
  assert.deepEqual(authorizeMutation(packing({ assignedTo: "d_parent" }, { updatedBy: "d_child" }), "child", null), {
    ok: false,
    reason: "role_forbidden",
  });

  // Notices stay parent-authored; children cannot create or tombstone them.
  const notice = announcement({}, { updatedBy: "d_child" });
  assert.deepEqual(authorizeMutation(notice, "child", null), { ok: false, reason: "role_forbidden" });
  const existingNotice = announcement({}, { updatedBy: "d_parent" });
  assert.deepEqual(authorizeMutation({ ...existingNotice, deleted: true }, "child", existingNotice), {
    ok: false,
    reason: "role_forbidden",
  });
  assert.deepEqual(authorizeMutation(notice, "parent", null), { ok: true });
});

test("checklist ordering and merge are deterministic regardless of input order", () => {
  const later = packing(
    { label: "Sunscreen", category: "toiletries", packed: false },
    { id: "00000000-0000-4000-8000-000000000001", updatedBy: "d_mom", updatedAt: 1_000 }
  );
  const earlier = packing(
    { label: "Passports", category: "documents", packed: true },
    { id: "00000000-0000-4000-8000-000000000002", updatedBy: "d_dad", updatedAt: 1_000 }
  );

  const forward = sortPackingItems([later, earlier]).map((item) => item.fields.label);
  const reverse = sortPackingItems([earlier, later]).map((item) => item.fields.label);
  assert.deepEqual(forward, ["Passports", "Sunscreen"]);
  assert.deepEqual(reverse, forward);

  // Same version and clock: the lexicographically larger author wins, and the
  // answer cannot depend on which side is passed first.
  const winner = mergeRecords(later, earlier);
  assert.equal(winner.updatedBy, "d_mom");
  assert.equal(mergeRecords(earlier, later).updatedBy, "d_mom");
  assert.equal(mergeRecords(winner, winner), winner, "identical writer tuple is an idempotent replay");
});

test("notices render newest first with a deterministic fallback", () => {
  const newer = announcement({ at: 2_000 }, { id: "00000000-0000-4000-8000-000000000001" });
  const older = announcement({ at: 1_000 }, { id: "00000000-0000-4000-8000-000000000002" });
  assertOrder(sortAnnouncements([older, newer]), [newer.id, older.id]);
  assertOrder(sortAnnouncements([newer, older]), [newer.id, older.id]);

  function assertOrder(items, expected) {
    assert.deepEqual(items.map((item) => item.id), expected);
  }
});

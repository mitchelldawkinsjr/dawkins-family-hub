// WS3 sync tests through the REAL reference service: wallet records follow
// the same author/family re-stamping, role matrix and conflict policy as the
// itinerary. Refused or stale mutations must never touch the store or burn a
// pull-log sequence.

import { test } from "node:test";
import assert from "node:assert/strict";
import { newRecord } from "../../web/travel/lib/core.js";
import { enrollChild } from "./helpers/env.mjs";
import {
  TEST_KID_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

function ticket(overrides = {}, envelope = {}) {
  return newRecord({
    type: "ticket",
    id: crypto.randomUUID(),
    fields: {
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
      notes: "",
      ...overrides,
    },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...envelope,
  });
}

function document(overrides = {}) {
  return newRecord({
    type: "travel-document",
    id: crypto.randomUUID(),
    fields: {
      kind: "passport",
      title: "Maya passport",
      holder: "Maya Dawkins",
      number: "P12345678",
      issuingCountry: "USA",
      issueDate: "2018-05-01",
      expiryDate: "2028-05-01",
      notes: "",
      ...overrides,
    },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
  });
}

function push(origin, token, changes) {
  return apiFetch(origin, "/api/travel/sync/push", {
    method: "POST",
    token,
    body: { changes },
  });
}

test("an authenticated parent wallet push applies and is re-stamped to the session", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const sample = ticket({}, { familyId: "someone-elses-family", updatedBy: "forged-device" });

    const res = await push(origin, parent.token, [sample]);
    assert.equal(res.status, 200);
    assert.equal(res.json.results[0].status, "applied");

    const stored = service.store.getRecord(sample.id);
    assert.equal(stored.familyId, "dawkins-test");
    assert.equal(stored.updatedBy, parent.deviceId);
    assert.equal(stored.fields.confirmation, "CONF-FLIGHT-7788");

    const pull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(pull.status, 200);
    assert.equal(pull.json.changes.length, 1);
    assert.equal(pull.json.changes[0].type, "ticket");
  } finally {
    await stopTravelServer(service);
  }
});

test("a stale ticket edit cannot resurrect a tombstone", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const original = ticket();
    const applied = await push(origin, parent.token, [original]);
    assert.equal(applied.json.results[0].status, "applied");

    const tombstone = { ...original, version: 2, updatedAt: 2_000, deleted: true };
    const deleted = await push(origin, parent.token, [tombstone]);
    assert.equal(deleted.json.results[0].status, "applied");
    assert.equal(service.store.getRecord(original.id).deleted, true);

    // Stale device comes back with the old version but a later clock. The
    // version-first policy must keep the tombstone; the pushed record loses.
    const stale = { ...original, updatedAt: 9_999, fields: { ...original.fields, title: "Resurrected" } };
    const staleRes = await push(origin, parent.token, [stale]);
    assert.equal(staleRes.status, 200);
    assert.equal(staleRes.json.results[0].status, "superseded");
    assert.equal(staleRes.json.results[0].record.deleted, true);

    const stored = service.store.getRecord(original.id);
    assert.equal(stored.deleted, true);
    assert.equal(stored.version, 2);
    assert.equal(stored.fields.title, "AF 1234 to Rome");
  } finally {
    await stopTravelServer(service);
  }
});

test("child and unauthenticated wallet mutations never reach the store", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const existing = ticket();
    await push(origin, parent.token, [existing]);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    assert.equal(child.role, "child");

    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();

    // Substituted authorship: the client claims the parent device id, but the
    // server re-stamps from the child session before the role check.
    const forged = ticket({}, { updatedBy: parent.deviceId, updatedAt: 5_000 });
    const tombstone = { ...existing, version: 2, updatedAt: 6_000, deleted: true };
    const newDocument = document();

    const refused = await push(origin, child.token, [forged, tombstone, newDocument]);
    assert.equal(refused.status, 200);
    assert.deepEqual(
      refused.json.results.map((result) => [result.status, result.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );

    // Unauthenticated / originless / fake-token writes are refused earlier.
    const noToken = await push(origin, undefined, [forged]);
    assert.equal(noToken.status, 401);
    const fakeToken = await push(origin, "f".repeat(64), [forged]);
    assert.equal(fakeToken.status, 401);
    const noOrigin = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [forged] }),
    });
    assert.equal(noOrigin.status, 403);

    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(forged.id), null);
    assert.equal(service.store.getRecord(newDocument.id), null);
    assert.equal(service.store.getRecord(existing.id).deleted, false);

    // The same child can still append a journal entry: the policy is scoped,
    // not a blanket read-only session.
    const entry = newRecord({
      type: "journal-entry",
      id: crypto.randomUUID(),
      fields: { tripId: TRIP_ID, text: "Saw the Eiffel Tower", at: 7_000 },
      version: 1,
      updatedAt: 7_000,
      updatedBy: child.deviceId,
    });
    const allowed = await push(origin, child.token, [entry]);
    assert.equal(allowed.json.results[0].status, "applied");
    assert.ok(service.store.getRecord(entry.id));
  } finally {
    await stopTravelServer(service);
  }
});

test("child and anonymous pulls never carry booking references or document numbers", async () => {
  const { service, origin } = await startTravelServer({ openRead: true });
  try {
    const parent = await enrollParent(origin);
    const flight = ticket();
    await push(origin, parent.token, [flight]);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);

    // Snapshot pull as the child.
    const snap = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token });
    assert.equal(snap.status, 200);
    const childTicket = snap.json.changes.find((r) => r.id === flight.id);
    assert.ok(childTicket, "child still sees the ticket itself");
    assert.equal("confirmation" in childTicket.fields, false);
    assert.equal(childTicket.fields.seat, "12A", "non-sensitive fields are kept");

    // Delta pull as the child after a parent adds a passport.
    const passport = document();
    await push(origin, parent.token, [passport]);
    const delta = await apiFetch(origin, `/api/travel/sync/pull?cursor=${snap.json.cursor}`, { token: child.token });
    assert.equal(delta.status, 200);
    assert.equal(delta.json.snapshot, false);
    const childDoc = delta.json.changes.find((r) => r.id === passport.id);
    assert.ok(childDoc);
    assert.equal("number" in childDoc.fields, false);

    // Anonymous openRead view is redacted the same way.
    const anon = await fetch(origin + "/api/travel/sync/pull?cursor=0").then((r) => r.json());
    for (const record of anon.changes) {
      assert.equal("confirmation" in record.fields, false);
      assert.equal("number" in record.fields, false);
    }

    // Parent pulls still receive the values (offline wallet must work).
    const parentPull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    const byId = new Map(parentPull.json.changes.map((r) => [r.id, r]));
    assert.equal(byId.get(flight.id).fields.confirmation, "CONF-FLIGHT-7788");
    assert.equal(byId.get(passport.id).fields.number, "P12345678");

    // Redaction copies; the stored record is untouched.
    assert.equal(service.store.getRecord(flight.id).fields.confirmation, "CONF-FLIGHT-7788");

    // The child cannot push its redacted copy back over the parent's record.
    const seqBefore = service.store.currentSeq();
    const blanked = { ...childTicket, version: 2, updatedAt: 9_000 };
    const refused = await push(origin, child.token, [blanked]);
    assert.equal(refused.json.results[0].status, "rejected");
    assert.equal(refused.json.results[0].reason, "role_forbidden");
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.getRecord(flight.id).fields.confirmation, "CONF-FLIGHT-7788");
  } finally {
    await stopTravelServer(service);
  }
});

test("an invalid wallet record is rejected without burning a sequence", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const invalid = ticket({ kind: "spaceship" });
    const rejected = await push(origin, parent.token, [invalid]);
    assert.equal(rejected.json.results[0].status, "rejected");
    assert.equal(rejected.json.results[0].reason, "invalid_fields");
    assert.equal(service.store.currentSeq(), 0);
    assert.equal(service.store.getRecord(invalid.id), null);

    const valid = ticket();
    const applied = await push(origin, parent.token, [valid]);
    assert.equal(applied.json.results[0].status, "applied");
    assert.equal(service.store.currentSeq(), 1);
  } finally {
    await stopTravelServer(service);
  }
});

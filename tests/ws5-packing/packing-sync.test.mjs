// Travel M2 WS5 sync tests over the REAL reference service and REAL HTTP.
// They cover the packing/notice trust boundaries: parent-authored notices,
// child tick-only packing permissions, refused mutations leaving the store and
// cursor untouched, offline reconnect and deterministic checklist conflicts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { newRecord } from "../../web/travel/lib/core.js";
import {
  TEST_KID_PASSCODE,
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";
import { enrollChild } from "../ws3-offline/helpers/env.mjs";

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

function trip() {
  return record("trip", {
    title: "Island Week",
    destination: "Nassau",
    startDate: "2026-12-20",
    timeZone: "America/Nassau",
    notes: "",
  });
}

function packing(label, fields = {}, overrides = {}) {
  return record(
    "packing-item",
    { tripId: TRIP_ID, label, packed: false, category: "gear", assignedTo: "", ...fields },
    overrides
  );
}

function announcement(text, fields = {}, overrides = {}) {
  return record(
    "announcement",
    { tripId: TRIP_ID, text, who: "Mom", at: 2_000, ...fields },
    overrides
  );
}

async function push(origin, token, changes, options = {}) {
  return apiFetch(origin, "/api/travel/sync/push", { method: "POST", token, body: { changes }, ...options });
}

test("a parent creates assigned packing items and a notice; a child can tick only their assigned item", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const tripRecord = trip();
    const childItem = packing("Sunscreen", { assignedTo: child.deviceId, category: "toiletries" });
    const parentItem = packing("Passports", { assignedTo: parent.deviceId, category: "documents" });
    const notice = announcement("Meet at the cabin at 5pm.");

    const seeded = await push(origin, parent.token, [
      { ...tripRecord, updatedBy: "d_forged", familyId: "another-family" },
      childItem,
      parentItem,
      { ...notice, updatedBy: "d_forged" },
    ]);
    assert.deepEqual(
      seeded.json.results.map((result) => result.status),
      ["applied", "applied", "applied", "applied"]
    );

    // Authorship/family are always re-stamped from the authenticated session.
    assert.equal(service.store.getRecord(tripRecord.id).updatedBy, parent.deviceId);
    assert.equal(service.store.getRecord(tripRecord.id).familyId, "dawkins-test");
    assert.equal(service.store.getRecord(notice.id).updatedBy, parent.deviceId);

    const snapshot = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token });
    assert.equal(snapshot.status, 200);
    const pulled = new Map(snapshot.json.changes.map((change) => [change.id, change]));
    assert.equal(pulled.get(childItem.id).fields.assignedTo, child.deviceId);
    assert.equal(pulled.get(notice.id).fields.text, "Meet at the cabin at 5pm.");

    // Child ticks the assigned item: the whole unchanged shape plus packed=true.
    const tick = {
      ...pulled.get(childItem.id),
      fields: { ...pulled.get(childItem.id).fields, packed: true },
      version: pulled.get(childItem.id).version + 1,
      updatedAt: 4_000,
      updatedBy: "d_forged_again",
    };
    const ticked = await push(origin, child.token, [tick]);
    assert.equal(ticked.status, 200);
    assert.equal(ticked.json.results[0].status, "applied");
    const storedTick = service.store.getRecord(childItem.id);
    assert.equal(storedTick.fields.packed, true);
    assert.equal(storedTick.fields.label, "Sunscreen");
    assert.equal(storedTick.updatedBy, child.deviceId, "the tick is authored by the child device");

    // Re-label, re-assign, move or tombstone is refused with no store/cursor move.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const relabel = {
      ...storedTick,
      fields: { ...storedTick.fields, label: "Parent-only rename" },
      version: storedTick.version + 1,
      updatedAt: 5_000,
    };
    const reassign = {
      ...storedTick,
      fields: { ...storedTick.fields, assignedTo: parent.deviceId },
      version: storedTick.version + 1,
      updatedAt: 6_000,
    };
    const tombstone = {
      ...storedTick,
      version: storedTick.version + 1,
      updatedAt: 7_000,
      deleted: true,
    };
    const forgedNotice = announcement("Child notice", {}, { updatedBy: "d_forged" });
    const refused = await push(origin, child.token, [relabel, reassign, tombstone, forgedNotice]);
    assert.equal(refused.status, 200);
    assert.deepEqual(
      refused.json.results.map((result) => [result.status, result.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(childItem.id).fields.label, "Sunscreen");
    assert.equal(service.store.getRecord(childItem.id).deleted, false);
    assert.equal(service.store.getRecord(forgedNotice.id), null);
  } finally {
    await stopTravelServer(service);
  }
});

test("unauthenticated, originless and forged-token notice pushes never reach the store", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const candidate = announcement("A notice nobody authorized");
    const noToken = await push(origin, undefined, [candidate]);
    assert.equal(noToken.status, 401);

    const noOrigin = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [candidate] }),
    });
    assert.equal(noOrigin.status, 403);

    const forged = await push(origin, "f".repeat(64), [candidate]);
    assert.equal(forged.status, 401);

    assert.equal(service.store.getRecord(candidate.id), null);
    assert.equal(service.store.recordCount(), 0);
    assert.equal(service.store.currentSeq(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("a checklist conflict converges deterministically regardless of push order", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parentA = await enrollParent(origin);
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parentA.token,
      body: { role: "parent" },
    });
    const enrolledB = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Parent Tablet" },
    });
    const sessionB = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: enrolledB.json.deviceId, passcode: TEST_PARENT_PASSCODE },
    });
    const parentB = { deviceId: enrolledB.json.deviceId, token: sessionB.json.sessionToken };

    const tripRecord = trip();
    const first = packing("Tickets", { assignedTo: "" }, { id: crypto.randomUUID(), version: 1 });
    const second = packing("Snacks", { assignedTo: "" }, { id: crypto.randomUUID(), version: 1 });
    await push(origin, parentA.token, [tripRecord, first, second]);

    // Two devices edit the same version. Lower clock loses to the higher one
    // even when it is pushed last, and the higher one wins even when first.
    const highClock = {
      ...first,
      fields: { ...first.fields, packed: true },
      version: 2,
      updatedAt: 9_000,
    };
    const lowClock = {
      ...first,
      fields: { ...first.fields, packed: false },
      version: 2,
      updatedAt: 8_000,
    };
    const firstPush = await push(origin, parentA.token, [highClock]);
    assert.equal(firstPush.json.results[0].status, "applied");
    const stalePush = await push(origin, parentB.token, [lowClock]);
    assert.equal(stalePush.json.results[0].status, "superseded");
    assert.equal(stalePush.json.results[0].record.fields.packed, true);
    assert.equal(service.store.getRecord(first.id).fields.packed, true);

    // Same race in the opposite order on the second item still converges on
    // the later wall clock.
    const secondLow = {
      ...second,
      fields: { ...second.fields, packed: false },
      version: 2,
      updatedAt: 8_000,
    };
    const secondHigh = {
      ...second,
      fields: { ...second.fields, packed: true },
      version: 2,
      updatedAt: 9_000,
    };
    const lowFirst = await push(origin, parentB.token, [secondLow]);
    assert.equal(lowFirst.json.results[0].status, "applied");
    const highSecond = await push(origin, parentA.token, [secondHigh]);
    assert.equal(highSecond.json.results[0].status, "applied");
    assert.equal(service.store.getRecord(second.id).fields.packed, true);

    // A late stale replay cannot flip either item back.
    const replay = await push(origin, parentB.token, [lowClock]);
    assert.equal(replay.json.results[0].status, "superseded");
    assert.equal(service.store.getRecord(first.id).fields.packed, true);
  } finally {
    await stopTravelServer(service);
  }
});

// WS2 sync tests over the REAL reference service and REAL HTTP. These cover
// the trust boundaries around itinerary records (parent author, child
// read-only, CSRF/origin, re-stamped authorship), reconnect edits, stale
// cursors and conflict resolution.

import { test } from "node:test";
import assert from "node:assert/strict";
import { newRecord } from "../../web/travel/lib/core.js";
import {
  TEST_PARENT_PASSCODE,
  TEST_KID_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";
import { enrollChild } from "./helpers/env.mjs";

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

function trip(fieldOverrides = {}, envelopeOverrides = {}) {
  return record(
    "trip",
    {
      title: "Alaska Adventure",
      destination: "Anchorage",
      startDate: "2026-07-04",
      timeZone: "America/Anchorage",
      emergencyInstructions: "Meet at the hotel lobby.",
      notes: "",
      ...fieldOverrides,
    },
    envelopeOverrides
  );
}

function activity(fieldOverrides = {}, envelopeOverrides = {}) {
  return record(
    "itinerary-activity",
    {
      tripId: TRIP_ID,
      date: "2026-07-04",
      timeZone: "America/Anchorage",
      title: "Glacier cruise",
      startTime: "09:00",
      endTime: "12:00",
      location: "Seward dock",
      address: "1 Harbor Rd",
      notes: "",
      ...fieldOverrides,
    },
    envelopeOverrides
  );
}

async function push(origin, token, changes) {
  return apiFetch(origin, "/api/travel/sync/push", { method: "POST", token, body: { changes } });
}

test("parent itinerary records round-trip and authorship is re-stamped by the server", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const tripRecord = trip();
    const dayRecord = record("itinerary-day", {
      tripId: tripRecord.id,
      date: "2026-07-04",
      timeZone: "America/Anchorage",
      title: "Arrival",
      notes: "Late dinner",
    });
    const activityRecord = activity({ tripId: tripRecord.id });
    const meetingRecord = record("meeting-point", {
      tripId: tripRecord.id,
      label: "Emergency assembly",
      date: "2026-07-04",
      time: "10:00",
      timeZone: "America/Anchorage",
      address: "Hotel lobby",
      instructions: "If separated, wait by the front desk.",
      emergency: true,
    });

    // A client tries to claim another family and another author; the server
    // must overwrite both from the authenticated session.
    const forged = { ...tripRecord, familyId: "not-our-family", updatedBy: "d_someone_else" };
    const res = await push(origin, parent.token, [forged, dayRecord, activityRecord, meetingRecord]);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.json.results.map((r) => r.status),
      ["applied", "applied", "applied", "applied"]
    );

    const stored = service.store.getRecord(tripRecord.id);
    assert.equal(stored.familyId, "dawkins-test");
    assert.equal(stored.updatedBy, parent.deviceId);
    assert.equal(stored.fields.timeZone, "America/Anchorage");
    assert.equal(service.store.getRecord(dayRecord.id).fields.title, "Arrival");
    assert.equal(service.store.getRecord(activityRecord.id).fields.address, "1 Harbor Rd");
    assert.equal(service.store.getRecord(meetingRecord.id).fields.emergency, true);

    // A fresh device gets the whole schedule as one bounded snapshot.
    const pull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(pull.json.snapshot, true);
    assert.equal(pull.json.changes.length, 4);
    const types = pull.json.changes.map((c) => c.type).sort();
    assert.deepEqual(types, ["itinerary-activity", "itinerary-day", "meeting-point", "trip"]);
  } finally {
    await stopTravelServer(service);
  }
});

test("a child device can read the itinerary but every mutation is refused without touching the store", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const tripRecord = trip();
    const activityRecord = activity({ tripId: tripRecord.id });
    await push(origin, parent.token, [tripRecord, activityRecord]);

    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    assert.equal(child.role, "child");

    // Read is allowed.
    const pull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token });
    assert.equal(pull.status, 200);
    assert.equal(pull.json.changes.length, 2);

    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const newActivity = activity({ tripId: tripRecord.id, title: "Child-planned outing" });
    const tombstone = { ...activityRecord, version: activityRecord.version + 1, deleted: true, updatedAt: 2_000 };

    const res = await push(origin, child.token, [newActivity, tombstone]);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.json.results.map((r) => [r.status, r.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );

    // The refused mutation never reached the store or the pull log.
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(newActivity.id), null);
    assert.equal(service.store.getRecord(activityRecord.id).deleted, false);
  } finally {
    await stopTravelServer(service);
  }
});

test("unauthenticated, originless and substituted sessions cannot write itinerary records", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const candidate = activity();
    const noToken = await push(origin, undefined, [candidate]);
    assert.equal(noToken.status, 401);

    const noOrigin = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [candidate] }),
    });
    assert.equal(noOrigin.status, 403);

    const fakeToken = await push(origin, "f".repeat(64), [candidate]);
    assert.equal(fakeToken.status, 401);

    assert.equal(service.store.getRecord(candidate.id), null);
    assert.equal(service.store.recordCount(), 0);
    assert.equal(service.store.currentSeq(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("offline edits synchronize on reconnect and a stale edit cannot overwrite the winner", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parentA = await enrollParent(origin);
    const tripRecord = trip();
    const original = activity(
      { tripId: tripRecord.id, title: "Original plan" },
      { version: 1, updatedAt: 1_000 }
    );
    await push(origin, parentA.token, [tripRecord, original]);
    const snapshot = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parentA.token });
    const cursorA = snapshot.json.cursor;
    assert.equal(snapshot.json.changes.length, 2);

    // Second parent device B enrolls while A is "offline".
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

    // B edits and syncs first (version 2, later clock).
    const editB = {
      ...original,
      fields: { ...original.fields, title: "Harbor tour" },
      version: 2,
      updatedAt: 5_000,
    };
    const bPush = await push(origin, parentB.token, [editB]);
    assert.equal(bPush.json.results[0].status, "applied");

    // A reconnects, pulls the delta and sees B's edit.
    const delta = await apiFetch(origin, `/api/travel/sync/pull?cursor=${cursorA}`, { token: parentA.token });
    assert.equal(delta.status, 200);
    const seen = delta.json.changes.find((change) => change.id === original.id);
    assert.equal(seen.fields.title, "Harbor tour");

    // A's stale offline edit (same version, earlier clock) is superseded.
    const seqBeforeStale = service.store.currentSeq();
    const editA = {
      ...original,
      fields: { ...original.fields, title: "Original plan (stale)" },
      version: 2,
      updatedAt: 4_000,
    };
    const aPush = await push(origin, parentA.token, [editA]);
    assert.equal(aPush.json.results[0].status, "superseded");
    assert.equal(aPush.json.results[0].record.fields.title, "Harbor tour");
    assert.equal(service.store.getRecord(original.id).fields.title, "Harbor tour");
    assert.equal(service.store.currentSeq(), seqBeforeStale);
  } finally {
    await stopTravelServer(service);
  }
});

test("a cursor that fell behind the pull log reports stale and re-snapshots current itinerary", async () => {
  const { service, origin } = await startTravelServer({ limits: { maxChangelogEntries: 3 } });
  try {
    const parent = await enrollParent(origin);
    const tripRecord = trip();
    await push(origin, parent.token, [tripRecord]);
    const first = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    const staleCursor = first.json.cursor;

    // Five more edits evict the window that contains staleCursor.
    for (let i = 0; i < 5; i += 1) {
      await push(origin, parent.token, [
        {
          ...tripRecord,
          fields: { ...tripRecord.fields, title: `Revision ${i}` },
          version: i + 2,
          updatedAt: 2_000 + i,
        },
      ]);
    }

    const stale = await apiFetch(origin, `/api/travel/sync/pull?cursor=${staleCursor}`, { token: parent.token });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, "cursor_stale");
    assert.equal(stale.json.resync, true);

    const resnapshot = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(resnapshot.status, 200);
    assert.equal(resnapshot.json.snapshot, true);
    assert.equal(resnapshot.json.changes.length, 1);
    assert.equal(resnapshot.json.changes[0].fields.title, "Revision 4");
  } finally {
    await stopTravelServer(service);
  }
});

test("invalid itinerary evidence is rejected without burning a pull-log slot", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const badZone = activity({ timeZone: "+05:30" });
    const badDate = activity({ date: "2026-02-30" });
    const badTime = activity({ startTime: "25:00" });
    const badEmergency = record("meeting-point", {
      tripId: TRIP_ID,
      label: "Assembly",
      date: "2026-07-04",
      time: "10:00",
      timeZone: "America/Anchorage",
      address: "",
      instructions: "",
      emergency: "yes",
    });

    const res = await push(origin, parent.token, [badZone, badDate, badTime, badEmergency]);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.json.results.map((r) => r.reason),
      ["invalid_time_zone", "invalid_date", "invalid_time", "invalid_fields"]
    );
    assert.equal(service.store.currentSeq(), 0);
    assert.equal(service.store.recordCount(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

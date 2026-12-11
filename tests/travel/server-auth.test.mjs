// Trust-boundary tests for the travel service, over REAL HTTP on loopback.
// For every boundary we test an authenticated success AND representative
// refusals, and assert the protected mutation never happened (store state
// and pull-log cursor unchanged).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_KID_PASSCODE,
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "./helpers/server-util.mjs";

test("enrollment + session happy path via real HTTP", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    assert.match(parent.deviceId, /^d_[0-9a-f]{24}$/);
    assert.equal(parent.role, "parent");
    // A parent session can mint a child enrollment code...
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    assert.equal(minted.status, 200);
    assert.match(minted.json.code, /^TRV-/);
    assert.equal(minted.json.role, "child");
    // ...and a child device enrolls with it, then signs in with the kid passcode.
    const childEnroll = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Kid Tablet" },
    });
    assert.equal(childEnroll.status, 200);
    const childSession = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: childEnroll.json.deviceId, passcode: TEST_KID_PASSCODE },
    });
    assert.equal(childSession.status, 200);
    assert.equal(childSession.json.role, "child");
  } finally {
    await stopTravelServer(service);
  }
});

test("enrollment refusals: bad code, reused code, bad name — device count never grows", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const before = service.auth.deviceCount();

    const badCode = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: "TRV-NOPE-9999", deviceName: "Evil Phone" },
    });
    assert.equal(badCode.status, 403);
    assert.equal(badCode.json.error, "invalid_enroll_code");

    const noName = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: "TRV-TEST-CODE", deviceName: "  " },
    });
    assert.equal(noName.status, 403);

    const first = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: "TRV-TEST-CODE", deviceName: "Real Phone" },
    });
    assert.equal(first.status, 200);

    // Single-use evidence: replaying the same code must fail.
    const replay = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: "TRV-TEST-CODE", deviceName: "Second Phone" },
    });
    assert.equal(replay.status, 403);
    assert.equal(replay.json.error, "code_already_used");

    assert.equal(service.auth.deviceCount(), before + 1); // only ONE device created
  } finally {
    await stopTravelServer(service);
  }
});

test("session refusals: wrong passcode, unknown device, wrong-role passcode", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);

    const wrongPass = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: parent.deviceId, passcode: "wrong-passcode-999" },
    });
    assert.equal(wrongPass.status, 403);

    const unknownDevice = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: "d_doesnotexist", passcode: TEST_PARENT_PASSCODE },
    });
    assert.equal(unknownDevice.status, 403);
    // Generic refusal: unknown device and bad passcode are indistinguishable.
    assert.equal(unknownDevice.json.error, wrongPass.json.error);

    // Substituted evidence: the kid passcode on a parent device is refused.
    const kidPassOnParent = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: parent.deviceId, passcode: TEST_KID_PASSCODE },
    });
    assert.equal(kidPassOnParent.status, 403);
  } finally {
    await stopTravelServer(service);
  }
});

test("expired enrollment codes are refused (clock injection)", async () => {
  let now = Date.now();
  const { service, origin } = await startTravelServer({ now: () => now, enrollTtlMs: 60_000 });
  try {
    const parent = await enrollParent(origin);
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    now += 61_000; // code expires
    const stale = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Late Phone" },
    });
    assert.equal(stale.status, 403);
    assert.equal(stale.json.error, "expired_enroll_code");
    assert.equal(service.auth.deviceCount(), 1); // parent only — no device created
  } finally {
    await stopTravelServer(service);
  }
});

test("expired sessions stop authorizing sync (no push, no pull)", async () => {
  let now = Date.now();
  const { service, origin } = await startTravelServer({ now: () => now, sessionTtlMs: 60_000 });
  try {
    const parent = await enrollParent(origin);
    now += 61_000; // session expires
    const push = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [] } });
    assert.equal(push.status, 401);
    const pull = await apiFetch(origin, "/api/travel/sync/pull", { token: parent.token });
    assert.equal(pull.status, 401);
    assert.equal(service.store.currentSeq(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("child role refusals: cannot mint codes, cannot revoke, cannot mutate parent data", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);

    // Parent creates a trip so there is protected data to attempt against.
    const trip = {
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      familyId: "dawkins-test",
      fields: { title: "Family Trip", destination: "", startDate: "", notes: "" },
      version: 1,
      updatedAt: Date.now(),
      updatedBy: parent.deviceId,
      deleted: false,
    };
    const pushed = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip] },
    });
    assert.equal(pushed.json.results[0].status, "applied");

    // Enroll a child device.
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    const childEnroll = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Kid Phone" },
    });
    const childSession = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: childEnroll.json.deviceId, passcode: TEST_KID_PASSCODE },
    });
    const childToken = childSession.json.sessionToken;

    // Child cannot mint enrollment codes.
    assert.equal(
      (await apiFetch(origin, "/api/travel/devices/enroll-codes", { method: "POST", token: childToken, body: { role: "child" } })).status,
      403
    );
    // Child cannot revoke devices.
    assert.equal(
      (await apiFetch(origin, "/api/travel/devices/revoke", { method: "POST", token: childToken, body: { deviceId: parent.deviceId } })).status,
      403
    );
    // Child cannot tombstone the parent's trip.
    const tombstone = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: childToken,
      body: { changes: [{ ...trip, version: 9, deleted: true, updatedBy: childEnroll.json.deviceId }] },
    });
    assert.equal(tombstone.json.results[0].status, "rejected");
    assert.equal(tombstone.json.results[0].reason, "role_forbidden");
    // Child cannot edit the parent's journal entry (someone else's record).
    const entry = {
      schema: 1,
      type: "journal-entry",
      id: crypto.randomUUID(),
      fields: { tripId: trip.id, text: "parent note", at: Date.now() },
      version: 1,
      updatedAt: Date.now(),
      updatedBy: parent.deviceId,
      deleted: false,
    };
    await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [entry] } });
    // Seq now includes the parent's trip and parent's entry. Everything the
    // child attempts from here must leave this cursor untouched.
    const seqBefore = service.store.currentSeq();
    const childEdit = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: childToken,
      body: { changes: [{ ...entry, version: 2, fields: { ...entry.fields, text: "hacked" }, updatedBy: childEnroll.json.deviceId }] },
    });
    assert.equal(childEdit.json.results[0].reason, "role_forbidden");

    // Protected state is untouched: trip still alive, entry still says "parent note",
    // and only the parent's two pushes burned seq.
    assert.equal(service.store.getRecord(trip.id).deleted, false);
    assert.equal(service.store.getRecord(entry.id).fields.text, "parent note");
    assert.equal(service.store.currentSeq(), seqBefore);

    // But the child CAN append its own journal entry.
    const own = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: childToken,
      body: {
        changes: [
          {
            schema: 1,
            type: "journal-entry",
            id: crypto.randomUUID(),
            fields: { tripId: trip.id, text: "my own note", at: Date.now() },
            version: 1,
            updatedAt: Date.now(),
            updatedBy: childEnroll.json.deviceId,
            deleted: false,
          },
        ],
      },
    });
    assert.equal(own.json.results[0].status, "applied");
    assert.equal(service.store.currentSeq(), seqBefore + 1);
  } finally {
    await stopTravelServer(service);
  }
});

test("forged authorship is re-stamped from the session (substituted evidence)", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const forged = {
      schema: 1,
      type: "journal-entry",
      id: crypto.randomUUID(),
      fields: { tripId: crypto.randomUUID(), text: "pretending to be dad", at: Date.now() },
      version: 1,
      updatedAt: Date.now(),
      updatedBy: "d_someone_else",
      deleted: false,
    };
    const res = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [forged] },
    });
    assert.equal(res.json.results[0].status, "applied");
    const stored = service.store.getRecord(forged.id);
    assert.equal(stored.updatedBy, parent.deviceId); // claim replaced by session truth
    assert.equal(stored.familyId, "dawkins-test"); // family re-stamped server-side
  } finally {
    await stopTravelServer(service);
  }
});

test("CSRF/origin barrier: cross-origin or originless POSTs are refused before any mutation", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const seqBefore = service.store.currentSeq();
    const devicesBefore = service.auth.deviceCount();

    const record = {
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: "Should never exist" },
      version: 1,
      updatedAt: Date.now(),
      updatedBy: parent.deviceId,
      deleted: false,
    };

    // Cross-site page with a stolen token still cannot push: Origin mismatch.
    const crossOrigin = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      originHeader: "https://evil.example",
      body: { changes: [record] },
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.json.error, "origin_forbidden");

    // Originless (non-browser) POST is refused too.
    const noOrigin = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${parent.token}` },
      body: JSON.stringify({ changes: [record] }),
    });
    assert.equal(noOrigin.status, 403);

    // The protected mutation callback never ran: no record, no seq burn,
    // and enrollment is equally blocked cross-origin.
    assert.equal(service.store.getRecord(record.id), null);
    assert.equal(service.store.currentSeq(), seqBefore);
    const evilEnroll = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      originHeader: "https://evil.example",
      body: { code: "TRV-TEST-CODE", deviceName: "Evil" },
    });
    assert.equal(evilEnroll.status, 403);
    assert.equal(service.auth.deviceCount(), devicesBefore);
  } finally {
    await stopTravelServer(service);
  }
});

test("revoked devices lose their sessions immediately (push refused, state unchanged)", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    const childEnroll = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Lost Kid Phone" },
    });
    const childSession = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: childEnroll.json.deviceId, passcode: TEST_KID_PASSCODE },
    });
    const childToken = childSession.json.sessionToken;

    const revoke = await apiFetch(origin, "/api/travel/devices/revoke", {
      method: "POST",
      token: parent.token,
      body: { deviceId: childEnroll.json.deviceId },
    });
    assert.equal(revoke.status, 200);

    const seqBefore = service.store.currentSeq();
    const push = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: childToken,
      body: {
        changes: [
          {
            schema: 1,
            type: "journal-entry",
            id: crypto.randomUUID(),
            fields: { tripId: crypto.randomUUID(), text: "from stolen phone", at: Date.now() },
            version: 1,
            updatedAt: Date.now(),
            updatedBy: childEnroll.json.deviceId,
            deleted: false,
          },
        ],
      },
    });
    assert.equal(push.status, 401); // dead session
    assert.equal(service.store.currentSeq(), seqBefore);
  } finally {
    await stopTravelServer(service);
  }
});

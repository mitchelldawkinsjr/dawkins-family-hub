// Regressions for the PR #70 review findings, each through its public entry
// point (real HTTP service, real sync client/store, real browser app).
//   F-001: a child cannot replace an assigned packing item with another type.
//   F-002: a refused push leaves the device holding the hub's copy, not its own.
//   F-003: a parent can assign to a freshly joined child that wrote nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeMutation, newRecord } from "../../web/travel/lib/core.js";
import { createLocalStore } from "../../web/travel/lib/store.js";
import { createSyncClient } from "../../web/travel/lib/sync-client.js";
import {
  TEST_BOOTSTRAP_CODE,
  TEST_KID_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";
import { enrollChild } from "../ws3-offline/helpers/env.mjs";
import { createPackingEnv, setValue } from "./helpers/env.mjs";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const push = (origin, token, changes) =>
  apiFetch(origin, "/api/travel/sync/push", { method: "POST", token, body: { changes } });

function tripRecord(by) {
  return newRecord({
    type: "trip",
    id: TRIP_ID,
    fields: { title: "Island Week", destination: "Nassau", startDate: "2026-12-20", timeZone: "America/Nassau" },
    version: 1,
    updatedAt: 1_000,
    updatedBy: by,
  });
}

function assignedItem(parentId, childId) {
  return newRecord({
    type: "packing-item",
    id: crypto.randomUUID(),
    fields: { tripId: TRIP_ID, label: "Sunscreen", packed: false, category: "toiletries", assignedTo: childId },
    version: 1,
    updatedAt: 1_000,
    updatedBy: parentId,
  });
}

test("F-001 authorizeMutation refuses any child write whose type differs from the stored record", () => {
  const existing = { ...assignedItem("d_parent", "d_child"), updatedBy: "d_child" }; // after the child's tick
  const swaps = {
    "journal-entry": { tripId: TRIP_ID, text: "mine now", at: 2_000 },
    "check-in": { tripId: TRIP_ID, place: "Pool", at: 2_000 },
  };
  for (const [type, fields] of Object.entries(swaps)) {
    const record = { ...existing, type, fields, version: 3, updatedBy: "d_child" };
    assert.deepEqual(authorizeMutation(record, "child", existing), { ok: false, reason: "role_forbidden" }, type);
  }
  const journal = { ...existing, type: "journal-entry", fields: swaps["journal-entry"], updatedBy: "d_child" };
  const asPacking = { ...existing, version: 3, updatedBy: "d_child" };
  assert.equal(authorizeMutation(asPacking, "child", journal).ok, false, "packing over a child's own journal");
});

test("F-001 a child who ticked an assigned item cannot replace it with a journal entry or check-in", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const item = assignedItem(parent.deviceId, child.deviceId);
    assert.equal((await push(origin, parent.token, [tripRecord(parent.deviceId), item])).status, 200);

    const tick = { ...item, fields: { ...item.fields, packed: true }, version: 2, updatedAt: 2_000 };
    const ticked = await push(origin, child.token, [tick]);
    assert.equal(ticked.json.results[0].status, "applied");
    const stored = structuredClone(service.store.getRecord(item.id));
    const seqBefore = service.store.currentSeq();

    const swap = await push(origin, child.token, [
      { ...item, type: "journal-entry", fields: { tripId: TRIP_ID, text: "mine now", at: 3_000 }, version: 3, updatedAt: 3_000 },
      { ...item, type: "check-in", fields: { tripId: TRIP_ID, place: "Pool", at: 3_000 }, version: 3, updatedAt: 3_000 },
    ]);
    assert.deepEqual(
      swap.json.results.map((r) => [r.status, r.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );
    assert.deepEqual(service.store.getRecord(item.id), stored, "the packing item is unchanged");
    assert.equal(service.store.currentSeq(), seqBefore, "nothing reached the pull log");
  } finally {
    await stopTravelServer(service);
  }
});

test("F-002 a child's refused offline tick is replaced by the hub's record on sync", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    const store = createLocalStore({ storage: memoryStorage() });
    const fetchImpl = (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
    const sync = createSyncClient({ store, fetchImpl, baseUrl: origin });
    const joined = await sync.enrollDevice({ code: minted.json.code, deviceName: "Kid Tablet" });
    assert.equal(joined.ok, true);
    assert.equal((await sync.authenticate({ passcode: TEST_KID_PASSCODE })).ok, true);

    const item = assignedItem(parent.deviceId, joined.deviceId);
    await push(origin, parent.token, [tripRecord(parent.deviceId), item]);
    assert.equal((await sync.syncOnce()).ok, true);

    // Child ticks offline (later clock) while the parent re-assigns the item.
    const tick = { ...item, fields: { ...item.fields, packed: true }, version: 2, updatedAt: 9_000, updatedBy: joined.deviceId };
    store.upsert(tick);
    store.enqueue(tick);
    const reassign = { ...item, fields: { ...item.fields, assignedTo: parent.deviceId }, version: 2, updatedAt: 5_000 };
    assert.equal((await push(origin, parent.token, [reassign])).json.results[0].status, "applied");

    const result = await sync.syncOnce();
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.rejected.map((r) => r.reason),
      ["role_forbidden"]
    );
    const hub = service.store.getRecord(item.id);
    assert.equal(hub.fields.packed, false);
    assert.deepEqual(store.getRecord(item.id), hub, "the device converged on the hub's record");
    assert.equal(store.outbox().length, 0);

    // A refused brand-new record the hub never stored is dropped locally.
    const forged = { ...assignedItem(joined.deviceId, parent.deviceId), id: crypto.randomUUID(), updatedBy: joined.deviceId };
    store.upsert(forged);
    store.enqueue(forged);
    const second = await sync.syncOnce();
    assert.equal(second.rejected.length, 1);
    assert.equal(store.getRecord(forged.id), null);
    assert.equal(service.store.getRecord(forged.id), null);
  } finally {
    await stopTravelServer(service);
  }
});

test("F-002 a rejected result carries the hub's copy redacted for the pushing role", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const doc = newRecord({
      type: "travel-document",
      id: crypto.randomUUID(),
      fields: { kind: "passport", title: "Maya passport", holder: "Maya Dawkins", number: "P12345678" },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    await push(origin, parent.token, [doc]);
    const refused = await push(origin, child.token, [{ ...doc, version: 2, updatedAt: 2_000 }]);
    const [result] = refused.json.results;
    assert.equal(result.status, "rejected");
    assert.equal(result.record.id, doc.id);
    assert.equal("number" in result.record.fields, false, "a child never receives the document number");
  } finally {
    await stopTravelServer(service);
  }
});

test("F-003 a freshly joined child that wrote nothing is an assignee option for the parent", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createPackingEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });
  try {
    env.install();
    env.window.__dfhTravelBooted = true;
    const app = await import("../../web/travel/app.js");
    await app.boot();
    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");

    // Child joins over the API and writes nothing.
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: (await apiFetch(origin, "/api/travel/session", {
        method: "POST",
        body: { deviceId: JSON.parse(env.storageMap.get("dfh.travel.device.v1")), passcode: "test-parent-pass-1234" },
      })).json.sessionToken,
      body: { role: "child" },
    });
    const kid = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Maya Tablet" },
    });
    assert.equal(kid.ok, true);

    setValue(env, "passcode-input", "test-parent-pass-1234");
    await env.dispatch("passcode-form", "submit");
    setValue(env, "trip-title", "Island Week");
    setValue(env, "trip-destination", "Nassau");
    setValue(env, "trip-start", "2026-12-20");
    setValue(env, "trip-timezone", "America/Nassau");
    await env.dispatch("trip-form", "submit");

    const select = env.elementRegistry.get("packing-assignee");
    const options = (select.children || []).map((o) => [o.getAttribute("value"), o.textContent]);
    assert.ok(
      options.some(([value, text]) => value === kid.json.deviceId && text === "Maya Tablet"),
      `child must be an assignee option: ${JSON.stringify(options)}`
    );

    // And the parent can actually assign to them from the UI.
    setValue(env, "packing-label", "Goggles");
    setValue(env, "packing-category", "gear");
    setValue(env, "packing-assignee", kid.json.deviceId);
    await env.dispatch("packing-form", "submit");
    const stored = [...Object.values(JSON.parse(env.storageMap.get("dfh.travel.records.v1")))].find(
      (r) => r.type === "packing-item" && r.fields.label === "Goggles"
    );
    assert.equal(service.store.getRecord(stored.id).fields.assignedTo, kid.json.deviceId);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("F-003 the device list is parent-only and never lists revoked phones", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const unauth = await apiFetch(origin, "/api/travel/devices");
    assert.equal(unauth.status, 401);
    const asChild = await apiFetch(origin, "/api/travel/devices", { token: child.token });
    assert.equal(asChild.status, 403);
    const listed = await apiFetch(origin, "/api/travel/devices", { token: parent.token });
    assert.equal(listed.status, 200);
    assert.deepEqual(
      listed.json.devices.find((d) => d.deviceId === child.deviceId),
      { deviceId: child.deviceId, name: "Kid Tablet", role: "child" }
    );
    for (const device of listed.json.devices) assert.deepEqual(Object.keys(device).sort(), ["deviceId", "name", "role"]);
    await apiFetch(origin, "/api/travel/devices/revoke", { method: "POST", token: parent.token, body: { deviceId: child.deviceId } });
    const after = await apiFetch(origin, "/api/travel/devices", { token: parent.token });
    assert.equal(after.json.devices.some((d) => d.deviceId === child.deviceId), false);
  } finally {
    await stopTravelServer(service);
  }
});

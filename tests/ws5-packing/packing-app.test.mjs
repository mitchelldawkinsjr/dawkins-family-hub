// Travel M2 WS5 end-to-end tests through the REAL browser entry point
// (web/travel/app.js), the REAL service worker and the REAL reference service
// over loopback HTTP.
//
// They prove: a parent can build a categorised/assigned packing list and post
// a one-way notice; both survive an offline cold start; a child can tick only
// their assigned item; and substituted local evidence never becomes a server
// mutation or rendered markup.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allTexts,
  createPackingEnv,
  elementText,
  findNodes,
  noticeArticles,
  packingAssign,
  packingCheckbox,
  renderedIncludes,
  setValue,
} from "./helpers/env.mjs";
import {
  TEST_BOOTSTRAP_CODE,
  TEST_KID_PASSCODE,
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";
import { enrollChild } from "../ws3-offline/helpers/env.mjs";
import { newRecord } from "../../web/travel/lib/core.js";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

const deadFetch = async () => {
  throw new TypeError("Failed to fetch"); // exactly what a browser gets offline
};

async function bootApp(env) {
  env.window.__dfhTravelBooted = true;
  const app = await import("../../web/travel/app.js");
  await app.boot();
  return app;
}

async function signIn(env, passcode) {
  setValue(env, "passcode-input", passcode);
  await env.dispatch("passcode-form", "submit");
}

function cachedRecords(env) {
  const raw = env.storageMap.get("dfh.travel.records.v1");
  return raw ? Object.values(JSON.parse(raw)) : [];
}

function cachedRecord(env, type, predicate = () => true) {
  const found = cachedRecords(env).find((record) => record.type === type && !record.deleted && predicate(record));
  assert.ok(found, `expected a cached ${type}`);
  return found;
}

async function createTrip(env, title = "Island Week") {
  setValue(env, "trip-title", title);
  setValue(env, "trip-destination", "Nassau");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "America/Nassau");
  setValue(env, "trip-emergency", "Meet at the pier clock.");
  await env.dispatch("trip-form", "submit");
  assert.match(elementText(env, "trip-note"), /Trip (created|updated)/);
  return cachedRecord(env, "trip", (record) => record.fields.title === title);
}

async function addPacking(env, { label, category, assignedTo = "" }) {
  setValue(env, "packing-label", label);
  setValue(env, "packing-category", category);
  setValue(env, "packing-assignee", assignedTo);
  await env.dispatch("packing-form", "submit");
  assert.match(elementText(env, "packing-note"), /Item added/);
  return cachedRecord(env, "packing-item", (record) => record.fields.label === label);
}

async function postNotice(env, text) {
  setValue(env, "announcement-text", text);
  await env.dispatch("announcement-form", "submit");
  assert.match(elementText(env, "announcement-note"), /Notice saved/);
  return cachedRecord(env, "announcement", (record) => record.fields.text === text);
}

function packedCheckbox(env, recordId) {
  const box = packingCheckbox(env, recordId);
  assert.ok(box, `expected a checkbox for ${recordId}`);
  return box;
}

test("parent packing list and notice survive an offline cold start with no delivery claim", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createPackingEnv({
    fetchImpl: (input, init) => realFetch(input, init),
    baseUrl: origin,
    online: true,
  });

  try {
    env.install();
    const app = await bootApp(env);
    const sw = await import("../../web/travel/sw.js");
    await sw.onInstall();

    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    assert.equal(elementText(env, "enroll-error"), "");
    await signIn(env, TEST_PARENT_PASSCODE);
    assert.match(elementText(env, "session-status"), /Signed in as parent/);

    const trip = await createTrip(env);
    const deviceId = JSON.parse(env.storageMap.get("dfh.travel.device.v1"));
    const passports = await addPacking(env, {
      label: "Passports",
      category: "documents",
      assignedTo: deviceId,
    });
    const sunscreen = await addPacking(env, {
      label: "Sunscreen",
      category: "toiletries",
    });
    assert.equal(passports.fields.assignedTo, deviceId);
    assert.equal(passports.fields.category, "documents");
    assert.equal(sunscreen.fields.assignedTo, "");

    const noticeText = "Meet at the cabin at 5pm — dinner is at 6:30.";
    const notice = await postNotice(env, noticeText);

    // Real server state, with authorship re-stamped from the session.
    assert.equal(service.store.recordCount(), 4, "trip + 2 packing items + notice");
    assert.equal(service.store.getRecord(passports.id).fields.assignedTo, deviceId);
    assert.equal(service.store.getRecord(sunscreen.id).fields.category, "toiletries");
    assert.equal(service.store.getRecord(notice.id).fields.text, noticeText);
    assert.equal(service.store.getRecord(notice.id).updatedBy, deviceId);

    // The checklist is deterministic and shows category/assignment. The
    // parent can re-assign an existing item from the row control.
    const packingTexts = allTexts(env.elementRegistry.get("packing-list"));
    for (const expected of ["Passports", "Documents & papers", "For Parent Phone (you)", "Sunscreen", "Toiletries"]) {
      assert.ok(renderedIncludes(packingTexts, expected), `packing list must render: ${expected}`);
    }
    assert.match(elementText(env, "packing-hint"), /0 of 2 packed/);
    assert.ok(packingAssign(env, sunscreen.id), "a parent gets an assignment control");
    assert.equal(packedCheckbox(env, passports.id).disabled, false);

    // The notice renders with an explicit no-delivery statement.
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), noticeText));
    assert.equal(noticeArticles(env).length, 1);
    const mode = elementText(env, "announcements-mode");
    assert.match(mode, /One-way notices/);
    assert.match(mode, /cannot confirm delivery/);
    assert.doesNotMatch(mode, /delivered|sent to everyone|seen by/i);
    assert.equal(env.elementRegistry.get("announcement-form").hidden, false);

    // No credentials or tokens in local storage; only the allowlisted keys.
    const dump = JSON.stringify([...env.storageMap.entries()]);
    for (const secret of [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]) {
      assert.ok(!dump.includes(secret), `storage must never contain ${secret}`);
    }
    assert.equal(dump.match(/"[0-9a-f]{64}"/g), null, "no session token material in local storage");

    // --- airplane mode + app restart: notices and checklist still render ---
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    await app.boot();
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("announcement-form").hidden, true);
    assert.equal(env.elementRegistry.get("packing-assignee").hidden, true);

    const offlinePacking = allTexts(env.elementRegistry.get("packing-list"));
    for (const expected of ["Passports", "Documents & papers", "Sunscreen", "Toiletries"]) {
      assert.ok(renderedIncludes(offlinePacking, expected), `offline checklist must still show: ${expected}`);
    }
    const offlineNotices = allTexts(env.elementRegistry.get("announcements-list"));
    assert.ok(renderedIncludes(offlineNotices, noticeText), "the last synced notice is readable offline");
    const offlineMode = elementText(env, "announcements-mode");
    assert.match(offlineMode, /Offline — showing the last saved notices/);
    assert.match(offlineMode, /cannot confirm delivery/);
    assert.doesNotMatch(offlineMode, /delivered|sent to everyone|seen by/i);
    assert.equal(noticeArticles(env).length, 1);

    // The checkbox for an item assigned to this device still works offline
    // and queues in the outbox instead of pretending it reached the hub.
    const offlineBox = packedCheckbox(env, passports.id);
    assert.equal(offlineBox.disabled, false);
    await offlineBox.dispatch("change");
    const queued = JSON.parse(env.storageMap.get("dfh.travel.outbox.v1") || "[]");
    assert.ok(queued.length >= 1, "the offline tick queues for the next sync");
    assert.equal(cachedRecord(env, "packing-item", (record) => record.id === passports.id).fields.packed, true);

    // The service worker still serves the shell and the new controls offline.
    let offlineShell = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        offlineShell = promise;
      },
    });
    const shell = await offlineShell;
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /Family notices/);
    const cachedStyles = await env.caches.match(origin + "/styles.css");
    assert.match(await cachedStyles.text(), /\.notice-body/);

    // --- back online: the queued tick converges ---------------------------
    env.setFetch((input, init) => realFetch(input, init));
    env.window.navigator.onLine = true;
    await signIn(env, TEST_PARENT_PASSCODE);
    assert.equal(service.store.getRecord(passports.id).fields.packed, true);
    assert.equal(service.store.getRecord(notice.id).fields.text, noticeText);
    assert.equal(service.store.getRecord(trip.id).fields.title, "Island Week");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a child reads notices and both lists but can tick only their assigned item", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createPackingEnv({
    fetchImpl: (input, init) => realFetch(input, init),
    baseUrl: origin,
    online: true,
  });

  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const trip = newRecord({
      type: "trip",
      id: TRIP_ID,
      fields: { title: "Island Week", destination: "Nassau", startDate: "2026-12-20", timeZone: "America/Nassau" },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const childItem = newRecord({
      type: "packing-item",
      id: crypto.randomUUID(),
      fields: {
        tripId: TRIP_ID,
        label: "Sunscreen",
        packed: false,
        category: "toiletries",
        assignedTo: child.deviceId,
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const parentItem = newRecord({
      type: "packing-item",
      id: crypto.randomUUID(),
      fields: {
        tripId: TRIP_ID,
        label: "Passports",
        packed: false,
        category: "documents",
        assignedTo: parent.deviceId,
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const notice = newRecord({
      type: "announcement",
      id: crypto.randomUUID(),
      fields: { tripId: TRIP_ID, text: "Tender boats start at 9am.", who: "Mom", at: 2_000 },
      version: 1,
      updatedAt: 2_000,
      updatedBy: parent.deviceId,
    });
    const seeded = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip, childItem, parentItem, notice] },
    });
    assert.deepEqual(
      seeded.json.results.map((result) => result.status),
      ["applied", "applied", "applied", "applied"]
    );

    env.install();
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(child.deviceId));
    env.storageMap.set("dfh.travel.device-name.v1", JSON.stringify("Kid Tablet"));
    const app = await bootApp(env);
    await signIn(env, TEST_KID_PASSCODE);
    assert.match(elementText(env, "session-status"), /Signed in as child/);

    const texts = allTexts(env.elementRegistry.get("packing-list"));
    for (const expected of ["Sunscreen", "Passports", "For Kid Tablet (you)", "For Family phone"]) {
      assert.ok(renderedIncludes(texts, expected), `child packing list must show: ${expected}`);
    }
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), "Tender boats start at 9am."));

    // No assignment control and no post form for a child.
    assert.equal(env.elementRegistry.get("announcement-form").hidden, true);
    assert.equal(env.elementRegistry.get("packing-assignee").hidden, true);
    assert.equal(packingAssign(env, childItem.id), null);

    // Only the assigned item is tickable in the UI...
    const childBox = packedCheckbox(env, childItem.id);
    const parentBox = packedCheckbox(env, parentItem.id);
    assert.equal(childBox.disabled, false);
    assert.equal(parentBox.disabled, true);

    // ...and the real hub accepts the tick.
    await childBox.dispatch("change");
    assert.equal(service.store.getRecord(childItem.id).fields.packed, true);
    assert.equal(service.store.getRecord(childItem.id).fields.label, "Sunscreen");
    assert.equal(service.store.getRecord(childItem.id).updatedBy, child.deviceId);
    assert.equal(service.store.getRecord(parentItem.id).fields.packed, false);

    // The parent item cannot be changed through a direct API push either.
    const seqBefore = service.store.currentSeq();
    const refused = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: child.token,
      body: {
        changes: [
          {
            ...service.store.getRecord(parentItem.id),
            fields: { ...service.store.getRecord(parentItem.id).fields, packed: true },
            version: 2,
            updatedAt: 5_000,
          },
          {
            ...service.store.getRecord(childItem.id),
            fields: { ...service.store.getRecord(childItem.id).fields, label: "Renamed" },
            version: 3,
            updatedAt: 6_000,
          },
        ],
      },
    });
    assert.deepEqual(
      refused.json.results.map((result) => [result.status, result.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.getRecord(parentItem.id).fields.packed, false);
    assert.equal(service.store.getRecord(childItem.id).fields.label, "Sunscreen");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("substituted local packing evidence never becomes a server mutation or markup", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createPackingEnv({
    fetchImpl: (input, init) => realFetch(input, init),
    baseUrl: origin,
    online: true,
  });

  try {
    env.install();
    const parent = await enrollParent(origin);
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(parent.deviceId));
    const app = await bootApp(env);
    await signIn(env, TEST_PARENT_PASSCODE);
    await createTrip(env);
    const item = await addPacking(env, {
      label: "Passports",
      category: "documents",
      assignedTo: parent.deviceId,
    });
    const serverBefore = service.store.getRecord(item.id);

    // Corrupt the local cache the way an older or tampered build could.
    const records = JSON.parse(env.storageMap.get("dfh.travel.records.v1"));
    records[item.id].fields.assignedTo = "<img src=x onerror=alert(1)>";
    records[item.id].fields.category = "souvenirs";
    env.storageMap.set("dfh.travel.records.v1", JSON.stringify(records));
    await app.boot();

    const packingList = env.elementRegistry.get("packing-list");
    assert.equal(
      findNodes(packingList, (node) => ["IMG", "SCRIPT"].includes(node.tagName)).length,
      0,
      "no substituted value is parsed as markup"
    );
    const hostileTexts = allTexts(packingList);
    assert.ok(!renderedIncludes(hostileTexts, "<img src=x"), "the hostile assignment is not rendered");
    assert.ok(renderedIncludes(hostileTexts, "For Family phone"), "an unknown assignee fails closed");
    assert.ok(renderedIncludes(hostileTexts, "Other"), "an unknown category falls back safely");

    // Ticking the substituted item is refused by envelope validation before
    // the write reaches the hub. The protected server record is untouched.
    const seqBefore = service.store.currentSeq();
    await packedCheckbox(env, item.id).dispatch("change");
    assert.match(elementText(env, "packing-note"), /Rejected: invalid_fields|invalid_fields/);
    assert.deepEqual(service.store.getRecord(item.id), serverBefore);
    assert.equal(service.store.currentSeq(), seqBefore);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

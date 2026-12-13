// F-002 regressions: a phone that viewed the family anonymously (openRead,
// redacted pulls) and then joins as a parent must end up holding every
// sensitive value the server holds, and an edit made from a redacted copy
// must never erase the server's value. Real service + real client modules.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SENSITIVE_FIELDS, newRecord, omitUnknownSensitive } from "../../web/travel/lib/core.js";
import { createLocalStore } from "../../web/travel/lib/store.js";
import { createSyncClient } from "../../web/travel/lib/sync-client.js";
import {
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function passport(fields = {}, envelope = {}) {
  return newRecord({
    type: "travel-document",
    id: crypto.randomUUID(),
    fields: { kind: "passport", title: "Maya passport", holder: "Maya Dawkins", number: "P12345678", ...fields },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...envelope,
  });
}

function flight() {
  return newRecord({
    type: "ticket",
    id: crypto.randomUUID(),
    fields: {
      tripId: TRIP_ID,
      kind: "flight",
      title: "AF 1234 to Rome",
      confirmation: "CONF-FLIGHT-7788",
      date: "2026-12-20",
      timeZone: "Europe/Paris",
    },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
  });
}

const push = (origin, token, changes) =>
  apiFetch(origin, "/api/travel/sync/push", { method: "POST", token, body: { changes } });

test("anonymous view then parent enroll and sync yields every sensitive value the server holds", async () => {
  const { service, origin } = await startTravelServer({ openRead: true });
  try {
    const parent = await enrollParent(origin);
    const doc = passport();
    const ticket = flight();
    assert.equal((await push(origin, parent.token, [doc, ticket])).status, 200);

    const store = createLocalStore({ storage: memoryStorage() });
    const fetchImpl = (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
    const sync = createSyncClient({ store, fetchImpl, baseUrl: origin });

    const viewed = await sync.viewOnce();
    assert.equal(viewed.ok, true);
    assert.equal("number" in store.getRecord(doc.id).fields, false, "anonymous view is redacted");
    assert.ok(store.getCursor() > 0, "the view advanced the cursor");

    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "parent" },
    });
    assert.equal((await sync.enrollDevice({ code: minted.json.code, deviceName: "Joined Phone" })).ok, true);
    assert.equal((await sync.authenticate({ passcode: TEST_PARENT_PASSCODE })).role, "parent");
    assert.equal((await sync.syncOnce()).ok, true);

    for (const [id, server] of [[doc.id, service.store.getRecord(doc.id)], [ticket.id, service.store.getRecord(ticket.id)]]) {
      const local = store.getRecord(id);
      for (const key of SENSITIVE_FIELDS[server.type]) {
        assert.equal(local.fields[key], server.fields[key], `${server.type}.${key} restored on the parent device`);
      }
    }
  } finally {
    await stopTravelServer(service);
  }
});

test("a parent edit pushed from a redacted copy keeps the server's value; an explicit blank still clears", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const doc = passport();
    await push(origin, parent.token, [doc]);

    // Edit of a redacted copy: the form leaves a blank input absent.
    const redacted = { ...doc, fields: { kind: "passport", title: "Maya passport" } };
    const formFields = { kind: "passport", title: "Maya passport (renewed)", holder: "", number: "" };
    const fields = omitUnknownSensitive("travel-document", formFields, redacted);
    assert.equal("number" in fields, false);
    const edit = { ...doc, fields, version: 2, updatedAt: 2_000 };
    const res = await push(origin, parent.token, [edit]);
    assert.equal(res.json.results[0].status, "applied");
    const stored = service.store.getRecord(doc.id);
    assert.equal(stored.version, 2);
    assert.equal(stored.fields.title, "Maya passport (renewed)");
    assert.equal(stored.fields.number, "P12345678", "redacted edit never erases the server value");

    // A full copy edited to "" is a deliberate clear and still works.
    const cleared = omitUnknownSensitive("travel-document", { ...stored.fields, number: "" }, stored);
    assert.equal(cleared.number, "");
    await push(origin, parent.token, [{ ...stored, fields: cleared, version: 3, updatedAt: 3_000 }]);
    assert.equal(service.store.getRecord(doc.id).fields.number, "");
  } finally {
    await stopTravelServer(service);
  }
});

test("local store: a same-writer fuller copy replaces a redacted one, never the reverse", () => {
  const store = createLocalStore({ storage: memoryStorage() });
  const full = passport();
  const redacted = { ...full, fields: { kind: "passport", title: "Maya passport", holder: "Maya Dawkins" } };
  store.upsert(redacted);
  assert.equal(store.upsert(full).applied, true);
  assert.equal(store.getRecord(full.id).fields.number, "P12345678");
  assert.equal(store.upsert(redacted).applied, false, "a redacted copy never strips a cached value");
  assert.equal(store.getRecord(full.id).fields.number, "P12345678");
});

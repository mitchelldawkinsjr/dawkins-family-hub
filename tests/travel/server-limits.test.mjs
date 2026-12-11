// Storage limits: family record cap, per-record bytes, push batch cap, body
// cap, and the client-side outbox/quota behavior. Oversized or
// over-quota input is refused loudly — never silently dropped.

import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS, RecordError, SCHEMA_VERSION } from "../../web/travel/lib/core.js";
import { createLocalStore, OutboxFullError, StorageFullError } from "../../web/travel/lib/store.js";
import { apiFetch, enrollParent, startTravelServer, stopTravelServer } from "./helpers/server-util.mjs";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    _map: map,
  };
}

test("server refuses records beyond the family record cap", async () => {
  const cap = 5;
  const { service, origin } = await startTravelServer({ limits: { maxRecordsPerFamily: cap } });
  try {
    const parent = await enrollParent(origin);
    const mk = (i) => ({
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: `Trip ${i}` },
      version: 1,
      updatedAt: 1_000 + i,
      updatedBy: parent.deviceId,
      deleted: false,
    });
    const created = [];
    for (let batch = 0; batch < cap; batch += 1) {
      const record = mk(batch);
      created.push(record);
      const res = await apiFetch(origin, "/api/travel/sync/push", {
        method: "POST",
        token: parent.token,
        body: { changes: [record] },
      });
      assert.equal(res.json.results[0].status, "applied");
    }
    assert.equal(service.store.usage().records, cap);
    const overflow = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [mk(999)] },
    });
    assert.equal(overflow.json.results[0].status, "rejected");
    assert.equal(overflow.json.results[0].reason, "family_record_cap");
    assert.equal(service.store.recordCount(), cap); // refused record never landed

    // Deleting one record frees a slot — the cap counts live records.
    const doomed = service.store.getRecord(created[0].id);
    const remove = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [{ ...doomed, version: doomed.version + 1, deleted: true, updatedAt: 9_000 }] },
    });
    assert.equal(remove.json.results[0].status, "applied");
    const refill = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [mk(1000)] },
    });
    assert.equal(refill.json.results[0].status, "applied");
  } finally {
    await stopTravelServer(service);
  }
});

test("server refuses oversized records and oversized batches", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    // Valid per-type fields, but an oversized extra field: the byte cap is
    // the backstop for content this schema does not constrain.
    const oversized = {
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: "Big", attachment: "x".repeat(LIMITS.maxRecordBytes) },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
      deleted: false,
    };
    const res = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [oversized] },
    });
    assert.equal(res.json.results[0].status, "rejected");
    assert.equal(res.json.results[0].reason, "record_too_large");

    const tooMany = Array.from({ length: LIMITS.maxPushBatch + 1 }, (_, i) => ({
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: `T${i}` },
      version: 1,
      updatedAt: 1_000 + i,
      updatedBy: parent.deviceId,
      deleted: false,
    }));
    const batch = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: tooMany },
    });
    assert.equal(batch.status, 400);
    assert.equal(batch.json.error, "push_batch_too_large");
    assert.equal(service.store.recordCount(), 0); // nothing slipped through
  } finally {
    await stopTravelServer(service);
  }
});

test("request body cap and content-type discipline", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    // ~3 MiB of JSON is over the 2 MiB body cap and must be drained + 413.
    const huge = { changes: [{ schema: 1, type: "trip", id: crypto.randomUUID(), fields: { title: "x".repeat(3 * 1024 * 1024) }, version: 1, updatedAt: 1, updatedBy: parent.deviceId, deleted: false }] };
    const res = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Authorization: `Bearer ${parent.token}` },
      body: JSON.stringify(huge),
    });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error, "body_too_large");

    const wrongType = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: origin, Authorization: `Bearer ${parent.token}` },
      body: "not json",
    });
    assert.equal(wrongType.status, 415);

    const broken = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Authorization: `Bearer ${parent.token}` },
      body: "{nope",
    });
    assert.equal(broken.status, 400);

    const malformed = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: "not-an-array" },
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error, "changes_invalid");
    assert.equal(service.store.recordCount(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("client outbox is capped and quota exhaustion surfaces loudly", () => {
  const store = createLocalStore({ storage: memoryStorage(), limits: { ...LIMITS, clientOutboxCap: 3 } });
  const record = (i) => ({
    schema: 1,
    type: "journal-entry",
    id: crypto.randomUUID(),
    fields: { tripId: crypto.randomUUID(), text: `note ${i}`, at: i },
    version: 1,
    updatedAt: 1_000 + i,
    updatedBy: "d_test",
    deleted: false,
  });
  store.enqueue(record(0));
  store.enqueue(record(1));
  store.enqueue(record(2));
  assert.throws(() => store.enqueue(record(3)), (err) => err instanceof OutboxFullError && err.reason === "outbox_full");
  assert.equal(store.outbox().length, 3);

  // Draining the queue frees the slot again.
  store.outboxRemoveAt(0);
  store.enqueue(record(4));
  assert.equal(store.outbox().length, 3);
});

test("client cache mirrors the live-record cap and caps quarantine", () => {
  const store = createLocalStore({
    storage: memoryStorage(),
    limits: { ...LIMITS, maxRecordsPerFamily: 2, maxQuarantineEntries: 2 },
  });
  const trip = (i) => ({
    schema: SCHEMA_VERSION,
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: `Trip ${i}` },
    version: 1,
    updatedAt: 1_000 + i,
    updatedBy: "d_test",
    deleted: false,
  });
  store.upsert(trip(0));
  store.upsert(trip(1));
  assert.throws(() => store.upsert(trip(2)), (err) => err instanceof RecordError && err.reason === "family_record_cap");
  assert.equal(store.usage().records, 2);

  // A quarantined future-schema record never enters the cache, and the
  // quarantine itself is bounded oldest-first.
  const futures = [];
  for (let i = 0; i < 3; i += 1) {
    const future = { ...trip(10 + i), schema: SCHEMA_VERSION + 1 };
    futures.push(future);
    const summary = store.applyRemote([future]);
    assert.equal(summary.quarantined, 1);
  }
  assert.equal(store.getRecord(futures[0].id), null);
  assert.equal(store.quarantine().length, 2);
});

test("client surfaces StorageFullError when localStorage is exhausted", () => {
  const tiny = {
    _map: new Map(),
    getItem(k) {
      return this._map.has(k) ? this._map.get(k) : null;
    },
    setItem(k, v) {
      if (this._map.size > 2) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      this._map.set(k, String(v));
    },
    removeItem(k) {
      this._map.delete(k);
    },
    clear() {
      this._map.clear();
    },
  };
  const store = createLocalStore({ storage: tiny });
  const record = {
    schema: 1,
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Trip" },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_test",
    deleted: false,
  };
  store.upsert(record);
  store.setDeviceId("d_test");
  for (let i = 0; i < 5; i += 1) {
    const next = { ...record, id: crypto.randomUUID(), version: i + 1, updatedAt: 1_000 + i };
    if (tiny._map.size > 2) {
      assert.throws(() => store.upsert(next), (err) => err instanceof StorageFullError && err.reason === "storage_full");
      break;
    }
    store.upsert(next);
  }
});

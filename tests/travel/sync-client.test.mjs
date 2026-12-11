// Sync-client unit tests. The important behavior here is that a stale cursor
// re-snapshots in the SAME sync loop (not on a later manual retry) and that a
// session token never reaches the local store.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalStore } from "../../web/travel/lib/store.js";
import { createSyncClient } from "../../web/travel/lib/sync-client.js";
import { newRecord } from "../../web/travel/lib/core.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

function trip() {
  return newRecord({
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Stale cursor trip", destination: "", startDate: "", notes: "" },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_someone",
  });
}

test("cursor_stale resets to 0 and re-snapshots immediately; token stays in memory", async () => {
  const storage = memoryStorage();
  const store = createLocalStore({ storage });
  store.setDeviceId("d_0123456789abcdef01234567");
  store.setCursor(5); // pretend we fell behind the retained changelog window
  const record = trip();
  const pulls = [];
  const token = "a".repeat(64);

  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/travel/session") {
      return Response.json({ sessionToken: token, role: "parent", expiresAt: Date.now() + 60_000 });
    }
    if (parsed.pathname === "/api/travel/sync/push") {
      return Response.json({ results: [], cursor: 0, usage: {} });
    }
    if (parsed.pathname === "/api/travel/sync/pull") {
      pulls.push(parsed.searchParams.get("cursor"));
      if (pulls.length === 1) {
        return Response.json({ error: "cursor_stale", resync: true }, { status: 409 });
      }
      return Response.json({ changes: [record], cursor: 1, snapshot: true, truncated: false, usage: {} });
    }
    throw new Error(`unexpected request ${parsed.pathname} ${init?.method ?? "GET"}`);
  };

  const client = createSyncClient({
    store,
    fetchImpl,
    baseUrl: "https://travel.test",
    requestPasscode: async () => "test-passcode",
  });

  const result = await client.syncOnce();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.pulled, 1);
  assert.deepEqual(pulls, ["5", "0"]); // stale reset + same-loop snapshot
  assert.equal(store.getCursor(), 1);
  assert.equal(store.getRecord(record.id).fields.title, "Stale cursor trip");
  assert.equal(
    JSON.stringify([...storage._map.values()]).includes(token),
    false,
    "session token must never be persisted"
  );
});

// Sync protocol tests over REAL HTTP: push/pull loop, cursor pagination,
// deterministic conflict resolution between two devices, idempotent replay,
// tombstone propagation, and the fail-closed schema gate.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION } from "../../web/travel/lib/core.js";
import { apiFetch, enrollParent, startTravelServer, stopTravelServer, TEST_PARENT_PASSCODE } from "./helpers/server-util.mjs";

function envelope(overrides = {}) {
  return {
    schema: SCHEMA_VERSION,
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Trip", destination: "", startDate: "", notes: "" },
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    deleted: false,
    ...overrides,
  };
}

test("push then pull round-trips records with a moving cursor", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const trip = envelope({ fields: { title: "Round trip" } });
    const push = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip] },
    });
    assert.equal(push.status, 200);
    assert.equal(push.json.results[0].status, "applied");
    assert.equal(push.json.cursor, 1);

    const pull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(pull.status, 200);
    assert.equal(pull.json.snapshot, true);
    assert.equal(pull.json.changes.length, 1);
    assert.equal(pull.json.changes[0].id, trip.id);

    // Nothing new since cursor: empty delta, same cursor back.
    const delta = await apiFetch(origin, `/api/travel/sync/pull?cursor=${pull.json.cursor}`, { token: parent.token });
    assert.equal(delta.json.changes.length, 0);
    assert.equal(delta.json.cursor, pull.json.cursor);
  } finally {
    await stopTravelServer(service);
  }
});

test("delta pulls page through the changelog and set truncated until drained", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    // Device is up to date at cursor=2...
    await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [envelope({ fields: { title: "Old 1" } }), envelope({ fields: { title: "Old 2" } })] },
    });
    const snap = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(snap.json.cursor, 2);

    // ...then 7 more records land while it is offline.
    const many = Array.from({ length: 7 }, (_, i) =>
      envelope({ fields: { title: `New ${i}` }, updatedAt: 2_000 + i })
    );
    const push = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: many },
    });
    assert.equal(push.json.results.filter((r) => r.status === "applied").length, 7);

    // Page through the delta with limit=3: truncated until the last page.
    let cursor = snap.json.cursor;
    let seen = [];
    let pages = 0;
    for (;;) {
      const res = await apiFetch(origin, `/api/travel/sync/pull?cursor=${cursor}&limit=3`, { token: parent.token });
      assert.equal(res.status, 200);
      seen = seen.concat(res.json.changes.map((c) => c.id));
      cursor = res.json.cursor;
      pages += 1;
      if (!res.json.truncated) break;
      assert.ok(pages < 5, "pagination must terminate");
    }
    assert.equal(seen.length, 7);
    assert.equal(sections(seen, many), 7); // all and only the new records
  } finally {
    await stopTravelServer(service);
  }
});

function sections(seen, records) {
  const wanted = new Set(records.map((r) => r.id));
  return seen.filter((id) => wanted.has(id)).length;
}

test("a device that fell behind the pull-log window gets cursor_stale and re-snapshots", async () => {
  const { service, origin } = await startTravelServer({ limits: { maxChangelogEntries: 3 } });
  try {
    const parent = await enrollParent(origin);
    const trip = envelope({ fields: { title: "Keep me" } });
    await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [trip] } });

    // Device synced at cursor=1, then 4 more pushes evicted the log window
    // (cap 3): its cursor now points into missing history.
    for (let i = 0; i < 4; i += 1) {
      await apiFetch(origin, "/api/travel/sync/push", {
        method: "POST",
        token: parent.token,
        body: { changes: [envelope({ fields: { title: `Filler ${i}` } })] },
      });
    }
    const stale = await apiFetch(origin, "/api/travel/sync/pull?cursor=1&limit=2", { token: parent.token });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, "cursor_stale");

    // Re-snapshot from cursor 0 recovers current state.
    const snap = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(snap.json.snapshot, true);
    assert.equal(snap.json.changes.length, 5);
  } finally {
    await stopTravelServer(service);
  }
});

test("conflicting offline edits resolve deterministically (same version: newer clock, then author)", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    // A second real parent device, so updatedBy is genuinely different after
    // the server re-stamps authorship from each authenticated session.
    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "parent" },
    });
    const secondEnroll = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Second Parent Phone" },
    });
    const secondSession = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: secondEnroll.json.deviceId, passcode: TEST_PARENT_PASSCODE },
    });
    const secondToken = secondSession.json.sessionToken;

    const base = envelope({ version: 3, updatedAt: 1_000, fields: { title: "Base" } });
    await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [base] } });

    // Two devices both edited from version 3 offline. Same version, the
    // later clock wins.
    const editA = { ...base, fields: { title: "Edit A" }, updatedAt: 2_000 };
    const editB = { ...base, fields: { title: "Edit B" }, updatedAt: 3_000 };
    const r1 = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [editA] } });
    assert.equal(r1.json.results[0].status, "applied");
    const r2 = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: secondToken, body: { changes: [editB] } });
    assert.equal(r2.json.results[0].status, "applied");
    assert.equal(service.store.getRecord(base.id).fields.title, "Edit B");

    // Equal version AND equal clock: the server tiebreaks on the re-stamped
    // author id. We do not assume which id sorts higher — we assert the
    // winner is stable and the loser can never overwrite it, in either order.
    const editC = { ...base, fields: { title: "Edit C" }, updatedAt: 3_000 };
    const r3 = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [editC] } });
    const winner = r3.json.results[0].record?.fields.title ?? service.store.getRecord(base.id).fields.title;
    assert.ok(winner === "Edit B" || winner === "Edit C", `unexpected winner ${winner}`);
    assert.equal(service.store.getRecord(base.id).fields.title, winner);

    const loser = winner === "Edit C" ? editB : editC;
    const loserToken = winner === "Edit C" ? secondToken : parent.token;
    const late = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: loserToken, body: { changes: [loser] } });
    assert.equal(late.json.results[0].status, "superseded");
    assert.equal(late.json.results[0].record.fields.title, winner);
    assert.equal(service.store.getRecord(base.id).fields.title, winner);
  } finally {
    await stopTravelServer(service);
  }
});

test("idempotent replay of an identical push does not burn a pull-log slot", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const trip = envelope({ updatedAt: 5_000 });
    await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [trip] } });
    const seqBefore = service.store.currentSeq();
    const replay = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [{ ...trip, fields: { ...trip.fields } }] },
    });
    assert.equal(replay.json.results[0].status, "applied"); // same writer tuple
    assert.equal(service.store.currentSeq(), seqBefore); // no duplicate log entry
  } finally {
    await stopTravelServer(service);
  }
});

test("tombstones propagate through pull and stay dead against stale edits", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const trip = envelope({ version: 2, updatedAt: 1_000 });
    await apiFetch(origin, "/api/travel/sync/push", { method: "POST", token: parent.token, body: { changes: [trip] } });
    await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [{ ...trip, version: 3, deleted: true, updatedAt: 2_000 }] },
    });
    const pull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    const fetched = pull.json.changes.find((c) => c.id === trip.id);
    assert.equal(fetched.deleted, true);

    // A straggler edit with an older version cannot resurrect it.
    const resurrect = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [{ ...trip, version: 2, deleted: false, updatedAt: 3_000 }] },
    });
    assert.equal(resurrect.json.results[0].status, "superseded");
    assert.equal(service.store.getRecord(trip.id).deleted, true);
  } finally {
    await stopTravelServer(service);
  }
});

test("future-schema records are refused without touching the store (fail closed)", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const fromTheFuture = envelope();
    fromTheFuture.schema = SCHEMA_VERSION + 1;
    const res = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [fromTheFuture] },
    });
    assert.equal(res.json.results[0].status, "rejected");
    assert.equal(res.json.results[0].reason, "schema_version_ahead");
    assert.equal(service.store.getRecord(fromTheFuture.id), null);
    assert.equal(service.store.currentSeq(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("unauthenticated sync is refused and never touches the store", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const record = envelope();
    // A same-origin POST without a token: origin barrier passes, auth refuses.
    const noToken = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", body: { changes: [record] } });
    assert.equal(noToken.status, 401);
    // An originless POST is refused by the origin barrier before anything else.
    const noOrigin = await fetch(origin + "/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [record] }),
    });
    assert.equal(noOrigin.status, 403);
    const pullNoToken = await apiFetch(origin, "/api/travel/sync/pull");
    assert.equal(pullNoToken.status, 401);
    const fakeToken = await apiFetch(origin, "/api/travel/sync/pull", { token: "f".repeat(64) });
    assert.equal(fakeToken.status, 401);
    const garbageToken = await fetch(origin + "/api/travel/sync/pull?cursor=0", {
      headers: { Authorization: "Bearer not-hex" },
    });
    assert.equal(garbageToken.status, 401);
    assert.equal(service.store.currentSeq(), 0);
    assert.equal(service.store.recordCount(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

// WS7 integration acceptance over the REAL travel reference service and the
// REAL browser entry point.
//
// One release candidate must prove every travel stream at once:
//   WS2 itinerary/meeting points, WS3 wallet redaction, WS4 safety center,
//   WS5 packing/notices, WS6 connectivity — plus the auth, CSRF, role and
//   offline boundaries that make the release safe.
//
// Nothing here deploys, binds anything but loopback, or uses a real credential.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkOrigin } from "../../server/travel/preflight.mjs";
import { buildReleaseManifest, verifyReleaseManifest } from "../../web/travel-release.mjs";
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
import { createReleaseEnv, allTexts, elementText, renderedIncludes, setValue } from "./helpers/env.mjs";
import { mintCode, push, record, seedRecords } from "./fixtures.mjs";

test("release manifest and preflight agree on the shipped travel bundle", async () => {
  const { manifest, problems } = await buildReleaseManifest();
  assert.deepEqual(problems, []);
  const verified = await verifyReleaseManifest(manifest);
  assert.deepEqual(verified.problems, []);
  assert.equal(verified.ok, true);
  assert.ok(manifest.files.some((file) => file.path === "web/travel/index.html"));
  assert.ok(manifest.files.some((file) => file.path === "server/travel/app.mjs"));
});

test("one release serves the full M1+M2 journey and enforces its trust boundaries", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const health = await fetch(`${origin}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.service, "travel-companion");
    assert.equal(healthJson.schemaVersion, 1);

    const shell = await fetch(`${origin}/`);
    const shellBody = await shell.text();
    assert.match(shellBody, /Dawkins Travel Companion/);
    assert.match(shell.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.match(shell.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(shell.headers.get("x-content-type-options"), "nosniff");
    assert.equal(shell.headers.get("x-frame-options"), "DENY");
    assert.notEqual(shell.headers.get("access-control-allow-origin"), "*");

    const preflight = await checkOrigin(origin);
    assert.equal(preflight.ok, true, JSON.stringify(preflight.checks));

    // Unauthenticated and cross-origin writes never reach the store.
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0")).status, 401);
    const crossOrigin = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      body: { changes: [] },
      originHeader: "https://evil.example",
    });
    assert.equal(crossOrigin.status, 403);
    const noToken = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", body: { changes: [] } });
    assert.equal(noToken.status, 401);

    // The release/deploy/preflight sources are outside the static allowlist.
    for (const hidden of ["/release.mjs", "/preflight.mjs", "/cli.mjs", "/config.mjs", "/../server/travel/app.mjs"]) {
      const response = await fetch(origin + hidden);
      assert.equal(response.status, 404, `${hidden} must not be served`);
    }

    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const { records, tripId } = seedRecords(child.deviceId);

    const seeded = await push(origin, parent.token, records);
    assert.equal(seeded.status, 200);
    assert.deepEqual(
      seeded.json.results.map((result) => result.status),
      records.map(() => "applied"),
    );
    assert.equal(service.store.recordCount(), records.length);

    // WS2/WS3/WS4/WS5/WS6 records are all readable by the parent.
    const parentPull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token });
    assert.equal(parentPull.status, 200);
    const parentById = new Map(parentPull.json.changes.map((entry) => [entry.id, entry]));
    assert.ok(parentById.has(tripId));
    assert.equal(
      parentPull.json.changes.find((entry) => entry.type === "ticket").fields.confirmation,
      "CONF-RELEASE-SECRET",
    );

    // A child gets redacted wallet copies and can read shared safety/packing.
    const childPull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token });
    assert.equal(childPull.status, 200);
    const childById = new Map(childPull.json.changes.map((entry) => [entry.id, entry]));
    const childTicket = childPull.json.changes.find((entry) => entry.type === "ticket");
    const childReservation = childPull.json.changes.find((entry) => entry.type === "reservation");
    const childDocument = childPull.json.changes.find((entry) => entry.type === "travel-document");
    assert.equal("confirmation" in childTicket.fields, false);
    assert.equal("confirmation" in childReservation.fields, false);
    assert.equal("number" in childDocument.fields, false);
    assert.equal(childById.get(tripId).fields.countryCode, "BS");
    assert.ok(childPull.json.changes.some((entry) => entry.type === "emergency-contact"));
    assert.ok(childPull.json.changes.some((entry) => entry.type === "packing-item"));

    // Child ticks the item assigned to them: allowed, authored by the child.
    const assignedItem = childPull.json.changes.find(
      (entry) => entry.type === "packing-item" && entry.fields.assignedTo === child.deviceId,
    );
    const ticked = await push(origin, child.token, [
      {
        ...assignedItem,
        fields: { ...assignedItem.fields, packed: true },
        version: assignedItem.version + 1,
        updatedAt: 4_000,
        updatedBy: "d_forged",
      },
    ]);
    assert.equal(ticked.status, 200);
    assert.equal(ticked.json.results[0].status, "applied");
    const storedTick = service.store.getRecord(assignedItem.id);
    assert.equal(storedTick.fields.packed, true);
    assert.equal(storedTick.updatedBy, child.deviceId);

    // Substituted evidence: child attempts every parent-only mutation in one
    // batch. The store and pull log must not move at all.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const tripRecord = childById.get(tripId);
    const refused = await push(origin, child.token, [
      { ...tripRecord, fields: { ...tripRecord.fields, title: "Child trip edit" }, version: tripRecord.version + 1, updatedAt: 5_000 },
      record("announcement", { tripId, text: "Child notice", who: "Kid", at: 5_000 }),
      record("ticket", { ...records.find((entry) => entry.type === "ticket").fields, title: "Child ticket" }),
      {
        ...storedTick,
        fields: { ...storedTick.fields, label: "Parent-only rename" },
        version: storedTick.version + 1,
        updatedAt: 6_000,
      },
    ]);
    assert.equal(refused.status, 200);
    assert.deepEqual(
      refused.json.results.map((result) => result.status),
      ["rejected", "rejected", "rejected", "rejected"],
    );
    for (const result of refused.json.results) assert.equal(result.reason, "role_forbidden");
    assert.equal(service.store.currentSeq(), seqBefore, "refusals must not burn a pull-log seq");
    assert.equal(service.store.recordCount(), countBefore, "refusals must not touch the store");
    assert.equal(service.store.getRecord(assignedItem.id).fields.label, "Sunscreen");

    // Revocation is immediate: the child session stops reading or writing.
    const revoked = await apiFetch(origin, "/api/travel/devices/revoke", {
      method: "POST",
      token: parent.token,
      body: { deviceId: child.deviceId },
    });
    assert.equal(revoked.status, 200);
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token })).status, 401);
    const afterRevokeSeq = service.store.currentSeq();
    assert.equal(
      (await push(origin, child.token, [record("journal-entry", { tripId, text: "after revoke", who: "Kid", at: 7_000 })])).status,
      401,
    );
    assert.equal(service.store.currentSeq(), afterRevokeSeq);
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: parent.token })).status, 200);
  } finally {
    await stopTravelServer(service);
  }
});

test("the real app renders every travel card and survives an offline cold start", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const deadFetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  const env = createReleaseEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const parentCode = await mintCode(origin, parent.token, "parent");
    const { records } = seedRecords(child.deviceId);
    const seeded = await push(origin, parent.token, records);
    assert.ok(seeded.json.results.every((result) => result.status === "applied"));

    env.install();
    const app = await import("../../web/travel/app.js");
    const sw = await import("../../web/travel/sw.js");
    await sw.onInstall();
    await app.boot();

    setValue(env, "enroll-code", parentCode);
    setValue(env, "device-name", "Release Parent Phone");
    await env.dispatch("enroll-form", "submit");
    assert.equal(elementText(env, "enroll-error"), "");
    setValue(env, "passcode-input", TEST_PARENT_PASSCODE);
    await env.dispatch("passcode-form", "submit");
    assert.match(elementText(env, "session-status"), /Signed in as parent/);

    const trips = allTexts(env.elementRegistry.get("trips"));
    assert.ok(renderedIncludes(trips, "Island Week"), "WS2 trip title renders");
    assert.ok(renderedIncludes(trips, "Embarkation"), "WS2 itinerary day renders");
    assert.ok(renderedIncludes(trips, "Sail-away deck party"), "WS2 activity renders");
    assert.ok(renderedIncludes(trips, "Muster station C"), "WS2 meeting point renders");
    assert.ok(renderedIncludes(trips, "AA 1234 to Nassau"), "WS3 ticket renders");
    assert.ok(renderedIncludes(trips, "Harbour Inn"), "WS3 reservation renders");
    assert.equal(trips.some((line) => line.includes("CONF-RELEASE-SECRET")), false, "booking ref is masked");
    const documents = allTexts(env.elementRegistry.get("documents"));
    assert.ok(renderedIncludes(documents, "Maya passport"), "WS3 document renders");
    assert.equal(documents.some((line) => line.includes("P-RELEASE-SECRET-88")), false, "document number is masked");

    const safety = [
      ...allTexts(env.elementRegistry.get("safety-emergency")),
      ...allTexts(env.elementRegistry.get("safety-contacts")),
      ...allTexts(env.elementRegistry.get("safety-meeting")),
      ...allTexts(env.elementRegistry.get("safety-reference")),
    ];
    assert.ok(renderedIncludes(safety, "Grandma"), "WS4 emergency contact renders");
    assert.ok(renderedIncludes(safety, "Muster station C"), "WS4 meeting point renders");
    assert.ok(renderedIncludes(safety, "911"), "WS4 country emergency number renders");

    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Sunscreen"), "WS5 packing item renders");
    assert.ok(
      renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), "Meet at the cabin at 5pm"),
      "WS5 notice renders",
    );

    const checked = await env.dispatch("connection-refresh", "click");
    assert.equal(checked.ok, true);
    assert.equal(env.elementRegistry.get("connection-lan").getAttribute("data-state"), "up");
    assert.equal(env.elementRegistry.get("connection-wan").getAttribute("data-state"), "unknown");
    assert.equal(env.elementRegistry.get("connection-internet").getAttribute("data-state"), "unknown");
    assert.match(elementText(env, "connection-uplink"), /Starlink Mini/);

    const onlineSeq = service.store.currentSeq();

    // Airplane mode + relaunch: the shell comes from the SW cache, the data
    // from local storage, and every card stays usable with no LAN/session.
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    env.dispatchWindow("offline");
    let offlineShell = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        offlineShell = promise;
      },
    });
    const shell = await offlineShell;
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /Dawkins Travel Companion/);

    await app.boot();
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("connection-lan").getAttribute("data-state"), "down");
    assert.equal(env.elementRegistry.get("connection-internet").getAttribute("data-state"), "unknown");

    const offlineTrips = allTexts(env.elementRegistry.get("trips"));
    assert.ok(renderedIncludes(offlineTrips, "Island Week"));
    assert.ok(renderedIncludes(offlineTrips, "AA 1234 to Nassau"));
    assert.equal(offlineTrips.some((line) => line.includes("CONF-RELEASE-SECRET")), false);
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Sunscreen"));
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), "Meet at the cabin at 5pm"));
    assert.ok(
      renderedIncludes([...allTexts(env.elementRegistry.get("safety-contacts"))], "Grandma"),
      "safety contact is readable offline",
    );
    assert.equal(service.store.currentSeq(), onlineSeq, "offline relaunch must not write to the server");

    // No passcode, bootstrap code or 64-hex session token in local storage;
    // no API response or secret in the service-worker cache.
    const dump = JSON.stringify([...env.storageMap.entries()]);
    for (const secret of [TEST_PARENT_PASSCODE, TEST_KID_PASSCODE, TEST_BOOTSTRAP_CODE, parentCode]) {
      assert.equal(dump.includes(secret), false, `storage must never contain ${secret}`);
    }
    assert.equal(dump.match(/"[0-9a-f]{64}"/g), null, "no session token in storage");
    for (const [, store] of env.cacheStores) {
      for (const [href] of store) {
        assert.equal(href.includes("/api/"), false, `SW cache must never hold API responses: ${href}`);
        assert.equal(href.startsWith("data:"), false, `SW cache must only hold same-origin assets: ${href}`);
      }
    }
    const served = await realFetch(`${origin}/app.js`).then((response) => response.text());
    for (const secret of [TEST_PARENT_PASSCODE, TEST_KID_PASSCODE, TEST_BOOTSTRAP_CODE]) {
      assert.equal(served.includes(secret), false, "served JS must not contain a credential");
    }
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

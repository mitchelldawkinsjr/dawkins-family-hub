// OFFLINE COLD-START PROOF for the travel companion.
//
// This drives the REAL browser entry points (web/travel/app.js and
// web/travel/sw.js) through the full lifecycle against a REAL travel
// service over REAL HTTP on loopback:
//
//   phase 1 (online):  enroll, sign in, create trip + entry, SW precaches
//   phase 2 (offline): "app relaunch" with fetch failing everywhere —
//                      shell served from the SW cache, trips render from
//                      the local cache, new entry queues in the outbox,
//                      and NO credentials exist in any cache
//   phase 3 (online):  re-authenticate, outbox flushes to the server
//
// Loopback http://127.0.0.1 is a secure context, so this is the same code
// path a phone runs against the family's trusted HTTPS origin. The
// on-device (airplane mode) acceptance checklist for supported devices is
// documented in docs/travel/pwa-offline-deployment.md and is owner-gated.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrowserEnv, elementText, subtreeTexts } from "./helpers/browser-env.mjs";
import {
  TEST_BOOTSTRAP_CODE,
  TEST_PARENT_PASSCODE,
  startTravelServer,
  stopTravelServer,
} from "./helpers/server-util.mjs";

const deadFetch = async () => {
  throw new TypeError("Failed to fetch"); // exactly what a browser gets offline
};

test("offline cold start: shell from SW cache, data from local cache, queued writes sync later", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch; // capture BEFORE the harness swaps the global
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createBrowserEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    env.install();
    const app = await import("../../web/travel/app.js");
    const sw = await import("../../web/travel/sw.js");

    // ---------------------------------------------------------------- phase 1
    // Service worker install: precache the shell over the real server.
    await sw.onInstall();
    assert.deepEqual([...env.wiredEvents].sort(), ["activate", "fetch", "install"]);

    // SW fetch handler serves the shell cache-first while ONLINE, too.
    let served = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        served = promise;
      },
    });
    const shellOnline = await served;
    assert.equal(shellOnline.status, 200);
    assert.match(await shellOnline.text(), /Dawkins Travel Companion/);

    // Enroll the parent device through the real form handler.
    env.elementRegistry.get("enroll-code").value = TEST_BOOTSTRAP_CODE;
    env.elementRegistry.get("device-name").value = "Parent Phone";
    await env.dispatch("enroll-form", "submit");
    assert.equal(elementText(env, "enroll-error"), "");
    assert.equal(env.window.localStorage.getItem("dfh.travel.device.v1") !== null, true);

    // Sign in through the real passcode handler (token goes to memory only).
    env.elementRegistry.get("passcode-input").value = TEST_PARENT_PASSCODE;
    await env.dispatch("passcode-form", "submit");
    assert.match(elementText(env, "session-status"), /Signed in as parent/);

    // Create a trip through the real form.
    env.elementRegistry.get("trip-title").value = "Cabin Weekend";
    env.elementRegistry.get("trip-destination").value = "Blue Ridge";
    env.elementRegistry.get("trip-start").value = "2026-07-04";
    await env.dispatch("trip-form", "submit");

    // The trip must exist on the server (push happened online).
    assert.ok(service.store.recordCount() >= 1, "trip must have synced while online");

    // Pick the trip id from the select options to attach the entry.
    const option = env.elementRegistry.get("entry-trip").children[0];
    env.elementRegistry.get("entry-trip").value = option.getAttribute("value");
    env.elementRegistry.get("entry-text").value = "Cooked hot dogs over the fire";
    await env.dispatch("entry-form", "submit");

    assert.ok(subtreeTexts(env, "trips").includes("Cabin Weekend"));
    assert.ok(subtreeTexts(env, "trips").includes("Cooked hot dogs over the fire"));
    assert.equal(elementText(env, "sync-status"), "All changes synced");
    const onlineSeq = service.store.currentSeq();
    const onlineCount = service.store.recordCount();

    // ---------------------------------------------------------------- phase 2
    // COLD START OFFLINE: the network is gone everywhere. boot() again
    // models a fresh app launch (new memory — no session token, no SW state).
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    await app.boot();

    // The service worker hands back the cached shell with no network.
    let offlineShell = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        offlineShell = promise;
      },
    });
    const offlineDoc = await offlineShell;
    assert.equal(offlineDoc.status, 200);
    assert.match(await offlineDoc.text(), /Dawkins Travel Companion/);

    // The app renders the cached trip read-only, offline, with no session.
    assert.ok(subtreeTexts(env, "trips").includes("Cabin Weekend"));
    assert.ok(subtreeTexts(env, "trips").includes("Cooked hot dogs over the fire"));
    assert.match(elementText(env, "session-status"), /Not signed in/); // token was memory-only
    assert.equal(env.elementRegistry.get("passcode-section").hidden, false);

    // A journal entry written offline is queued locally, never sent.
    env.elementRegistry.get("entry-trip").value = option.getAttribute("value");
    env.elementRegistry.get("entry-text").value = "Offline note: watched the stars";
    await env.dispatch("entry-form", "submit");
    assert.ok(subtreeTexts(env, "trips").includes("Offline note: watched the stars"));

    const outboxRaw = JSON.parse(env.storageMap.get("dfh.travel.outbox.v1"));
    assert.equal(outboxRaw.length, 1);
    const queuedId = outboxRaw[0].record.id;
    assert.equal(service.store.getRecord(queuedId), null, "server must not have the offline note");
    assert.equal(service.store.currentSeq(), onlineSeq, "no seq burned while offline");
    assert.match(elementText(env, "sync-status"), /Offline/);

    // NO CREDENTIALS IN CACHE: scan every persisted key and every SW cache
    // entry for the secrets used in this session.
    const dump = JSON.stringify([...env.storageMap.entries()]);
    for (const secret of [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]) {
      assert.ok(!dump.includes(secret), `storage must never contain ${secret}`);
    }
    // Session tokens are 64-char hex — none of those may appear either.
    assert.match(dump, /dfh\.travel\./); // sanity: dump really is the store
    const tokenPattern = /"[0-9a-f]{64}"/g;
    assert.equal(dump.match(tokenPattern), null, "no 64-hex token material in local storage");
    for (const [, store] of env.cacheStores) {
      for (const [href] of store) {
        assert.ok(!href.includes("/api/"), `SW cache must never contain API responses: ${href}`);
        assert.ok(!href.startsWith("data:"), `SW cache must only hold same-origin assets: ${href}`);
      }
    }

    // ---------------------------------------------------------------- phase 3
    // Back online: sign in again (memory-only session), outbox flushes.
    env.setFetch(liveFetch);
    env.window.navigator.onLine = true;
    env.elementRegistry.get("passcode-input").value = TEST_PARENT_PASSCODE;
    await env.dispatch("passcode-form", "submit");

    assert.equal(service.store.getRecord(queuedId) !== null, true, "queued offline note must reach the server");
    assert.equal(service.store.getRecord(queuedId).fields.text, "Offline note: watched the stars");
    assert.ok(service.store.currentSeq() > onlineSeq);
    assert.ok(service.store.recordCount() > onlineCount);
    assert.match(elementText(env, "session-status"), /Signed in as parent/);
    assert.equal(JSON.parse(env.storageMap.get("dfh.travel.outbox.v1")).length, 0, "outbox drained");
  } finally {
    env.uninstall();
    await stopTravelServer(service);
  }
});

test("insecure origin (plain LAN HTTP) shows the honest offline-unavailable note", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createBrowserEnv({ fetchImpl: (i, init) => realFetch(i, init), baseUrl: origin });
  try {
    env.install();
    env.window.isSecureContext = false; // plain LAN http is NOT a secure context
    const app = await import("../../web/travel/app.js");
    await app.boot();
    assert.equal(env.elementRegistry.get("offline-note").hidden, false);
    assert.match(elementText(env, "offline-note"), /trusted HTTPS/);
    assert.equal(env.swRegistrations.length, 0, "no service worker registration attempt on insecure origin");
    assert.ok(!env.wiredEvents.includes("fetch"));
  } finally {
    env.uninstall();
    await stopTravelServer(service);
  }
});

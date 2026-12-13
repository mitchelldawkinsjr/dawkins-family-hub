#!/usr/bin/env node
// WS7 travel release acceptance demo.
//
//   node tests/ws7-release/demo.mjs --check
//
// Proves the release candidate end to end on loopback:
//   1. the release manifest covers the exact served PWA + runtime service and
//      the service-worker precache, with no secret material;
//   2. the read-only preflight passes against the real service;
//   3. auth/CSRF/role boundaries hold (child redaction and refusals leave the
//      store and pull-log sequence untouched);
//   4. the real app renders itinerary, wallet, safety, packing, notices and
//      connectivity from one synced dataset, then relaunches offline with no
//      session and no LAN.
//
// Nothing is deployed, no firewall rule is applied, and every credential is a
// synthetic test value.

import assert from "node:assert/strict";
import { checkOrigin } from "../../server/travel/preflight.mjs";
import { buildReleaseManifest, verifyReleaseManifest } from "../../web/travel-release.mjs";
import {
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

function pass(label) {
  console.log(`PASS ${label}`);
}

function printSection(title, texts) {
  console.log(title);
  for (const line of texts) console.log(`  ${line}`);
  console.log("");
}

async function checkRelease() {
  const { manifest, problems } = await buildReleaseManifest();
  const verified = await verifyReleaseManifest(manifest);
  assert.deepEqual([...problems, ...verified.problems], []);
  pass(`release manifest verified: ${manifest.files.length} files, ${manifest.precache.length} precache assets`);
  pass(`release id ${manifest.releaseId}`);
}

async function checkServiceAndApp() {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const deadFetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  const env = createReleaseEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    const preflight = await checkOrigin(origin);
    assert.equal(preflight.ok, true, JSON.stringify(preflight.checks));
    pass(`read-only preflight passed on ${origin}`);

    const parent = await enrollParent(origin);
    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    const parentCode = await mintCode(origin, parent.token, "parent");
    const { records, tripId } = seedRecords(child.deviceId);

    const seeded = await push(origin, parent.token, records);
    assert.ok(seeded.json.results.every((result) => result.status === "applied"));
    pass(`parent pushed all ${records.length} travel records across one release`);

    const childPull = await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token });
    const childTicket = childPull.json.changes.find((entry) => entry.type === "ticket");
    const childDocument = childPull.json.changes.find((entry) => entry.type === "travel-document");
    assert.equal("confirmation" in childTicket.fields, false);
    assert.equal("number" in childDocument.fields, false);
    pass("child pull is role-redacted (no booking reference or document number)");

    const assigned = childPull.json.changes.find(
      (entry) => entry.type === "packing-item" && entry.fields.assignedTo === child.deviceId,
    );
    const ticked = await push(origin, child.token, [
      { ...assigned, fields: { ...assigned.fields, packed: true }, version: assigned.version + 1, updatedAt: 4_000 },
    ]);
    assert.equal(ticked.json.results[0].status, "applied");
    pass("child can tick only the item assigned to them");

    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const trip = childPull.json.changes.find((entry) => entry.id === tripId);
    const refused = await push(origin, child.token, [
      { ...trip, fields: { ...trip.fields, title: "Child edit" }, version: trip.version + 1, updatedAt: 5_000 },
      record("announcement", { tripId, text: "Child notice", who: "Kid", at: 5_000 }),
      record("ticket", { ...records.find((entry) => entry.type === "ticket").fields, title: "Child ticket" }),
      { ...assigned, fields: { ...assigned.fields, packed: false, label: "Renamed" }, version: assigned.version + 2, updatedAt: 6_000 },
    ]);
    assert.deepEqual(refused.json.results.map((result) => result.status), [
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    pass("parent-only mutations are refused before the store or pull log moves");

    const revoked = await apiFetch(origin, "/api/travel/devices/revoke", {
      method: "POST",
      token: parent.token,
      body: { deviceId: child.deviceId },
    });
    assert.equal(revoked.status, 200);
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: child.token })).status, 401);
    pass("revoked child session is refused with 401");

    env.install();
    env.window.__dfhTravelBooted = true;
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
    pass("real app enrolled and signed in through the real forms");

    const trips = allTexts(env.elementRegistry.get("trips"));
    const documents = allTexts(env.elementRegistry.get("documents"));
    for (const [label, expected] of [
      ["WS2 trip", "Island Week"],
      ["WS2 day", "Embarkation"],
      ["WS2 activity", "Sail-away deck party"],
      ["WS2 meeting point", "Muster station C"],
      ["WS3 ticket", "AA 1234 to Nassau"],
      ["WS3 reservation", "Harbour Inn"],
      ["WS3 document", "Maya passport"],
    ]) {
      assert.ok(renderedIncludes(trips, expected) || renderedIncludes(documents, expected), label);
    }
    assert.equal(trips.some((line) => line.includes("CONF-RELEASE-SECRET")), false);
    assert.equal(documents.some((line) => line.includes("P-RELEASE-SECRET-88")), false);
    pass("WS2 itinerary and WS3 wallet render with masked sensitive values");

    const safety = [
      ...allTexts(env.elementRegistry.get("safety-emergency")),
      ...allTexts(env.elementRegistry.get("safety-contacts")),
      ...allTexts(env.elementRegistry.get("safety-meeting")),
      ...allTexts(env.elementRegistry.get("safety-reference")),
    ];
    assert.ok(renderedIncludes(safety, "Grandma"));
    assert.ok(renderedIncludes(safety, "911"));
    pass("WS4 safety center renders contacts, meeting point and country numbers");

    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Sunscreen"));
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), "Meet at the cabin at 5pm"));
    pass("WS5 packing list and one-way family notice render");

    const checked = await env.dispatch("connection-refresh", "click");
    assert.equal(checked.ok, true);
    assert.equal(env.elementRegistry.get("connection-lan").getAttribute("data-state"), "up");
    assert.equal(env.elementRegistry.get("connection-wan").getAttribute("data-state"), "unknown");
    assert.equal(env.elementRegistry.get("connection-internet").getAttribute("data-state"), "unknown");
    assert.match(elementText(env, "connection-uplink"), /Starlink Mini/);
    pass("WS6 connectivity reports LAN up and keeps WAN/internet unguessed");

    printSection("Online release render (real app + real loopback service):", [
      ...trips,
      "",
      ...documents,
      "",
      ...allTexts(env.elementRegistry.get("packing-list")),
      "",
      ...allTexts(env.elementRegistry.get("announcements-list")),
      "",
      elementText(env, "connection-summary"),
    ]);

    const onlineSeq = service.store.currentSeq();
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
    const shellResponse = await offlineShell;
    assert.equal(shellResponse.status, 200);
    assert.match(await shellResponse.text(), /Dawkins Travel Companion/);

    await app.boot();
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("connection-lan").getAttribute("data-state"), "down");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "Island Week"));
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Sunscreen"));
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), "Meet at the cabin at 5pm"));
    assert.equal(service.store.currentSeq(), onlineSeq);
    pass("offline cold start serves the shell and every cached travel card with no session");

    const dump = JSON.stringify([...env.storageMap.entries()]);
    for (const secret of [TEST_PARENT_PASSCODE, TEST_KID_PASSCODE, parentCode]) {
      assert.equal(dump.includes(secret), false);
    }
    assert.equal(dump.match(/"[0-9a-f]{64}"/g), null);
    for (const [, store] of env.cacheStores) {
      for (const [href] of store) {
        assert.equal(href.includes("/api/"), false);
        assert.equal(href.startsWith("data:"), false);
      }
    }
    pass("no credential, session token or API response is stored or cached");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
}

async function main() {
  await checkRelease();
  await checkServiceAndApp();
  console.log("WS7 release check: PASS");
}

main().catch((error) => {
  console.error(`WS7 release check: FAIL — ${error.message}`);
  process.exitCode = 1;
});

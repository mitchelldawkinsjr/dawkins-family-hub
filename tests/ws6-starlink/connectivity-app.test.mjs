// WS6 end-to-end tests through the REAL browser entry point
// (web/travel/app.js), the REAL service worker and the REAL reference service
// over loopback HTTP.
//
// They prove: a parent can plan Starlink Mini (Ethernet or Wi-Fi) as the
// uplink and every family device sees it; the connection sheet shows LAN, WAN
// and internet as three separate layers; only the service's own /health
// endpoint is probed; WAN and internet stay "not reported" without a verified
// provider; a forged provider object or a forged health payload never becomes
// status; a stale probe cannot overwrite a newer one; the sheet survives an
// offline cold start; and a child device can read it but cannot change the
// trip (the real server refuses the mutation without burning a sequence).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allTexts,
  createStarlinkEnv,
  elementText,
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
import { newRecord } from "../../web/travel/lib/core.js";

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

function layerState(env, key) {
  return env.elementRegistry.get(`connection-${key}`).getAttribute("data-state");
}

function layerText(env, key) {
  return allTexts(env.elementRegistry.get(`connection-${key}`)).join(" ");
}

async function createParentTrip(env, uplink = "starlink-mini-ethernet") {
  setValue(env, "trip-title", "Nassau & Cozumel");
  setValue(env, "trip-destination", "Nassau");
  setValue(env, "trip-country", "BS");
  setValue(env, "trip-uplink", uplink);
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "America/Nassau");
  setValue(env, "trip-emergency", "Meet at the pier clock if we get separated.");
  await env.dispatch("trip-form", "submit");
  assert.match(elementText(env, "trip-note"), /Trip (created|updated)/);
  return cachedRecord(env, "trip", (record) => record.fields.title === "Nassau & Cozumel");
}

test("parent plans Starlink Mini; the sheet separates LAN, WAN and internet and survives offline", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const calls = [];
  const liveFetch = (input, init) => {
    calls.push({ url: String(input), method: (init && init.method) || "GET" });
    return realFetch(input, init);
  };
  const env = createStarlinkEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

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

    const trip = await createParentTrip(env);
    assert.equal(trip.fields.uplink, "starlink-mini-ethernet");
    const serverTrip = service.store.getRecord(trip.id);
    assert.equal(serverTrip.fields.uplink, "starlink-mini-ethernet", "the uplink reaches the server");
    // The launch probe already reported the hub, before the sheet was opened.
    assert.match(elementText(env, "connection-hint"), /Hub reachable · uplink not reported/);

    // Only the service's own health endpoint is probed. No router admin API,
    // no Starlink host, no provider URL from a record.
    calls.length = 0;
    const refreshed = await env.dispatch("connection-refresh", "click");
    assert.equal(refreshed.ok, true);
    assert.deepEqual(
      calls.map((call) => new URL(call.url).pathname),
      ["/health"],
      "exactly one same-origin health probe"
    );

    assert.equal(layerState(env, "lan"), "up");
    assert.match(layerText(env, "lan"), /Family hub \(LAN\): Up/);
    assert.match(layerText(env, "lan"), /travel service answered/);
    assert.equal(layerState(env, "wan"), "unknown");
    assert.match(layerText(env, "wan"), /Starlink Mini · Ethernet is the planned uplink/);
    assert.match(layerText(env, "wan"), /no verified interface/i);
    assert.equal(layerState(env, "internet"), "unknown");
    assert.match(layerText(env, "internet"), /Not reported/);
    assert.match(layerText(env, "internet"), /never assumes a ship or Starlink uplink is online/i);
    assert.match(elementText(env, "connection-summary"), /Family hub reachable/);
    assert.match(elementText(env, "connection-uplink"), /Starlink Mini · Ethernet/);
    assert.match(elementText(env, "connection-provider"), /Starlink Mini status is not available/);
    assert.match(elementText(env, "connection-provider"), /never enter Starlink credentials here/);
    assert.match(elementText(env, "connection-checked"), /checked/i);

    const deps = allTexts(env.elementRegistry.get("connection-deps"));
    for (const expected of [
      "Downloaded travel tools",
      "Itinerary, tickets, documents, safety and packing stay on this device.",
      "Family sync",
      "Cinema and Little Sprouts",
      "without an internet uplink",
      "Tailscale and external services",
      "They need a working uplink to the internet",
    ]) {
      assert.ok(renderedIncludes(deps, expected), `connection sheet must explain: ${expected}`);
    }

    // A provider object planted in the page is ignored: no call, no status.
    let providerCalled = false;
    env.window.__dfhStarlinkProvider = () => {
      providerCalled = true;
      return { supported: true, wan: "up", internet: "up", accountEmail: "owner@example.test" };
    };
    await env.dispatch("connection-refresh", "click");
    assert.equal(providerCalled, false, "an unverified provider is never called");
    assert.equal(layerState(env, "wan"), "unknown");
    assert.equal(layerState(env, "internet"), "unknown");
    assert.ok(!elementText(env, "connection-provider").includes("owner@example.test"));

    // Airplane mode: the real offline event updates the layers immediately and
    // the local travel tools remain readable.
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    env.dispatchWindow("offline");
    assert.equal(layerState(env, "lan"), "down");
    assert.equal(layerState(env, "wan"), "unknown");
    assert.equal(layerState(env, "internet"), "unknown");
    assert.match(elementText(env, "connection-summary"), /offline/i);
    assert.match(elementText(env, "connection-local"), /always open from this device/);
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "Nassau & Cozumel"));

    // Back online: the real online event probes the hub again without a reload.
    env.window.navigator.onLine = true;
    env.setFetch(liveFetch);
    env.dispatchWindow("online");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(layerState(env, "lan"), "up");
    assert.match(elementText(env, "connection-summary"), /Family hub reachable/);

    // No Starlink credential or provider token was ever persisted.
    const dump = JSON.stringify([...env.storageMap.entries()]);
    assert.ok(!dump.includes("owner@example.test"));
    assert.ok(!dump.includes("STARLINK_TOKEN"));
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a child device reads the connection sheet but every trip/uplink mutation is refused", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createStarlinkEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

  try {
    const parent = await enrollParent(origin);
    const trip = newRecord({
      type: "trip",
      id: crypto.randomUUID(),
      fields: {
        title: "Starlink week",
        destination: "Exuma",
        startDate: "2026-12-20",
        timeZone: "America/Nassau",
        emergencyInstructions: "Meet at the marina office.",
        notes: "",
        countryCode: "BS",
        uplink: "starlink-mini-wifi",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const seeded = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip] },
    });
    assert.deepEqual(seeded.json.results.map((result) => result.status), ["applied"]);

    const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    assert.equal(minted.status, 200);
    const enrolled = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: minted.json.code, deviceName: "Kid Tablet" },
    });
    const session = await apiFetch(origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: enrolled.json.deviceId, passcode: TEST_KID_PASSCODE },
    });
    assert.equal(session.json.role, "child");

    env.install();
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(enrolled.json.deviceId));
    await bootApp(env);
    await signIn(env, TEST_KID_PASSCODE);
    assert.match(elementText(env, "session-status"), /Signed in as child/);

    // The child sees the planned uplink and the honest unsupported status.
    await env.dispatch("connection-refresh", "click");
    assert.equal(layerState(env, "lan"), "up");
    assert.match(elementText(env, "connection-uplink"), /Starlink Mini · Wi-Fi/);
    assert.match(elementText(env, "connection-provider"), /not available on this build/);
    assert.equal(env.elementRegistry.get("trip-form").hidden, true, "a child has no trip editor");

    // UI hiding is not the trust boundary: a real child push that changes the
    // uplink is refused and leaves both the store and the cursor untouched.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const forged = {
      ...trip,
      version: 2,
      updatedAt: 5_000,
      updatedBy: parent.deviceId, // substituted authorship
      fields: { ...trip.fields, uplink: "cellular" },
    };
    const refused = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: session.json.sessionToken,
      body: { changes: [forged] },
    });
    assert.equal(refused.status, 200);
    assert.deepEqual(refused.json.results.map((result) => [result.status, result.reason]), [
      ["rejected", "role_forbidden"],
    ]);
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(trip.id).fields.uplink, "starlink-mini-wifi");

    const noToken = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      body: { changes: [forged] },
    });
    assert.equal(noToken.status, 401, "unauthenticated mutation is refused before the store");
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.getRecord(trip.id).fields.uplink, "starlink-mini-wifi");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("the real sync route refuses an unknown uplink before the store, then accepts a known one", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();

    const fields = {
      title: "Uplink validation",
      destination: "Nassau",
      startDate: "2026-12-20",
      timeZone: "America/Nassau",
      countryCode: "BS",
    };
    for (const uplink of ["starlink-mini", "Starlink Mini", "__proto__", "constructor"]) {
      const forged = newRecord({
        type: "trip",
        id: crypto.randomUUID(),
        fields: { ...fields, uplink },
        version: 1,
        updatedAt: 1_000,
        updatedBy: parent.deviceId,
      });
      const refused = await apiFetch(origin, "/api/travel/sync/push", {
        method: "POST",
        token: parent.token,
        body: { changes: [forged] },
      });
      assert.equal(refused.status, 200);
      assert.deepEqual(refused.json.results.map((result) => [result.status, result.reason]), [
        ["rejected", "invalid_uplink"],
      ]);
      assert.equal(service.store.currentSeq(), seqBefore, `${uplink} must not burn a sequence`);
      assert.equal(service.store.recordCount(), countBefore, `${uplink} must not enter the store`);
    }

    const valid = newRecord({
      type: "trip",
      id: crypto.randomUUID(),
      fields: { ...fields, uplink: "ship-wifi" },
      version: 1,
      updatedAt: 2_000,
      updatedBy: parent.deviceId,
    });
    const applied = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [valid] },
    });
    assert.deepEqual(applied.json.results.map((result) => result.status), ["applied"]);
    assert.equal(service.store.currentSeq(), seqBefore + 1);
    assert.equal(service.store.getRecord(valid.id).fields.uplink, "ship-wifi");
  } finally {
    await stopTravelServer(service);
  }
});

test("a stale forged probe cannot overwrite a newer result or leak substituted evidence", async () => {
  const realFetch = globalThis.fetch;
  let resolveFirst;
  let calls = 0;
  const first = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const scriptedFetch = () => {
    calls += 1;
    if (calls === 1) return first;
    return Promise.reject(new TypeError("Failed to fetch"));
  };

  const env = createStarlinkEnv({ fetchImpl: scriptedFetch, baseUrl: "http://127.0.0.1:9", online: true });
  try {
    env.install();
    // A seeded device id keeps boot from doing an unrelated open-view pull.
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify("d_0123456789abcdef01234567"));
    await bootApp(env);

    // Boot starts the first probe; the two taps below race with it. Only the
    // newest request may set the LAN state.
    const slow = env.dispatch("connection-refresh", "click");
    const fast = env.dispatch("connection-refresh", "click");
    await fast; // a newer probe fails first and must win
    resolveFirst(
      new Response(
        JSON.stringify({
          ok: true,
          service: "starlink-mini",
          schemaVersion: 1,
          signal: 99,
          accountEmail: "owner@example.test",
          token: "substituted-evidence",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const stale = await slow;
    assert.equal(stale.stale, true, "the older response is discarded");
    assert.equal(calls, 3, "one boot probe plus two explicit checks");
    assert.equal(layerState(env, "lan"), "down", "only the travel-companion health payload counts");
    const sheet = [
      elementText(env, "connection-summary"),
      elementText(env, "connection-uplink"),
      elementText(env, "connection-provider"),
      layerText(env, "lan"),
      layerText(env, "wan"),
      layerText(env, "internet"),
    ].join(" ");
    assert.ok(!sheet.includes("owner@example.test"));
    assert.ok(!sheet.includes("substituted-evidence"));
    assert.ok(!sheet.includes("starlink-mini"));
    assert.ok(!sheet.includes("signal 99"));
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
  }
});

// WS4 end-to-end tests through the REAL browser entry point (web/travel/app.js),
// the REAL service worker and the REAL reference service over loopback HTTP.
//
// They prove: a parent picks the trip country, adds emergency contacts and an
// emergency meeting point; the safety center resolves offline emergency numbers
// and a country reference with tel: links; a hostile contact name is inert; the
// whole safety center survives an offline cold start with no session; any
// reference country is browsable with no network; an unknown country fails
// closed; a child can read and call but every mutation is refused; and the
// server rejects a malformed country code without touching the store.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allTexts,
  callLinks,
  createSafetyEnv,
  elementText,
  findAction,
  findNodes,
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

function countActions(root, action) {
  return findNodes(
    root,
    (node) => typeof node.getAttribute === "function" && node.getAttribute("data-action") === action
  ).length;
}

function emergencyCall(env, label) {
  return (
    callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").find((link) => link.textContent === label) ||
    null
  );
}

function contactCall(env, recordId) {
  return (
    callLinks(env.elementRegistry.get("safety-contacts"), "contact-call").find(
      (link) => link.getAttribute("data-record-id") === recordId
    ) || null
  );
}

async function createTrip(env, { title, destination, country, timeZone, emergency, start = "2026-12-20" }) {
  setValue(env, "trip-title", title);
  setValue(env, "trip-destination", destination);
  setValue(env, "trip-country", country);
  setValue(env, "trip-start", start);
  setValue(env, "trip-timezone", timeZone);
  setValue(env, "trip-emergency", emergency);
  await env.dispatch("trip-form", "submit");
  assert.match(elementText(env, "trip-note"), /Trip (created|updated)/);
  return cachedRecord(env, "trip", (record) => record.fields.title === title);
}

async function createContact(env, fields = {}) {
  setValue(env, "emergency-kind", fields.kind || "family");
  setValue(env, "emergency-name", fields.name || "Mom");
  setValue(env, "emergency-relationship", fields.relationship || "Mom");
  setValue(env, "emergency-phone", fields.phone || "+1 (242) 555-0100");
  setValue(env, "emergency-notes", fields.notes || "Call first if we get separated.");
  const primary = env.elementRegistry.get("emergency-primary");
  if (primary) primary.checked = fields.primary !== false;
  await env.dispatch("emergency-form", "submit");
  assert.match(elementText(env, "emergency-note"), /Contact (saved|updated)/);
}

async function createEmergencyMeeting(env, tripId) {
  setValue(env, "meeting-trip", tripId);
  setValue(env, "meeting-label", "Muster station C");
  setValue(env, "meeting-date", "");
  setValue(env, "meeting-time", "");
  setValue(env, "meeting-timezone", "America/Nassau");
  setValue(env, "meeting-address", "Deck 6 forward");
  setValue(env, "meeting-instructions", "Wait by the lifeboat sign.");
  const emergency = env.elementRegistry.get("meeting-emergency");
  if (emergency) emergency.checked = true;
  await env.dispatch("meeting-form", "submit");
  assert.match(elementText(env, "meeting-note"), /Meeting point saved/);
}

test("parent safety center: country numbers, contacts and meeting points survive an offline cold start", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createSafetyEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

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

    const trip = await createTrip(env, {
      title: "Nassau & Cozumel",
      destination: "Nassau",
      country: "BS",
      timeZone: "America/Nassau",
      emergency: "Meet at the pier clock if we get separated.",
    });
    assert.equal(trip.fields.countryCode, "BS");

    await createContact(env);
    await createContact(env, {
      kind: "insurance",
      name: "Travel insurance",
      relationship: "24h assist",
      phone: "+1 800 555 0199",
      notes: "Policy in the blue folder.",
      primary: false,
    });
    await createEmergencyMeeting(env, trip.id);

    // Everything reached the real server with the authenticated parent re-stamp.
    assert.equal(service.store.recordCount(), 4);
    const mom = cachedRecord(env, "emergency-contact", (record) => record.fields.name === "Mom");
    const serverMom = service.store.getRecord(mom.id);
    assert.equal(serverMom.fields.phone, "+1 (242) 555-0100");
    assert.equal(serverMom.fields.primary, true);
    const deviceId = JSON.parse(env.storageMap.get("dfh.travel.device.v1"));
    assert.equal(serverMom.updatedBy, deviceId, "the server re-stamps authorship from the session");

    // Emergency numbers resolve from the bundled reference, not the network.
    const emergencyTexts = allTexts(env.elementRegistry.get("safety-emergency"));
    assert.ok(renderedIncludes(emergencyTexts, "Emergency in Bahamas"));
    assert.ok(renderedIncludes(emergencyTexts, "911"));
    const nineOneOne = emergencyCall(env, "911");
    assert.ok(nineOneOne, "the general emergency number is tappable");
    assert.equal(nineOneOne.getAttribute("href"), "tel:911");
    assert.equal(nineOneOne.getAttribute("data-country"), "BS");

    // Family contacts render with a tel: link built from digits only.
    const contactTexts = allTexts(env.elementRegistry.get("safety-contacts"));
    for (const expected of ["★ Mom (Mom)", "+1 (242) 555-0100", "Family", "Call first if we get separated.", "Travel insurance", "Insurance"]) {
      assert.ok(renderedIncludes(contactTexts, expected), `safety contacts must render: ${expected}`);
    }
    const momCall = contactCall(env, mom.id);
    assert.ok(momCall, "a contact must be callable");
    assert.equal(momCall.getAttribute("href"), "tel:+12425550100");
    assert.match(elementText(env, "safety-hint"), /2 emergency contacts/);

    // Emergency meeting point and the trip's own instructions.
    const meetingTexts = allTexts(env.elementRegistry.get("safety-meeting"));
    assert.ok(renderedIncludes(meetingTexts, "Meet at the pier clock if we get separated."));
    assert.ok(meetingTexts.some((text) => text.includes("EMERGENCY · Muster station C")), "emergency point is first");
    assert.ok(renderedIncludes(meetingTexts, "Wait by the lifeboat sign."));

    // Country reference facts for the trip country.
    const referenceTexts = allTexts(env.elementRegistry.get("safety-reference"));
    for (const expected of ["Calling code", "+1 242", "Currency", "BSD", "Drives on the", "left", "A, B · 120 V", "America/Nassau", "English"]) {
      assert.ok(renderedIncludes(referenceTexts, expected), `country reference must render: ${expected}`);
    }

    // Any reference country is browsable with no extra request (offline data).
    setValue(env, "safety-pick", "FR");
    await env.dispatch("safety-pick", "change");
    const franceTexts = allTexts(env.elementRegistry.get("safety-emergency"));
    assert.ok(renderedIncludes(franceTexts, "Emergency in France"));
    const franceNumbers = callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").map((link) => link.textContent);
    assert.deepEqual(franceNumbers, ["112", "17", "15", "18"]);
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-reference")), "EUR"));

    setValue(env, "safety-pick", "");
    await env.dispatch("safety-pick", "change");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-emergency")), "Emergency in Bahamas"));

    // A hostile contact name is inert text, never markup.
    const hostileName = '<img src=x onerror=alert(1)>';
    await createContact(env, { name: hostileName, phone: "911", primary: false, notes: "" });
    const safetyContacts = env.elementRegistry.get("safety-contacts");
    assert.ok(renderedIncludes(allTexts(safetyContacts), hostileName), "hostile text renders literally");
    assert.equal(findNodes(safetyContacts, (node) => ["IMG", "SCRIPT"].includes(node.tagName)).length, 0);

    // The safety center stores only trip data under the existing allowlist and
    // never persists passcodes, tokens or the memory-only pick.
    const dump = JSON.stringify([...env.storageMap.entries()]);
    for (const key of env.storageMap.keys()) {
      assert.match(key, /^dfh\.travel\./, `unexpected storage key: ${key}`);
      assert.doesNotMatch(key, /safety|emergency/i, `no safety-specific storage key: ${key}`);
    }
    for (const secret of [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]) {
      assert.ok(!dump.includes(secret), `storage must never contain ${secret}`);
    }
    assert.equal(dump.match(/"[0-9a-f]{64}"/g), null, "no session token material in local storage");

    // --- airplane mode + app restart: no LAN, no session, full safety center --
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    await app.boot();
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("emergency-form").hidden, true);
    assert.equal(env.elementRegistry.get("emergency-contacts").children.length, 0);
    assert.equal(countActions(env.elementRegistry.get("safety-contacts"), "edit"), 0);

    const offlineEmergency = allTexts(env.elementRegistry.get("safety-emergency"));
    assert.ok(renderedIncludes(offlineEmergency, "Emergency in Bahamas"));
    assert.equal(emergencyCall(env, "911").getAttribute("href"), "tel:911");

    const offlineContacts = allTexts(env.elementRegistry.get("safety-contacts"));
    for (const expected of ["Mom", "+1 (242) 555-0100", "Travel insurance", hostileName]) {
      assert.ok(renderedIncludes(offlineContacts, expected), `offline safety must still show: ${expected}`);
    }
    assert.ok(contactCall(env, mom.id), "a contact stays callable with no LAN");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-meeting")), "Muster station C"));
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-reference")), "+1 242"));

    // The country reference is fully usable offline too.
    setValue(env, "safety-pick", "IT");
    await env.dispatch("safety-pick", "change");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-emergency")), "Emergency in Italy"));
    assert.deepEqual(
      callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").map((link) => link.textContent),
      ["112", "113", "118", "115"]
    );

    // The service worker still serves the safety shell with no network.
    let offlineShell = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        offlineShell = promise;
      },
    });
    const shell = await offlineShell;
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /Safety &amp; help/);
    const cachedApp = await env.caches.match(origin + "/app.js");
    assert.ok(cachedApp, "app.js must be precached");
    assert.match(await cachedApp.text(), /emergency-contact/);
    const cachedStyles = await env.caches.match(origin + "/styles.css");
    assert.match(await cachedStyles.text(), /\.call-number/);
    for (const [, store] of env.cacheStores) {
      for (const [href] of store) {
        assert.ok(!href.includes("/api/"), `SW cache must never contain API responses: ${href}`);
      }
    }

    // --- back online: sign in and the safety data still converges -----------
    env.setFetch(liveFetch);
    env.window.navigator.onLine = true;
    await signIn(env, TEST_PARENT_PASSCODE);
    assert.match(elementText(env, "session-status"), /Signed in as parent/);
    assert.equal(service.store.recordCount(), 5);
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-contacts")), "Travel insurance"));
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a child device can read and call the safety center but every contact mutation is refused", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createSafetyEnv({
    fetchImpl: (input, init) => realFetch(input, init),
    baseUrl: origin,
    online: true,
  });

  try {
    const parent = await enrollParent(origin);
    const tripId = crypto.randomUUID();
    const trip = newRecord({
      type: "trip",
      id: tripId,
      fields: {
        title: "Cozumel Week",
        destination: "Cozumel",
        startDate: "2026-06-01",
        timeZone: "America/Cancun",
        emergencyInstructions: "Meet at the fountain in the port plaza.",
        countryCode: "MX",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const mom = newRecord({
      type: "emergency-contact",
      id: crypto.randomUUID(),
      fields: {
        kind: "family",
        name: "Dad",
        relationship: "Dad",
        phone: "+1 555 0100",
        notes: "Call first.",
        primary: true,
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const meeting = newRecord({
      type: "meeting-point",
      id: crypto.randomUUID(),
      fields: {
        tripId,
        date: "2026-06-01",
        time: "09:00",
        timeZone: "America/Cancun",
        label: "Fountain",
        address: "Port plaza",
        instructions: "Wait by the fountain.",
        emergency: true,
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const seeded = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip, mom, meeting] },
    });
    assert.deepEqual(seeded.json.results.map((result) => result.status), ["applied", "applied", "applied"]);

    const child = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    assert.equal(child.status, 200);
    const enrolled = await apiFetch(origin, "/api/travel/enroll", {
      method: "POST",
      body: { code: child.json.code, deviceName: "Kid Tablet" },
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

    // The child sees the numbers, the contact and where to meet.
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-emergency")), "Emergency in Mexico"));
    assert.equal(emergencyCall(env, "911").getAttribute("href"), "tel:911");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-contacts")), "+1 555 0100"));
    assert.equal(contactCall(env, mom.id).getAttribute("href"), "tel:+15550100");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-meeting")), "Fountain"));

    // ...but no editing surface at all.
    assert.equal(env.elementRegistry.get("emergency-form").hidden, true);
    assert.equal(env.elementRegistry.get("emergency-contacts").children.length, 0);
    assert.equal(countActions(env.elementRegistry.get("safety-contacts"), "edit"), 0);

    // UI hiding is not the trust boundary: real child pushes are refused and
    // leave the store and cursor untouched.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const forgedContact = { ...mom, id: crypto.randomUUID(), updatedBy: parent.deviceId, updatedAt: 2_000 };
    const tombstone = { ...mom, version: 2, updatedAt: 3_000, deleted: true };
    const changedTrip = { ...trip, version: 2, updatedAt: 4_000, fields: { ...trip.fields, countryCode: "ZZ" } };

    const refused = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: session.json.sessionToken,
      body: { changes: [forgedContact, tombstone, changedTrip] },
    });
    assert.equal(refused.status, 200);
    assert.deepEqual(
      refused.json.results.map((result) => [result.status, result.reason]),
      [
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
        ["rejected", "role_forbidden"],
      ]
    );

    const noToken = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      body: { changes: [forgedContact] },
    });
    assert.equal(noToken.status, 401);

    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(forgedContact.id), null);
    assert.equal(service.store.getRecord(mom.id).deleted, false);
    assert.equal(service.store.getRecord(trip.id).fields.countryCode, "MX");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("substituted cached evidence never becomes a call link or a guessed country", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createSafetyEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

  try {
    env.install();
    const parent = await enrollParent(origin);
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(parent.deviceId));
    const app = await bootApp(env);
    await signIn(env, TEST_PARENT_PASSCODE);

    const trip = await createTrip(env, {
      title: "Tamper test",
      destination: "Nassau",
      country: "BS",
      timeZone: "America/Nassau",
      emergency: "",
    });
    await createContact(env);
    const contact = cachedRecord(env, "emergency-contact");

    // A hostile local cache (or an older build) can hold a value the validator
    // would refuse. Rendering must fail closed: no href, no guessed number.
    const records = JSON.parse(env.storageMap.get("dfh.travel.records.v1"));
    records[contact.id].fields.phone = "javascript:alert(1)";
    records[trip.id].fields.countryCode = "constructor";
    env.storageMap.set("dfh.travel.records.v1", JSON.stringify(records));

    await app.boot();
    const safetyContacts = env.elementRegistry.get("safety-contacts");
    assert.equal(contactCall(env, contact.id), null, "no call link for a substituted phone value");
    assert.equal(findNodes(safetyContacts, (node) => ["IMG", "SCRIPT"].includes(node.tagName)).length, 0);
    assert.ok(!renderedIncludes(allTexts(safetyContacts), "javascript:alert"), "the hostile value is not rendered");

    const emergencyTexts = allTexts(env.elementRegistry.get("safety-emergency"));
    assert.equal(callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").length, 0);
    assert.ok(
      renderedIncludes(emergencyTexts, "Choose the trip country") ||
        renderedIncludes(emergencyTexts, "No built-in reference"),
      "an unreadable country code never resolves to a number"
    );

    // The server copy is untouched by the local tampering.
    assert.equal(service.store.getRecord(contact.id).fields.phone, "+1 (242) 555-0100");
    assert.equal(service.store.getRecord(trip.id).fields.countryCode, "BS");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("an unknown trip country fails closed and a malformed code never reaches the store", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createSafetyEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

  try {
    env.install();
    // Enroll once through the real API so this test can also push a malformed
    // record with the parent's own token; the app then signs in on that device.
    const parent = await enrollParent(origin);
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(parent.deviceId));
    await bootApp(env);
    await signIn(env, TEST_PARENT_PASSCODE);
    assert.match(elementText(env, "session-status"), /Signed in as parent/);

    const trip = await createTrip(env, {
      title: "Mystery port",
      destination: "Nowhere",
      country: "ZZ",
      timeZone: "America/Nassau",
      emergency: "",
    });
    assert.equal(trip.fields.countryCode, "ZZ", "an ISO-shaped code is kept forward-compatibly");
    assert.equal(service.store.getRecord(trip.id).fields.countryCode, "ZZ");

    const emergencyTexts = allTexts(env.elementRegistry.get("safety-emergency"));
    assert.ok(renderedIncludes(emergencyTexts, "No built-in reference for ZZ"));
    assert.equal(callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").length, 0, "no number is guessed");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("safety-reference")), "No built-in country reference for ZZ"));

    // Editing another trip field must not silently clear a forward-compatible
    // country code the select did not originally offer.
    const edit = findAction(env.elementRegistry.get("trips"), trip.id, "edit");
    assert.ok(edit, "the parent can edit the trip");
    await edit.dispatch("click");
    await env.dispatch("trip-form", "submit");
    assert.match(elementText(env, "trip-note"), /Trip updated/);
    assert.equal(cachedRecord(env, "trip", (record) => record.id === trip.id).fields.countryCode, "ZZ");
    assert.equal(service.store.getRecord(trip.id).fields.countryCode, "ZZ");

    // A lower-case code is not canonical; the server rejects it without
    // touching the store or consuming a pull-log sequence.
    const seqBefore = service.store.currentSeq();
    const badTrip = newRecord({
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: "Bad country", destination: "Nassau", startDate: "2026-12-21", countryCode: "bs" },
      version: 1,
      updatedAt: 5_000,
      updatedBy: parent.deviceId,
    });
    const refused = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [badTrip] },
    });
    assert.equal(refused.status, 200);
    assert.deepEqual(
      refused.json.results.map((result) => [result.status, result.reason]),
      [["rejected", "invalid_country_code"]]
    );
    assert.equal(service.store.getRecord(badTrip.id), null);
    assert.equal(service.store.currentSeq(), seqBefore);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

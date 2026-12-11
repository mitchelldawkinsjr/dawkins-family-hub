// WS3 end-to-end tests through the REAL browser entry point
// (web/travel/app.js), the REAL service worker and the REAL reference service
// over loopback HTTP.
//
// They prove: parent ticket/reservation/document entry and sync; masked
// booking references and document numbers; offline cold start with airplane
// mode showing the whole wallet with no session; explicit offline reveal for
// a ticket; expiry warnings; child read-only access with server refusals; and
// a queued offline ticket that flushes on reconnect.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allTexts,
  calendarOffset,
  createWalletEnv,
  elementText,
  enrollChild,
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
import { formatZonedTime, newRecord } from "../../web/travel/lib/core.js";

const deadFetch = async () => {
  throw new TypeError("Failed to fetch"); // exactly what a browser gets offline
};

async function bootApp(env) {
  // Prevent the module's browser auto-boot so each test controls when boot
  // runs (and can seed storage first).
  env.window.__dfhTravelBooted = true;
  const app = await import("../../web/travel/app.js");
  await app.boot();
  return app;
}

async function signInParent(env) {
  setValue(env, "passcode-input", TEST_PARENT_PASSCODE);
  await env.dispatch("passcode-form", "submit");
  assert.match(elementText(env, "session-status"), /Signed in as parent/);
}

function assertNoSecrets(env, secrets) {
  const dump = JSON.stringify([...env.storageMap.entries()]);
  for (const secret of secrets) {
    assert.ok(!dump.includes(secret), `storage must never contain ${secret}`);
  }
  assert.equal(dump.match(/"[0-9a-f]{64}"/g), null, "no 64-hex token material in local storage");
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

async function createTrip(env) {
  setValue(env, "trip-title", "Rome & Paris");
  setValue(env, "trip-destination", "Rome");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "Europe/Paris");
  setValue(env, "trip-emergency", "Meet at the hotel lobby if separated.");
  await env.dispatch("trip-form", "submit");
  assert.match(elementText(env, "trip-note"), /Trip created/);
  return env.elementRegistry.get("ticket-trip").children[0].getAttribute("value");
}

async function createTicket(env, tripId, fields = {}) {
  setValue(env, "ticket-trip", tripId);
  setValue(env, "ticket-kind", fields.kind || "flight");
  setValue(env, "ticket-title", fields.title || "AF 1234 to Rome");
  setValue(env, "ticket-provider", fields.provider || "Air France");
  setValue(env, "ticket-confirmation", fields.confirmation || "CONF-FLIGHT-7788");
  setValue(env, "ticket-passenger", fields.passenger || "Maya Dawkins");
  setValue(env, "ticket-date", fields.date || "2026-12-20");
  setValue(env, "ticket-time", fields.time || "09:15");
  setValue(env, "ticket-timezone", fields.timeZone || "Europe/Paris");
  setValue(env, "ticket-end-date", fields.endDate || "2026-12-20");
  setValue(env, "ticket-end-time", fields.endTime || "11:30");
  setValue(env, "ticket-location", fields.location || "CDG Terminal 2E");
  setValue(env, "ticket-destination", fields.destination || "FCO");
  setValue(env, "ticket-seat", fields.seat || "12A");
  setValue(env, "ticket-gate", fields.gate || "B7");
  setValue(env, "ticket-notes", fields.notes || "Boarding closes 20 minutes before departure.");
  await env.dispatch("ticket-form", "submit");
}

test("parent wallet syncs, masks references, survives an offline cold start and queues a ticket", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createWalletEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    env.install();
    const app = await bootApp(env);
    const sw = await import("../../web/travel/sw.js");
    // Precache the shell over the real server while online.
    await sw.onInstall();

    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    assert.equal(elementText(env, "enroll-error"), "");
    await signInParent(env);

    const tripId = await createTrip(env);

    await createTicket(env, tripId);
    assert.match(elementText(env, "ticket-note"), /Ticket saved/);

    // Reservation.
    setValue(env, "reservation-trip", tripId);
    setValue(env, "reservation-kind", "lodging");
    setValue(env, "reservation-title", "Hotel Lutetia");
    setValue(env, "reservation-provider", "Hotel Lutetia");
    setValue(env, "reservation-confirmation", "CONF-HOTEL-4455");
    setValue(env, "reservation-date", "2026-12-20");
    setValue(env, "reservation-time", "15:00");
    setValue(env, "reservation-timezone", "Europe/Paris");
    setValue(env, "reservation-end-date", "2026-12-24");
    setValue(env, "reservation-address", "45 Boulevard Raspail, Paris");
    setValue(env, "reservation-phone", "+33 1 49 54 46 00");
    setValue(env, "reservation-notes", "Late check-in requested.");
    await env.dispatch("reservation-form", "submit");
    assert.match(elementText(env, "reservation-note"), /Reservation saved/);

    // Three documents: valid, expiring soon, already expired.
    const passportExpiry = calendarOffset(800);
    setValue(env, "document-kind", "passport");
    setValue(env, "document-title", "Maya passport");
    setValue(env, "document-holder", "Maya Dawkins");
    setValue(env, "document-number", "P12345678");
    setValue(env, "document-country", "USA");
    setValue(env, "document-issue", "2018-05-01");
    setValue(env, "document-expiry", passportExpiry);
    setValue(env, "document-notes", "Kept in the blue travel folder.");
    await env.dispatch("document-form", "submit");
    assert.match(elementText(env, "document-note"), /Document saved/);

    setValue(env, "document-kind", "visa");
    setValue(env, "document-title", "Schengen visa");
    setValue(env, "document-holder", "Maya Dawkins");
    setValue(env, "document-number", "V87654321");
    setValue(env, "document-country", "France");
    setValue(env, "document-expiry", calendarOffset(20));
    await env.dispatch("document-form", "submit");

    setValue(env, "document-kind", "insurance");
    setValue(env, "document-title", "Travel insurance");
    setValue(env, "document-holder", "Maya Dawkins");
    setValue(env, "document-number", "INS-00042");
    setValue(env, "document-expiry", calendarOffset(-3));
    await env.dispatch("document-form", "submit");

    // Everything reached the server: trip + ticket + reservation + 3 docs.
    assert.equal(service.store.recordCount(), 6);
    const ticketRecord = cachedRecord(env, "ticket");
    const reservationRecord = cachedRecord(env, "reservation");
    const passportRecord = cachedRecord(env, "travel-document", (r) => r.fields.kind === "passport");
    assert.equal(service.store.getRecord(ticketRecord.id).fields.confirmation, "CONF-FLIGHT-7788");
    assert.equal(service.store.getRecord(reservationRecord.id).fields.kind, "lodging");

    // Parent sees every wallet detail, including the destination local time.
    const flightLabel = formatZonedTime({
      date: "2026-12-20",
      time: "09:15",
      timeZone: "Europe/Paris",
      locale: "en-US",
    });
    const rendered = allTexts(env.elementRegistry.get("trips"));
    for (const expected of [
      "Flight · AF 1234 to Rome",
      "Air France",
      "Passenger: Maya Dawkins",
      "Seat 12A",
      "Gate B7",
      "From CDG Terminal 2E",
      "To FCO",
      "Boarding closes 20 minutes before departure.",
      "Lodging · Hotel Lutetia",
      "45 Boulevard Raspail, Paris",
      "+33 1 49 54 46 00",
      "Late check-in requested.",
    ]) {
      assert.ok(renderedIncludes(rendered, expected), `wallet must render: ${expected}`);
    }
    assert.ok(rendered.some((text) => text.includes(flightLabel.label)), "ticket must show destination local time");
    assert.ok(rendered.some((text) => text.includes("UTC+01:00")), "ticket must show the UTC offset");

    const documents = allTexts(env.elementRegistry.get("documents"));
    for (const expected of ["Passport · Maya passport", "Maya Dawkins", "USA", "Visa · Schengen visa", "Insurance · Travel insurance"]) {
      assert.ok(renderedIncludes(documents, expected), `documents must render: ${expected}`);
    }
    assert.ok(renderedIncludes(documents, "Expired"), "expired document must be flagged");
    assert.ok(renderedIncludes(documents, "in 20 day(s)"), "soon-expiring document must be flagged");

    // Sensitive values are masked until explicitly revealed.
    assert.ok(!renderedIncludes(rendered, "CONF-FLIGHT-7788"), "ticket confirmation must be masked");
    assert.ok(!renderedIncludes(rendered, "CONF-HOTEL-4455"), "reservation confirmation must be masked");
    assert.ok(!renderedIncludes(documents, "P12345678"), "document number must be masked");

    const tripsNode = env.elementRegistry.get("trips");
    const documentNode = env.elementRegistry.get("documents");

    const ticketReveal = findAction(tripsNode, ticketRecord.id, "reveal");
    assert.ok(ticketReveal, "parent must be able to reveal a booking reference");
    await ticketReveal.dispatch("click");
    assert.ok(renderedIncludes(allTexts(tripsNode), "CONF-FLIGHT-7788"));
    const ticketHide = findAction(tripsNode, ticketRecord.id, "conceal");
    assert.ok(ticketHide, "revealed value must be hideable");
    await ticketHide.dispatch("click");
    assert.ok(!renderedIncludes(allTexts(tripsNode), "CONF-FLIGHT-7788"));

    const passportReveal = findAction(documentNode, passportRecord.id, "reveal");
    assert.ok(passportReveal, "parent must be able to reveal a document number");
    await passportReveal.dispatch("click");
    assert.ok(renderedIncludes(allTexts(documentNode), "P12345678"));

    // Reveal state is memory-only: the storage allowlist is unchanged.
    for (const key of env.storageMap.keys()) {
      assert.match(key, /^dfh\.travel\./, `unexpected storage key: ${key}`);
      assert.doesNotMatch(key, /reveal|secret|document-number/i, `reveal state must not be persisted: ${key}`);
    }
    assertNoSecrets(env, [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]);

    // --- offline while still signed in: the ticket queues in the outbox ------
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    await createTicket(env, tripId, {
      kind: "train",
      title: "Offline rail ticket",
      provider: "SNCF",
      confirmation: "CONF-RAIL-9911",
      passenger: "Maya Dawkins",
      date: "2026-12-21",
      time: "08:00",
      endDate: "2026-12-21",
      endTime: "10:30",
      location: "Gare de Lyon",
      destination: "Lyon Part-Dieu",
      seat: "Coach 4, 21",
      gate: "Hall 2",
      notes: "Queued while offline.",
    });
    assert.match(elementText(env, "sync-status"), /Offline/);
    const outbox = JSON.parse(env.storageMap.get("dfh.travel.outbox.v1"));
    assert.equal(outbox.length, 1);
    const queuedId = outbox[0].record.id;
    assert.equal(service.store.getRecord(queuedId), null, "offline ticket must not reach the server yet");
    assert.ok(renderedIncludes(allTexts(tripsNode), "Offline rail ticket"));
    assert.equal(env.elementRegistry.get("stale-note").hidden, false);

    // --- airplane mode + app restart: full wallet from the local cache ------
    await app.boot();
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("wallet-forms").hidden, true);
    assert.equal(env.elementRegistry.get("documents-section").hidden, false);
    assert.equal(env.elementRegistry.get("documents-mode").hidden, false);
    assert.match(elementText(env, "documents-mode"), /Read-only/);

    const offlineTrips = allTexts(env.elementRegistry.get("trips"));
    for (const expected of [
      "Flight · AF 1234 to Rome",
      "Seat 12A",
      "Gate B7",
      "Lodging · Hotel Lutetia",
      "45 Boulevard Raspail, Paris",
      "Offline rail ticket",
      "SNCF",
    ]) {
      assert.ok(renderedIncludes(offlineTrips, expected), `cached wallet must survive restart: ${expected}`);
    }
    const offlineDocuments = allTexts(env.elementRegistry.get("documents"));
    for (const expected of ["Maya passport", "Schengen visa", "Travel insurance"]) {
      assert.ok(renderedIncludes(offlineDocuments, expected), `cached document must survive restart: ${expected}`);
    }

    // Masked again after the relaunch, and no edit/delete controls.
    assert.ok(!renderedIncludes(offlineTrips, "CONF-FLIGHT-7788"));
    assert.ok(!renderedIncludes(offlineDocuments, "P12345678"));
    assert.equal(countActions(env.elementRegistry.get("trips"), "edit"), 0);
    assert.equal(countActions(env.elementRegistry.get("trips"), "delete"), 0);
    assert.equal(countActions(env.elementRegistry.get("documents"), "edit"), 0);

    // A booking reference stays usable offline with one explicit tap.
    const offlineTicket = cachedRecord(env, "ticket", (r) => r.fields.title === "AF 1234 to Rome");
    const offlineReveal = findAction(env.elementRegistry.get("trips"), offlineTicket.id, "reveal");
    assert.ok(offlineReveal, "offline ticket reference must be revealable with a tap");
    await offlineReveal.dispatch("click");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "CONF-FLIGHT-7788"));

    // A document number needs a parent session, so it is not revealable here.
    const offlineDocumentsNode = env.elementRegistry.get("documents");
    assert.equal(findAction(offlineDocumentsNode, passportRecord.id, "reveal"), null);
    assert.ok(renderedIncludes(allTexts(offlineDocumentsNode), "parent sign-in is required"));

    // The service worker still serves the new shell with no network, and the
    // wallet code/styles are in the precache (not an API response).
    let offlineShell = null;
    await sw.onFetch({
      request: { url: `${origin}/`, method: "GET", mode: "navigate" },
      respondWith: (promise) => {
        offlineShell = promise;
      },
    });
    const shell = await offlineShell;
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /Travel documents/);
    const cachedApp = await env.caches.match(origin + "/app.js");
    assert.ok(cachedApp, "app.js must be precached");
    assert.match(await cachedApp.text(), /travel-document/);
    const cachedStyles = await env.caches.match(origin + "/styles.css");
    assert.ok(cachedStyles, "styles.css must be precached");
    assert.match(await cachedStyles.text(), /\.ticket/);
    for (const [, store] of env.cacheStores) {
      for (const [href] of store) {
        assert.ok(!href.includes("/api/"), `SW cache must never contain API responses: ${href}`);
      }
    }

    // --- back online: sign in, the queued ticket flushes ---------------------
    env.setFetch(liveFetch);
    env.window.navigator.onLine = true;
    await signInParent(env);

    const synced = service.store.getRecord(queuedId);
    assert.ok(synced, "queued offline ticket must reach the server");
    assert.equal(synced.fields.title, "Offline rail ticket");
    assert.equal(synced.fields.confirmation, "CONF-RAIL-9911");
    assert.equal(JSON.parse(env.storageMap.get("dfh.travel.outbox.v1")).length, 0, "outbox drained");
    assert.equal(env.elementRegistry.get("stale-note").hidden, true, "stale banner clears after sync");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "Offline rail ticket"));
    assert.equal(service.store.recordCount(), 7);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a child device sees the wallet read-only and every wallet mutation is refused", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createWalletEnv({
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
        title: "Beach Week",
        destination: "Gulf Shores",
        startDate: "2026-06-01",
        timeZone: "America/Chicago",
        emergencyInstructions: "Meet at the lifeguard stand.",
        notes: "",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const ticket = newRecord({
      type: "ticket",
      id: crypto.randomUUID(),
      fields: {
        tripId,
        kind: "flight",
        title: "WN 202 to Pensacola",
        provider: "Southwest",
        confirmation: "KID-CAN-READ-7788",
        passenger: "Maya Dawkins",
        date: "2026-06-01",
        time: "10:00",
        timeZone: "America/Chicago",
        endDate: "2026-06-01",
        endTime: "12:10",
        location: "DAL Love Field",
        destination: "PNS",
        seat: "14C",
        gate: "A3",
        notes: "",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const reservation = newRecord({
      type: "reservation",
      id: crypto.randomUUID(),
      fields: {
        tripId,
        kind: "lodging",
        title: "The Beach House",
        provider: "Gulf Rentals",
        confirmation: "KID-RES-1234",
        date: "2026-06-01",
        time: "16:00",
        timeZone: "America/Chicago",
        endDate: "2026-06-08",
        address: "12 Dune Road",
        phone: "555-0100",
        notes: "",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const document = newRecord({
      type: "travel-document",
      id: crypto.randomUUID(),
      fields: {
        kind: "passport",
        title: "Maya passport",
        holder: "Maya Dawkins",
        number: "KID-DOC-4455",
        issuingCountry: "USA",
        issueDate: "2020-01-01",
        expiryDate: "2030-01-01",
        notes: "",
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const seeded = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip, ticket, reservation, document] },
    });
    assert.deepEqual(seeded.json.results.map((result) => result.status), ["applied", "applied", "applied", "applied"]);

    const child = await enrollChild(origin, parent.token, TEST_KID_PASSCODE);
    assert.equal(child.role, "child");

    env.install();
    // This device is the child tablet: seed the non-secret device id before boot.
    env.storageMap.set("dfh.travel.device.v1", JSON.stringify(child.deviceId));
    await bootApp(env);

    setValue(env, "passcode-input", TEST_KID_PASSCODE);
    await env.dispatch("passcode-form", "submit");
    assert.match(elementText(env, "session-status"), /Signed in as child/);

    const rendered = allTexts(env.elementRegistry.get("trips"));
    for (const expected of ["WN 202 to Pensacola", "14C", "A3", "Lodging · The Beach House", "12 Dune Road"]) {
      assert.ok(renderedIncludes(rendered, expected), `child wallet must render: ${expected}`);
    }
    const documents = allTexts(env.elementRegistry.get("documents"));
    assert.ok(renderedIncludes(documents, "Maya passport"));
    assert.ok(!renderedIncludes(documents, "KID-DOC-4455"), "document number stays masked for a child");
    assert.equal(env.elementRegistry.get("wallet-forms").hidden, true);
    assert.match(elementText(env, "documents-mode"), /Read-only/);
    assert.equal(countActions(env.elementRegistry.get("trips"), "edit"), 0);
    assert.equal(countActions(env.elementRegistry.get("trips"), "delete"), 0);
    assert.equal(findAction(env.elementRegistry.get("documents"), document.id, "reveal"), null);

    // The UI hiding is not the trust boundary: a real child push is refused,
    // even with substituted authorship, and leaves store/cursor untouched.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const forgedTicket = { ...ticket, id: crypto.randomUUID(), updatedBy: parent.deviceId, updatedAt: 2_000 };
    const tombstone = { ...ticket, version: 2, updatedAt: 3_000, deleted: true };
    const newDocument = { ...document, id: crypto.randomUUID(), updatedAt: 4_000 };

    const refused = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: child.token,
      body: { changes: [forgedTicket, tombstone, newDocument] },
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
      body: { changes: [forgedTicket] },
    });
    assert.equal(noToken.status, 401);

    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);
    assert.equal(service.store.getRecord(forgedTicket.id), null);
    assert.equal(service.store.getRecord(newDocument.id), null);
    assert.equal(service.store.getRecord(ticket.id).deleted, false);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

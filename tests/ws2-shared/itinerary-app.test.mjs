// WS2 end-to-end tests through the REAL browser entry point
// (web/travel/app.js) against the REAL reference service over loopback HTTP.
// They prove: parent editing, child read-only schedule, offline cold start
// after leaving the LAN, reconnect edit sync, stale-state clearing, last-synced
// display, and DST/time-zone rendering.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allTexts,
  createItineraryEnv,
  elementText,
  enrollChild,
  findAllByText,
  findAction,
  findNodes,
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

function assertNoSecrets(env, secrets) {
  const dump = JSON.stringify([...env.storageMap.entries()]);
  for (const secret of secrets) {
    assert.ok(!dump.includes(secret), `storage must never contain ${secret}`);
  }
  assert.equal(dump.match(/"[0-9a-f]{64}"/g), null, "no 64-hex token material in local storage");
}

function renderedIncludes(rendered, expected) {
  return rendered.some((text) => text.includes(expected));
}

function tripIdFrom(env, selectId = "day-trip") {
  const option = env.elementRegistry.get(selectId).children[0];
  assert.ok(option, `${selectId} must have a trip option`);
  return option.getAttribute("value");
}

async function signInParent(env) {
  setValue(env, "passcode-input", TEST_PARENT_PASSCODE);
  await env.dispatch("passcode-form", "submit");
  assert.match(elementText(env, "session-status"), /Signed in as parent/);
}

test("parent itinerary syncs, renders local times, survives an offline cold start and queues edits", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createItineraryEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    env.install();
    const app = await bootApp(env);

    // Enroll and sign in through the real forms.
    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    assert.equal(elementText(env, "enroll-error"), "");
    await signInParent(env);

    // Trip with a local zone and emergency meeting instructions.
    setValue(env, "trip-title", "Alaska Adventure");
    setValue(env, "trip-destination", "Anchorage");
    setValue(env, "trip-start", "2026-07-04");
    setValue(env, "trip-timezone", "America/Anchorage");
    setValue(env, "trip-emergency", "If separated, meet at the hotel lobby.");
    await env.dispatch("trip-form", "submit");
    assert.match(elementText(env, "trip-note"), /Trip created/);
    const tripId = tripIdFrom(env);

    setValue(env, "day-trip", tripId);
    setValue(env, "day-date", "2026-07-04");
    setValue(env, "day-timezone", "America/Anchorage");
    setValue(env, "day-title", "Arrival day");
    setValue(env, "day-notes", "Late dinner at the lodge");
    await env.dispatch("day-form", "submit");
    assert.match(elementText(env, "day-note"), /Day saved/);

    setValue(env, "activity-trip", tripId);
    setValue(env, "activity-date", "2026-07-04");
    setValue(env, "activity-timezone", "America/Anchorage");
    setValue(env, "activity-title", "Glacier cruise");
    setValue(env, "activity-start", "09:00");
    setValue(env, "activity-end", "12:00");
    setValue(env, "activity-location", "Seward dock");
    setValue(env, "activity-address", "1 Harbor Rd");
    setValue(env, "activity-notes", "Bring layers");
    await env.dispatch("activity-form", "submit");
    assert.match(elementText(env, "activity-note"), /Activity saved/);

    setValue(env, "meeting-trip", tripId);
    setValue(env, "meeting-label", "Emergency assembly");
    setValue(env, "meeting-date", "2026-07-04");
    setValue(env, "meeting-time", "10:00");
    setValue(env, "meeting-timezone", "America/Anchorage");
    setValue(env, "meeting-address", "Hotel lobby");
    setValue(env, "meeting-instructions", "Wait by the front desk.");
    env.elementRegistry.get("meeting-emergency").checked = true;
    await env.dispatch("meeting-form", "submit");
    assert.match(elementText(env, "meeting-note"), /Meeting point saved/);

    // Everything reached the server with the intended fields.
    assert.equal(service.store.recordCount(), 4);
    const storedTrip = service.store.getRecord(tripId);
    assert.equal(storedTrip.fields.timeZone, "America/Anchorage");
    assert.equal(storedTrip.fields.emergencyInstructions, "If separated, meet at the hotel lobby.");

    // Parent sees editable itinerary controls and the local-time rendering.
    const cruiseLabel = formatZonedTime({
      date: "2026-07-04",
      time: "09:00",
      timeZone: "America/Anchorage",
      locale: "en-US",
    });
    const rendered = allTexts(env.elementRegistry.get("trips"));
    for (const expected of [
      "Alaska Adventure",
      "Local time zone: America/Anchorage",
      "Emergency meeting instructions: If separated, meet at the hotel lobby.",
      "Arrival day",
      "Glacier cruise",
      "Seward dock",
      "1 Harbor Rd",
      "Emergency assembly",
      "Hotel lobby",
      "Wait by the front desk.",
    ]) {
      assert.ok(renderedIncludes(rendered, expected), `schedule must render: ${expected}`);
    }
    assert.ok(rendered.some((text) => text.includes(cruiseLabel.label)), "activity must show destination local time");
    assert.ok(rendered.some((text) => text.includes("UTC-08:00")), "activity must show the UTC offset");

    assert.match(elementText(env, "last-synced"), /Last synced/);
    assert.equal(env.elementRegistry.get("stale-note").hidden, true);
    assert.equal(env.elementRegistry.get("itinerary-forms").hidden, false);
    assert.equal(env.elementRegistry.get("schedule-mode").hidden, true);
    assert.ok(findAllByText(env.elementRegistry.get("trips"), "Edit").length > 0);
    assertNoSecrets(env, [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]);

    // --- offline while still signed in: the edit queues in the outbox ------
    env.setFetch(deadFetch);
    env.window.navigator.onLine = false;
    setValue(env, "activity-trip", tripId);
    setValue(env, "activity-date", "2026-07-04");
    setValue(env, "activity-title", "Offline sunset walk");
    setValue(env, "activity-start", "20:00");
    setValue(env, "activity-location", "Coastal trail");
    await env.dispatch("activity-form", "submit");
    assert.match(elementText(env, "sync-status"), /Offline/);
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "Offline sunset walk"));

    const outbox = JSON.parse(env.storageMap.get("dfh.travel.outbox.v1"));
    assert.equal(outbox.length, 1);
    const offlineId = outbox[0].record.id;
    assert.equal(service.store.getRecord(offlineId), null, "offline edit must not reach the server yet");
    assert.equal(env.elementRegistry.get("stale-note").hidden, false);
    assert.match(elementText(env, "stale-note"), /unsynced change/);

    // --- airplane mode + app restart: cached schedule only -----------------
    await app.boot();
    const offlineRender = allTexts(env.elementRegistry.get("trips"));
    for (const expected of ["Alaska Adventure", "Glacier cruise", "Offline sunset walk", "Emergency assembly"]) {
      assert.ok(renderedIncludes(offlineRender, expected), `cached schedule must survive restart: ${expected}`);
    }
    assert.match(elementText(env, "session-status"), /Not signed in/);
    assert.equal(env.elementRegistry.get("itinerary-forms").hidden, true);
    assert.equal(env.elementRegistry.get("trip-form").hidden, true);
    assert.equal(env.elementRegistry.get("schedule-mode").hidden, false);
    assert.match(elementText(env, "schedule-mode"), /Read-only/);
    assert.equal(findAllByText(env.elementRegistry.get("trips"), "Edit").length, 0);
    assert.equal(findAllByText(env.elementRegistry.get("trips"), "Delete").length, 0);
    assert.equal(env.elementRegistry.get("stale-note").hidden, false);
    assert.match(elementText(env, "stale-note"), /Offline|unsynced|saved data/);
    assertNoSecrets(env, [TEST_PARENT_PASSCODE, TEST_BOOTSTRAP_CODE]);

    // --- back online: sign in, outbox flushes, stale marker clears ---------
    env.setFetch(liveFetch);
    env.window.navigator.onLine = true;
    await signInParent(env);

    assert.notEqual(service.store.getRecord(offlineId), null, "queued offline edit must sync on reconnect");
    assert.equal(service.store.getRecord(offlineId).fields.title, "Offline sunset walk");
    assert.equal(JSON.parse(env.storageMap.get("dfh.travel.outbox.v1")).length, 0, "outbox drained");
    assert.ok(renderedIncludes(allTexts(env.elementRegistry.get("trips")), "Offline sunset walk"));
    assert.equal(env.elementRegistry.get("stale-note").hidden, true, "stale banner clears after sync");
    assert.match(elementText(env, "last-synced"), /Last synced/);
    assert.equal(env.elementRegistry.get("itinerary-forms").hidden, false);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a child device gets the saved schedule but no edit controls and the server refuses mutations", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createItineraryEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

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
    const day = newRecord({
      type: "itinerary-day",
      id: crypto.randomUUID(),
      fields: { tripId, date: "2026-06-01", timeZone: "America/Chicago", title: "Beach day", notes: "" },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    const activity = newRecord({
      type: "itinerary-activity",
      id: crypto.randomUUID(),
      fields: {
        tripId,
        date: "2026-06-01",
        timeZone: "America/Chicago",
        title: "Sandcastle contest",
        startTime: "10:00",
        endTime: "11:30",
        location: "Pavilion",
        address: "101 Beach Blvd",
        notes: "",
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
        label: "Emergency assembly",
        date: "2026-06-01",
        time: "12:00",
        timeZone: "America/Chicago",
        address: "Lifeguard stand",
        instructions: "Stay together.",
        emergency: true,
      },
      version: 1,
      updatedAt: 1_000,
      updatedBy: parent.deviceId,
    });
    await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip, day, activity, meeting] },
    });
    assert.equal(service.store.recordCount(), 4);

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
    for (const expected of ["Beach Week", "Sandcastle contest", "Emergency assembly", "101 Beach Blvd"]) {
      assert.ok(renderedIncludes(rendered, expected), `child schedule must render: ${expected}`);
    }
    assert.equal(env.elementRegistry.get("itinerary-forms").hidden, true);
    assert.equal(env.elementRegistry.get("trip-form").hidden, true);
    assert.match(elementText(env, "schedule-mode"), /Read-only/);
    assert.equal(findAllByText(env.elementRegistry.get("trips"), "Edit").length, 0);
    assert.equal(findAllByText(env.elementRegistry.get("trips"), "Delete").length, 0);

    // The UI hiding is not the trust boundary: a real child push is refused
    // and leaves the store and cursor untouched.
    const seqBefore = service.store.currentSeq();
    const countBefore = service.store.recordCount();
    const attempted = newRecord({
      type: "itinerary-activity",
      id: crypto.randomUUID(),
      fields: {
        tripId,
        date: "2026-06-02",
        timeZone: "America/Chicago",
        title: "Child-added activity",
        startTime: "09:00",
        endTime: "10:00",
        location: "",
        address: "",
        notes: "",
      },
      version: 1,
      updatedAt: 2_000,
      updatedBy: child.deviceId,
    });
    const res = await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: child.token,
      body: { changes: [attempted] },
    });
    assert.deepEqual([res.json.results[0].status, res.json.results[0].reason], ["rejected", "role_forbidden"]);
    assert.equal(service.store.getRecord(attempted.id), null);
    assert.equal(service.store.currentSeq(), seqBefore);
    assert.equal(service.store.recordCount(), countBefore);

    assertNoSecrets(env, [TEST_KID_PASSCODE, TEST_BOOTSTRAP_CODE]);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("an old last-synced marker shows stale state and a successful sync clears it", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createItineraryEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    env.install();
    const app = await bootApp(env);
    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    await signInParent(env);
    setValue(env, "trip-title", "Stale Check");
    setValue(env, "trip-start", "2026-07-04");
    await env.dispatch("trip-form", "submit");
    assert.equal(env.elementRegistry.get("stale-note").hidden, true);

    // Age the freshness marker, then relaunch. No session survives restart.
    env.storageMap.set("dfh.travel.lastsync.v1", JSON.stringify(Date.now() - 60 * 60 * 1000));
    await app.boot();
    assert.equal(env.elementRegistry.get("stale-note").hidden, false);
    assert.match(elementText(env, "stale-note"), /saved data|sync to refresh/);
    assert.match(elementText(env, "last-synced"), /Last synced/);

    await signInParent(env);
    assert.equal(env.elementRegistry.get("stale-note").hidden, true);
    assert.match(elementText(env, "last-synced"), /Last synced/);
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("a parent edits an activity and deletes it with a synced tombstone", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const liveFetch = (input, init) => realFetch(input, init);
  const env = createItineraryEnv({ fetchImpl: liveFetch, baseUrl: origin, online: true });

  try {
    env.install();
    await bootApp(env);
    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    await signInParent(env);

    setValue(env, "trip-title", "Edit Test");
    setValue(env, "trip-timezone", "America/Anchorage");
    await env.dispatch("trip-form", "submit");
    const tripId = tripIdFrom(env);

    // Parent edits the trip itself (local zone + emergency instructions).
    const tripEdit = findAction(env.elementRegistry.get("trips"), tripId, "edit");
    assert.ok(tripEdit, "parent must get a trip Edit control");
    await tripEdit.dispatch("click");
    assert.equal(env.elementRegistry.get("trip-title").value, "Edit Test");
    setValue(env, "trip-timezone", "America/New_York");
    setValue(env, "trip-emergency", "Meet by the flagpole.");
    await env.dispatch("trip-form", "submit");
    const updatedTrip = service.store.getRecord(tripId);
    assert.equal(updatedTrip.fields.timeZone, "America/New_York");
    assert.equal(updatedTrip.fields.emergencyInstructions, "Meet by the flagpole.");
    assert.equal(updatedTrip.version, 2);

    // Parent edits a day.
    setValue(env, "day-trip", tripId);
    setValue(env, "day-date", "2026-07-04");
    setValue(env, "day-title", "Arrival day");
    await env.dispatch("day-form", "submit");
    const recordsAfterDay = JSON.parse(env.storageMap.get("dfh.travel.records.v1"));
    const dayRecord = Object.values(recordsAfterDay).find((candidate) => candidate.type === "itinerary-day");
    assert.ok(dayRecord, "day must be cached locally");
    const dayEdit = findAction(env.elementRegistry.get("trips"), dayRecord.id, "edit");
    assert.ok(dayEdit, "parent must get a day Edit control");
    await dayEdit.dispatch("click");
    setValue(env, "day-title", "Arrival afternoon");
    await env.dispatch("day-form", "submit");
    assert.equal(service.store.getRecord(dayRecord.id).fields.title, "Arrival afternoon");
    assert.equal(service.store.getRecord(dayRecord.id).version, 2);

    // Parent edits an activity, then tombstones it.
    setValue(env, "activity-trip", tripId);
    setValue(env, "activity-date", "2026-07-04");
    setValue(env, "activity-title", "Glacier cruise");
    setValue(env, "activity-start", "09:00");
    await env.dispatch("activity-form", "submit");
    assert.match(elementText(env, "activity-note"), /Activity saved/);

    const records = JSON.parse(env.storageMap.get("dfh.travel.records.v1"));
    const original = Object.values(records).find(
      (candidate) => candidate.type === "itinerary-activity" && candidate.fields.title === "Glacier cruise"
    );
    assert.ok(original, "activity must be cached locally");

    const editButton = findAction(env.elementRegistry.get("trips"), original.id, "edit");
    assert.ok(editButton, "parent must get an activity Edit control");
    await editButton.dispatch("click");
    assert.equal(env.elementRegistry.get("activity-title").value, "Glacier cruise");

    setValue(env, "activity-title", "Harbor tour");
    await env.dispatch("activity-form", "submit");
    assert.match(elementText(env, "activity-note"), /Activity updated/);

    const updated = service.store.getRecord(original.id);
    assert.equal(updated.fields.title, "Harbor tour");
    assert.equal(updated.version, original.version + 1);
    let texts = allTexts(env.elementRegistry.get("trips"));
    assert.ok(renderedIncludes(texts, "Harbor tour"));
    assert.ok(!renderedIncludes(texts, "Glacier cruise"));

    const deleteButton = findAction(env.elementRegistry.get("trips"), original.id, "delete");
    assert.ok(deleteButton, "parent must get a Delete control");
    await deleteButton.dispatch("click");

    const tombstone = service.store.getRecord(original.id);
    assert.equal(tombstone.deleted, true);
    assert.equal(tombstone.version, updated.version + 1);
    texts = allTexts(env.elementRegistry.get("trips"));
    assert.ok(!renderedIncludes(texts, "Harbor tour"), "tombstoned activity must disappear");
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

test("DST gap and overlap warnings render in the itinerary, not a silently shifted time", async () => {
  const { service, origin } = await startTravelServer();
  const realFetch = globalThis.fetch;
  const env = createItineraryEnv({
    fetchImpl: (input, init) => realFetch(input, init),
    baseUrl: origin,
    online: true,
  });

  try {
    env.install();
    await bootApp(env);
    setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
    setValue(env, "device-name", "Parent Phone");
    await env.dispatch("enroll-form", "submit");
    await signInParent(env);

    setValue(env, "trip-title", "New York Weekend");
    setValue(env, "trip-start", "2026-03-07");
    setValue(env, "trip-timezone", "America/New_York");
    await env.dispatch("trip-form", "submit");
    const tripId = tripIdFrom(env);

    // Spring-forward gap.
    setValue(env, "activity-trip", tripId);
    setValue(env, "activity-date", "2026-03-08");
    setValue(env, "activity-title", "Impossible early tour");
    setValue(env, "activity-start", "02:30");
    await env.dispatch("activity-form", "submit");

    // Fall-back overlap.
    setValue(env, "activity-trip", tripId);
    setValue(env, "activity-date", "2026-11-01");
    setValue(env, "activity-timezone", "America/New_York");
    setValue(env, "activity-title", "Ambiguous late tour");
    setValue(env, "activity-start", "01:30");
    await env.dispatch("activity-form", "submit");

    const rendered = allTexts(env.elementRegistry.get("trips"));
    assert.ok(
      rendered.some((text) => text.includes("does not exist") && text.includes("spring forward")),
      "DST gap must be stated in the schedule"
    );
    assert.ok(
      rendered.some((text) => text.includes("ambiguous") && text.includes("clocks fall back")),
      "DST overlap must be stated in the schedule"
    );
  } finally {
    env.uninstall();
    globalThis.fetch = realFetch;
    await stopTravelServer(service);
  }
});

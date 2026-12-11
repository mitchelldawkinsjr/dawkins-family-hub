// WS2 shared-model tests: itinerary schema, parent/child policy, and the
// wall-clock + IANA time-zone resolver used by both the browser and the
// reference service (including DST gaps/overlaps and device-zone independence).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  RECORD_TYPES,
  RecordError,
  authorizeMutation,
  formatDateLabel,
  formatUtcOffset,
  formatZonedTime,
  isValidCalendarDate,
  isValidTimeZone,
  newRecord,
  resolveZonedWallTime,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

const TRIP_ID = "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11";

function record(type, fields, overrides = {}) {
  return newRecord({
    type,
    id: crypto.randomUUID(),
    fields,
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...overrides,
  });
}

function day(overrides = {}) {
  return record("itinerary-day", {
    tripId: TRIP_ID,
    date: "2026-07-04",
    timeZone: "America/New_York",
    title: "Arrival",
    notes: "",
    ...overrides,
  });
}

function activity(overrides = {}) {
  return record("itinerary-activity", {
    tripId: TRIP_ID,
    date: "2026-07-04",
    timeZone: "America/New_York",
    title: "Fireworks",
    startTime: "19:30",
    endTime: "21:00",
    location: "Riverfront Park",
    address: "1 Main St",
    notes: "",
    ...overrides,
  });
}

function meeting(overrides = {}) {
  return record("meeting-point", {
    tripId: TRIP_ID,
    label: "Cabin front door",
    date: "2026-07-04",
    time: "10:00",
    timeZone: "America/New_York",
    address: "42 Ridge Rd",
    instructions: "If separated, wait here.",
    emergency: true,
    ...overrides,
  });
}

function reasonOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof RecordError, `expected RecordError, got ${err}`);
    return err.reason;
  }
  return null;
}

test("itinerary record types are registered and validate", () => {
  for (const type of ["itinerary-day", "itinerary-activity", "meeting-point"]) {
    assert.ok(RECORD_TYPES.includes(type), `${type} must be a shared record type`);
  }
  validateEnvelope(day());
  validateEnvelope(activity());
  validateEnvelope(meeting());

  const trip = record("trip", {
    title: "Alaska",
    destination: "Anchorage",
    startDate: "2026-07-04",
    timeZone: "America/Anchorage",
    emergencyInstructions: "Meet at the hotel lobby.",
    notes: "",
  });
  validateEnvelope(trip);
});

test("itinerary validation rejects bad dates, times, zones and missing fields", () => {
  assert.equal(reasonOf(() => validateEnvelope(day({ date: "2026-02-30" }))), "invalid_date");
  assert.equal(reasonOf(() => validateEnvelope(day({ date: "" }))), "invalid_date");
  assert.equal(reasonOf(() => validateEnvelope(day({ timeZone: "Mars/Olympus" }))), "invalid_time_zone");
  assert.equal(reasonOf(() => validateEnvelope(day({ timeZone: "+05:30" }))), "invalid_time_zone");

  assert.equal(reasonOf(() => validateEnvelope(activity({ startTime: "24:00" }))), "invalid_time");
  assert.equal(reasonOf(() => validateEnvelope(activity({ startTime: "9:30" }))), "invalid_time");
  assert.equal(
    reasonOf(() => validateEnvelope(activity({ startTime: "21:00", endTime: "19:30" }))),
    "invalid_fields"
  );
  assert.equal(reasonOf(() => validateEnvelope(activity({ title: "" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(activity({ tripId: "not-a-trip" }))), "invalid_fields");

  assert.equal(reasonOf(() => validateEnvelope(meeting({ label: "" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(meeting({ emergency: "yes" }))), "invalid_fields");
  assert.equal(reasonOf(() => validateEnvelope(meeting({ date: "2026-11-31" }))), "invalid_date");
  assert.equal(reasonOf(() => validateEnvelope(meeting({ time: "12:60" }))), "invalid_time");

  const badTrip = record("trip", { title: "Trip", timeZone: "Nowhere/Zone", notes: "" });
  assert.equal(reasonOf(() => validateEnvelope(badTrip)), "invalid_time_zone");

  const tooLong = record("trip", {
    title: "Trip",
    emergencyInstructions: "x".repeat(2001),
    notes: "",
  });
  assert.equal(reasonOf(() => validateEnvelope(tooLong)), "invalid_fields");
});

test("parent/child policy: itinerary is parent-writable and child read-only", () => {
  for (const rec of [day(), activity(), meeting()]) {
    assert.deepEqual(authorizeMutation(rec, "parent", null), { ok: true });
    assert.equal(authorizeMutation(rec, "child", null).reason, "role_forbidden");
    assert.equal(authorizeMutation(rec, "child", { updatedBy: "d_child" }).reason, "role_forbidden");
    assert.equal(authorizeMutation({ ...rec, deleted: true }, "child", null).reason, "role_forbidden");
  }

  // Existing child capabilities are untouched.
  const entry = record("journal-entry", { tripId: TRIP_ID, text: "my note", at: 1 }, { updatedBy: "d_child" });
  assert.deepEqual(authorizeMutation(entry, "child", null), { ok: true });
});

test("calendar and zone validation is strict and rejects raw UTC offsets", () => {
  assert.equal(isValidCalendarDate("2028-02-29"), true);
  assert.equal(isValidCalendarDate("2026-02-29"), false);
  assert.equal(isValidCalendarDate("2026-04-31"), false);
  assert.equal(isValidCalendarDate("2026-7-04"), false);

  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  assert.equal(isValidTimeZone("Australia/Lord_Howe"), true);
  assert.equal(isValidTimeZone("Mars/Olympus"), false);
  assert.equal(isValidTimeZone("+05:30"), false);
  assert.equal(isValidTimeZone(""), false);
  assert.equal(isValidTimeZone("A".repeat(100)), false);
});

test("DST: summer and winter offsets are resolved in the destination zone", () => {
  const summer = resolveZonedWallTime({ date: "2026-07-04", time: "19:30", timeZone: "America/New_York" });
  assert.equal(summer.status, "unique");
  assert.equal(summer.offsetMinutes, -240);
  assert.equal(formatUtcOffset(summer.offsetMinutes), "UTC-04:00");
  const summerLabel = formatZonedTime({ date: "2026-07-04", time: "19:30", timeZone: "America/New_York" });
  assert.match(summerLabel.label, /7:30 PM/);
  assert.match(summerLabel.label, /EDT/);
  assert.equal(summerLabel.offsetLabel, "UTC-04:00");

  const winter = resolveZonedWallTime({ date: "2026-01-15", time: "19:30", timeZone: "America/New_York" });
  assert.equal(winter.offsetMinutes, -300);
  assert.match(
    formatZonedTime({ date: "2026-01-15", time: "19:30", timeZone: "America/New_York" }).label,
    /7:30 PM EST/
  );

  // Same wall clock, different zones -> different offsets/instants.
  const london = resolveZonedWallTime({ date: "2026-07-04", time: "19:30", timeZone: "Europe/London" });
  assert.equal(london.offsetMinutes, 60);
  assert.notEqual(london.instant, summer.instant);

  // Half-hour and quarter-hour zones.
  assert.equal(
    resolveZonedWallTime({ date: "2026-07-04", time: "19:30", timeZone: "Asia/Kathmandu" }).offsetMinutes,
    345
  );
  assert.equal(
    resolveZonedWallTime({ date: "2026-01-15", time: "19:30", timeZone: "Australia/Lord_Howe" }).offsetMinutes,
    660
  );
  assert.equal(
    resolveZonedWallTime({ date: "2026-07-15", time: "19:30", timeZone: "Australia/Lord_Howe" }).offsetMinutes,
    630
  );
});

test("DST spring-forward gap and fall-back overlap are explicit", () => {
  const gap = formatZonedTime({ date: "2026-03-08", time: "02:30", timeZone: "America/New_York" });
  assert.equal(gap.status, "nonexistent");
  assert.equal(gap.instant, null);
  assert.match(gap.label, /does not exist/);
  assert.match(gap.label, /spring forward/);

  const overlap = resolveZonedWallTime({ date: "2026-11-01", time: "01:30", timeZone: "America/New_York" });
  assert.equal(overlap.status, "ambiguous");
  assert.equal(overlap.offsetMinutes, -240); // earlier occurrence: still EDT
  assert.equal(overlap.alternates.length, 1);
  assert.equal(overlap.alternates[0].offsetMinutes, -300); // later occurrence: EST
  assert.ok(overlap.alternates[0].instant > overlap.instant);
  assert.match(
    formatZonedTime({ date: "2026-11-01", time: "01:30", timeZone: "America/New_York" }).label,
    /ambiguous/
  );

  // The hour before/after each transition is unambiguous.
  assert.equal(
    resolveZonedWallTime({ date: "2026-03-08", time: "01:30", timeZone: "America/New_York" }).offsetMinutes,
    -300
  );
  assert.equal(
    resolveZonedWallTime({ date: "2026-03-08", time: "03:30", timeZone: "America/New_York" }).offsetMinutes,
    -240
  );
});

test("displayed local time does not depend on the device's own TZ", () => {
  // Run the same pure formatter in fresh Node processes with different host
  // time zones. The destination wall clock must be identical in every one.
  const coreUrl = new URL("../../web/travel/lib/core.js", import.meta.url).href;
  const script = `
    import { formatZonedTime } from ${JSON.stringify(coreUrl)};
    const result = formatZonedTime({
      date: "2026-07-04",
      time: "19:30",
      timeZone: "America/New_York",
      locale: "en-US",
    });
    console.log(JSON.stringify({ label: result.label, offset: result.offsetMinutes, status: result.status }));
  `;

  function runIn(zone) {
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ: zone },
      encoding: "utf-8",
    });
    return JSON.parse(stdout.trim().split("\n").pop());
  }

  const utc = runIn("UTC");
  const tokyo = runIn("Asia/Tokyo");
  const losAngeles = runIn("America/Los_Angeles");
  assert.deepEqual(tokyo, utc);
  assert.deepEqual(losAngeles, utc);
  assert.equal(utc.offset, -240);
  assert.match(utc.label, /7:30 PM EDT/);
});

test("date labels are date-only and never shift across a zone boundary", () => {
  assert.equal(formatDateLabel("2026-07-04", { locale: "en-US" }), "Saturday, July 4, 2026");
  assert.equal(formatDateLabel("2027-01-01", { locale: "en-US" }), "Friday, January 1, 2027");
  assert.throws(() => formatDateLabel("2026-02-30"), (err) => err.reason === "invalid_date");
});

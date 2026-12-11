// Manual runnable demo for WS2. It drives the real browser entry point
// against the real reference service on loopback, prints the rendered
// itinerary, then prints the DST edge cases. Nothing is deployed and no
// credential is committed: the helper passcodes are synthetic test values.

import {
  allTexts,
  createItineraryEnv,
  elementText,
  setValue,
} from "./helpers/env.mjs";
import {
  TEST_BOOTSTRAP_CODE,
  TEST_PARENT_PASSCODE,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";
import { formatZonedTime } from "../../web/travel/lib/core.js";

const realFetch = globalThis.fetch;
const { service, origin } = await startTravelServer();
const env = createItineraryEnv({
  fetchImpl: (input, init) => realFetch(input, init),
  baseUrl: origin,
  online: true,
});

try {
  env.install();
  env.window.__dfhTravelBooted = true;
  const app = await import("../../web/travel/app.js");
  await app.boot();

  setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
  setValue(env, "device-name", "Demo Parent Phone");
  await env.dispatch("enroll-form", "submit");
  setValue(env, "passcode-input", TEST_PARENT_PASSCODE);
  await env.dispatch("passcode-form", "submit");

  setValue(env, "trip-title", "Alaska Adventure");
  setValue(env, "trip-destination", "Anchorage");
  setValue(env, "trip-start", "2026-07-04");
  setValue(env, "trip-timezone", "America/Anchorage");
  setValue(env, "trip-emergency", "If separated, meet at the hotel lobby.");
  await env.dispatch("trip-form", "submit");
  const tripId = env.elementRegistry.get("day-trip").children[0].getAttribute("value");

  setValue(env, "day-trip", tripId);
  setValue(env, "day-date", "2026-07-04");
  setValue(env, "day-timezone", "America/Anchorage");
  setValue(env, "day-title", "Arrival day");
  await env.dispatch("day-form", "submit");

  setValue(env, "activity-trip", tripId);
  setValue(env, "activity-date", "2026-07-04");
  setValue(env, "activity-timezone", "America/Anchorage");
  setValue(env, "activity-title", "Glacier cruise");
  setValue(env, "activity-start", "09:00");
  setValue(env, "activity-end", "12:00");
  setValue(env, "activity-location", "Seward dock");
  setValue(env, "activity-address", "1 Harbor Rd");
  await env.dispatch("activity-form", "submit");

  setValue(env, "meeting-trip", tripId);
  setValue(env, "meeting-label", "Emergency assembly");
  setValue(env, "meeting-date", "2026-07-04");
  setValue(env, "meeting-time", "10:00");
  setValue(env, "meeting-timezone", "America/Anchorage");
  setValue(env, "meeting-address", "Hotel lobby");
  setValue(env, "meeting-instructions", "Wait by the front desk.");
  env.elementRegistry.get("meeting-emergency").checked = true;
  await env.dispatch("meeting-form", "submit");

  console.log("Rendered schedule (real app.js, real HTTP service):");
  for (const line of allTexts(env.elementRegistry.get("trips"))) console.log(`  ${line}`);
  console.log(`Last synced: ${elementText(env, "last-synced")}`);
  console.log(`Stale banner visible: ${!env.elementRegistry.get("stale-note").hidden}`);

  console.log("\nDST / local-time checks:");
  for (const sample of [
    { date: "2026-07-04", time: "09:00", timeZone: "America/Anchorage" },
    { date: "2026-01-15", time: "19:30", timeZone: "America/New_York" },
    { date: "2026-03-08", time: "02:30", timeZone: "America/New_York" },
    { date: "2026-11-01", time: "01:30", timeZone: "America/New_York" },
  ]) {
    const result = formatZonedTime({ ...sample, locale: "en-US" });
    console.log(`  ${sample.date} ${sample.time} ${sample.timeZone}: ${result.status} -> ${result.label}`);
  }
} finally {
  env.uninstall();
  globalThis.fetch = realFetch;
  await stopTravelServer(service);
}

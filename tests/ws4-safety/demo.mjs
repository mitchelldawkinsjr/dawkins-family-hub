// Manual runnable demo for WS4. It drives the real browser entry point, the
// real service worker and the real reference service on loopback: a parent
// picks the trip country, adds an emergency contact and an emergency meeting
// point, then the demo prints the safety center online, switches to another
// country with no request, and relaunches in airplane mode with no LAN and no
// session. Nothing is deployed and no real credential is used (the helper
// passcodes are synthetic test values only).

import {
  allTexts,
  callLinks,
  createSafetyEnv,
  elementText,
  renderedIncludes,
  setValue,
} from "./helpers/env.mjs";
import {
  TEST_BOOTSTRAP_CODE,
  TEST_PARENT_PASSCODE,
  startTravelServer,
  stopTravelServer,
} from "../travel/helpers/server-util.mjs";

const deadFetch = async () => {
  throw new TypeError("Failed to fetch");
};

function printSection(title, texts) {
  console.log(title);
  for (const line of texts) console.log(`  ${line}`);
  console.log("");
}

function check(condition, message) {
  if (!condition) throw new Error(`WS4 demo check failed: ${message}`);
}

const realFetch = globalThis.fetch;
const { service, origin } = await startTravelServer();
const env = createSafetyEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

try {
  env.install();
  env.window.__dfhTravelBooted = true;
  const app = await import("../../web/travel/app.js");
  const sw = await import("../../web/travel/sw.js");
  await app.boot();
  await sw.onInstall();

  setValue(env, "enroll-code", TEST_BOOTSTRAP_CODE);
  setValue(env, "device-name", "Demo Parent Phone");
  await env.dispatch("enroll-form", "submit");
  setValue(env, "passcode-input", TEST_PARENT_PASSCODE);
  await env.dispatch("passcode-form", "submit");
  check(elementText(env, "session-status").includes("parent"), "parent sign-in");

  setValue(env, "trip-title", "Nassau & Cozumel");
  setValue(env, "trip-destination", "Nassau");
  setValue(env, "trip-country", "BS");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "America/Nassau");
  setValue(env, "trip-emergency", "Meet at the pier clock if we get separated.");
  await env.dispatch("trip-form", "submit");
  const trip = Object.values(JSON.parse(env.storageMap.get("dfh.travel.records.v1"))).find(
    (record) => record.type === "trip"
  );
  check(trip && trip.fields.countryCode === "BS", "trip country saved");

  setValue(env, "emergency-kind", "family");
  setValue(env, "emergency-name", "Mom");
  setValue(env, "emergency-relationship", "Mom");
  setValue(env, "emergency-phone", "+1 (242) 555-0100");
  setValue(env, "emergency-notes", "Call first if we get separated.");
  env.elementRegistry.get("emergency-primary").checked = true;
  await env.dispatch("emergency-form", "submit");

  setValue(env, "emergency-kind", "insurance");
  setValue(env, "emergency-name", "Travel insurance");
  setValue(env, "emergency-relationship", "24h assist");
  setValue(env, "emergency-phone", "+1 800 555 0199");
  setValue(env, "emergency-notes", "Policy in the blue folder.");
  await env.dispatch("emergency-form", "submit");

  setValue(env, "meeting-trip", trip.id);
  setValue(env, "meeting-label", "Muster station C");
  setValue(env, "meeting-timezone", "America/Nassau");
  setValue(env, "meeting-address", "Deck 6 forward");
  setValue(env, "meeting-instructions", "Wait by the lifeboat sign.");
  env.elementRegistry.get("meeting-emergency").checked = true;
  await env.dispatch("meeting-form", "submit");

  console.log(`Loopback reference service: ${origin}`);
  console.log(`Server records after parent setup: ${service.store.recordCount()}`);
  console.log(`Safety hint: ${elementText(env, "safety-hint")}\n`);

  printSection("Online safety center (real app.js + real loopback service):", [
    elementText(env, "safety-trip"),
    ...allTexts(env.elementRegistry.get("safety-emergency")),
    "",
    ...allTexts(env.elementRegistry.get("safety-contacts")),
    "",
    ...allTexts(env.elementRegistry.get("safety-meeting")),
    "",
    ...allTexts(env.elementRegistry.get("safety-reference")),
  ]);

  const emergencyLinks = callLinks(env.elementRegistry.get("safety-emergency"), "emergency-call").map(
    (link) => `${link.textContent} -> ${link.getAttribute("href")}`
  );
  const contactLinks = callLinks(env.elementRegistry.get("safety-contacts"), "contact-call").map(
    (link) => `${link.textContent} -> ${link.getAttribute("href")}`
  );
  console.log(`Emergency call links: ${emergencyLinks.join(", ")}`);
  console.log(`Family call links:    ${contactLinks.join(", ")}\n`);
  check(emergencyLinks.includes("911 -> tel:911"), "911 is tappable");
  check(contactLinks.some((link) => link.endsWith("tel:+12425550100")), "family contact is tappable");

  // Country reference lookup: another country, still no network request.
  setValue(env, "safety-pick", "FR");
  await env.dispatch("safety-pick", "change");
  printSection("Country reference lookup while online (France):", [
    ...allTexts(env.elementRegistry.get("safety-emergency")),
    "",
    ...allTexts(env.elementRegistry.get("safety-reference")),
  ]);
  check(renderedIncludes(allTexts(env.elementRegistry.get("safety-emergency")), "17"), "France police number");

  // Airplane mode + relaunch: no LAN, no session, full safety center.
  env.setFetch(deadFetch);
  env.window.navigator.onLine = false;
  await app.boot();
  printSection("Offline cold start (airplane mode, no session):", [
    elementText(env, "session-status"),
    elementText(env, "safety-trip"),
    ...allTexts(env.elementRegistry.get("safety-emergency")),
    "",
    ...allTexts(env.elementRegistry.get("safety-contacts")),
    "",
    ...allTexts(env.elementRegistry.get("safety-meeting")),
    "",
    ...allTexts(env.elementRegistry.get("safety-reference")),
  ]);
  check(elementText(env, "session-status").includes("Not signed in"), "session is memory-only");
  check(
    callLinks(env.elementRegistry.get("safety-contacts"), "contact-call").some(
      (link) => link.getAttribute("href") === "tel:+12425550100"
    ),
    "contact stays callable offline"
  );

  setValue(env, "safety-pick", "IT");
  await env.dispatch("safety-pick", "change");
  console.log("Offline country picker (Italy):");
  console.log(`  ${allTexts(env.elementRegistry.get("safety-emergency")).join(" | ")}`);
  console.log("");

  let shell = null;
  await sw.onFetch({
    request: { url: `${origin}/`, method: "GET", mode: "navigate" },
    respondWith: (promise) => {
      shell = promise;
    },
  });
  const served = await shell;
  const shellText = await served.text();
  console.log(`Service worker offline shell status: ${served.status}`);
  console.log(`Shell includes the safety center: ${shellText.includes("Safety &amp; help")}`);
  check(served.status === 200 && shellText.includes("Safety &amp; help"), "safety shell is precached");

  console.log("\nWS4 safety demo OK");
} finally {
  env.uninstall();
  globalThis.fetch = realFetch;
  await stopTravelServer(service);
}

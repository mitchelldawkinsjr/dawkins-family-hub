// Manual runnable demo for Travel M2 WS5. It drives the real browser entry
// point and the real reference service on loopback: a parent builds a
// categorised/assigned packing list, posts a one-way notice, then the demo
// relaunches in airplane mode with no LAN and no session. Nothing is deployed
// and no real credential is used (the helper passcodes are synthetic test
// values only).

import {
  allTexts,
  createPackingEnv,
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
  if (!condition) throw new Error(`WS5 packing demo check failed: ${message}`);
}

const realFetch = globalThis.fetch;
const { service, origin } = await startTravelServer();
const env = createPackingEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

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
  check(elementText(env, "session-status").includes("parent"), "parent sign-in");

  setValue(env, "trip-title", "Island Week");
  setValue(env, "trip-destination", "Nassau");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "America/Nassau");
  await env.dispatch("trip-form", "submit");
  const trip = Object.values(JSON.parse(env.storageMap.get("dfh.travel.records.v1"))).find(
    (record) => record.type === "trip"
  );
  check(trip && trip.fields.title === "Island Week", "trip saved");

  const deviceId = JSON.parse(env.storageMap.get("dfh.travel.device.v1"));
  for (const item of [
    { label: "Passports", category: "documents", assignedTo: deviceId },
    { label: "Sunscreen", category: "toiletries", assignedTo: "" },
    { label: "Chargers & adapters", category: "prep", assignedTo: deviceId },
  ]) {
    setValue(env, "packing-label", item.label);
    setValue(env, "packing-category", item.category);
    setValue(env, "packing-assignee", item.assignedTo);
    await env.dispatch("packing-form", "submit");
  }

  const noticeText = "Meet at the cabin at 5pm — dinner is at 6:30.";
  setValue(env, "announcement-text", noticeText);
  await env.dispatch("announcement-form", "submit");

  console.log(`Loopback reference service: ${origin}`);
  console.log(`Server records after parent setup: ${service.store.recordCount()}`);
  console.log(`Checklist hint: ${elementText(env, "packing-hint")}`);
  console.log(`Notice line: ${elementText(env, "announcements-mode")}\n`);

  printSection("Online packing checklist (real app.js + real loopback service):", [
    ...allTexts(env.elementRegistry.get("packing-list")),
  ]);
  printSection("Online family notices (one-way):", [
    ...allTexts(env.elementRegistry.get("announcements-list")),
  ]);

  check(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Documents & papers"), "category shown");
  check(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "For Demo Parent Phone (you)"), "assignment shown");
  check(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), noticeText), "notice shown");
  check(!/delivered|sent to everyone/i.test(elementText(env, "announcements-mode")), "no delivery claim");

  // Airplane mode + relaunch: no LAN, no session, cached list and last notice.
  env.setFetch(deadFetch);
  env.window.navigator.onLine = false;
  await app.boot();
  printSection("Offline cold start (airplane mode, no session):", [
    elementText(env, "session-status"),
    elementText(env, "packing-hint"),
    ...allTexts(env.elementRegistry.get("packing-list")),
    "",
    elementText(env, "announcements-mode"),
    ...allTexts(env.elementRegistry.get("announcements-list")),
  ]);
  check(elementText(env, "session-status").includes("Not signed in"), "session is memory-only");
  check(elementText(env, "announcements-mode").includes("Offline — showing the last saved notices"), "offline notice label");
  check(renderedIncludes(allTexts(env.elementRegistry.get("announcements-list")), noticeText), "notice readable offline");
  check(renderedIncludes(allTexts(env.elementRegistry.get("packing-list")), "Sunscreen"), "checklist readable offline");

  console.log("WS5 packing and notices demo OK");
} finally {
  env.uninstall();
  globalThis.fetch = realFetch;
  await stopTravelServer(service);
}

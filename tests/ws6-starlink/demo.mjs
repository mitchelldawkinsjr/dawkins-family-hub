// Manual runnable demo for WS6. It drives the real browser entry point, the
// real service worker and the real reference service on loopback: a parent
// plans Starlink Mini as the trip uplink, the connection sheet probes the
// family hub and shows LAN, WAN and internet separately, and then the demo
// switches to airplane mode to show what still works. Nothing is deployed and
// no real credential is used (the helper passcodes are synthetic test values
// only).

import {
  allTexts,
  createStarlinkEnv,
  elementText,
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

function check(condition, message) {
  if (!condition) throw new Error(`WS6 demo check failed: ${message}`);
}

function printSection(title, texts) {
  console.log(title);
  for (const line of texts) console.log(`  ${line}`);
}

const realFetch = globalThis.fetch;
const { service, origin } = await startTravelServer();
const env = createStarlinkEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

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
  setValue(env, "trip-uplink", "starlink-mini-ethernet");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "America/Nassau");
  setValue(env, "trip-emergency", "Meet at the pier clock if we get separated.");
  await env.dispatch("trip-form", "submit");
  check(elementText(env, "trip-note").includes("Trip"), "trip saved");

  const checked = await env.dispatch("connection-refresh", "click");
  check(checked.ok, "the family hub health probe succeeded");

  console.log(`Loopback reference service: ${origin}`);
  console.log(`Server records after parent setup: ${service.store.recordCount()}`);
  console.log(`Connection hint: ${elementText(env, "connection-hint")}\n`);

  printSection("Online connectivity (real app.js + real loopback service):", [
    elementText(env, "connection-summary"),
    ...allTexts(env.elementRegistry.get("connection-lan")),
    ...allTexts(env.elementRegistry.get("connection-wan")),
    ...allTexts(env.elementRegistry.get("connection-internet")),
    "",
    elementText(env, "connection-uplink"),
    elementText(env, "connection-provider"),
    "",
    elementText(env, "connection-local"),
    ...allTexts(env.elementRegistry.get("connection-deps")),
    "",
    elementText(env, "connection-checked"),
  ]);

  const lan = env.elementRegistry.get("connection-lan").getAttribute("data-state");
  const wan = env.elementRegistry.get("connection-wan").getAttribute("data-state");
  const internet = env.elementRegistry.get("connection-internet").getAttribute("data-state");
  const deps = allTexts(env.elementRegistry.get("connection-deps"));
  check(lan === "up", "LAN/hub is probed and up");
  check(wan === "unknown", "WAN is not guessed");
  check(internet === "unknown", "internet is not guessed");
  check(elementText(env, "connection-provider").includes("not available on this build"), "unsupported status is honest");
  check(deps.some((line) => line.includes("Tailscale and external services")), "external dependency is stated");
  check(deps.some((line) => line.includes("Cinema and Little Sprouts")), "local media dependency is stated");

  // Airplane mode: the real offline event updates the layers and local tools
  // remain readable with no LAN and no session.
  env.setFetch(deadFetch);
  env.window.navigator.onLine = false;
  env.dispatchWindow("offline");
  printSection("\nAirplane mode (real offline event, no session):", [
    elementText(env, "connection-summary"),
    ...allTexts(env.elementRegistry.get("connection-lan")),
    ...allTexts(env.elementRegistry.get("connection-internet")),
    "",
    elementText(env, "connection-local"),
    ...allTexts(env.elementRegistry.get("trips")),
  ]);
  check(env.elementRegistry.get("connection-lan").getAttribute("data-state") === "down", "LAN is down offline");
  check(env.elementRegistry.get("connection-internet").getAttribute("data-state") === "unknown", "internet stays unguessed");
  check(
    allTexts(env.elementRegistry.get("trips")).some((line) => line.includes("Nassau & Cozumel")),
    "cached trip still renders offline"
  );

  let shell = null;
  await sw.onFetch({
    request: { url: `${origin}/`, method: "GET", mode: "navigate" },
    respondWith: (promise) => {
      shell = promise;
    },
  });
  const served = await shell;
  const shellText = await served.text();
  console.log(`\nService worker offline shell status: ${served.status}`);
  console.log(`Shell includes the Connection card: ${shellText.includes("Connection")}`);
  check(served.status === 200 && shellText.includes("Connection"), "offline shell has the connection UI");

  const dump = JSON.stringify([...env.storageMap.entries()]);
  check(!dump.includes("STARLINK_TOKEN") && !dump.includes("owner@example.test"), "no credentials persisted");
  console.log("\nWS6 connectivity demo: PASS");
} finally {
  env.uninstall();
  globalThis.fetch = realFetch;
  await stopTravelServer(service);
}

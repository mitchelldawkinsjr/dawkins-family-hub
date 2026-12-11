// Manual runnable demo for WS3. It drives the real browser entry point, the
// real service worker and the real reference service on loopback, prints the
// wallet online, then goes offline (airplane mode) and prints what a traveller
// can still see with no LAN and no session. Nothing is deployed and no real
// credential is used: the helper passcodes are synthetic test values only.

import {
  allTexts,
  calendarOffset,
  createWalletEnv,
  elementText,
  findAction,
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
}

const realFetch = globalThis.fetch;
const { service, origin } = await startTravelServer();
const env = createWalletEnv({ fetchImpl: (input, init) => realFetch(input, init), baseUrl: origin, online: true });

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

  setValue(env, "trip-title", "Rome & Paris");
  setValue(env, "trip-destination", "Rome");
  setValue(env, "trip-start", "2026-12-20");
  setValue(env, "trip-timezone", "Europe/Paris");
  await env.dispatch("trip-form", "submit");
  const tripId = env.elementRegistry.get("ticket-trip").children[0].getAttribute("value");

  setValue(env, "ticket-trip", tripId);
  setValue(env, "ticket-kind", "flight");
  setValue(env, "ticket-title", "AF 1234 to Rome");
  setValue(env, "ticket-provider", "Air France");
  setValue(env, "ticket-confirmation", "CONF-DEMO-FLIGHT");
  setValue(env, "ticket-passenger", "Maya Dawkins");
  setValue(env, "ticket-date", "2026-12-20");
  setValue(env, "ticket-time", "09:15");
  setValue(env, "ticket-timezone", "Europe/Paris");
  setValue(env, "ticket-end-time", "11:30");
  setValue(env, "ticket-location", "CDG Terminal 2E");
  setValue(env, "ticket-destination", "FCO");
  setValue(env, "ticket-seat", "12A");
  setValue(env, "ticket-gate", "B7");
  await env.dispatch("ticket-form", "submit");

  setValue(env, "reservation-trip", tripId);
  setValue(env, "reservation-kind", "lodging");
  setValue(env, "reservation-title", "Hotel Lutetia");
  setValue(env, "reservation-confirmation", "CONF-DEMO-HOTEL");
  setValue(env, "reservation-date", "2026-12-20");
  setValue(env, "reservation-time", "15:00");
  setValue(env, "reservation-timezone", "Europe/Paris");
  setValue(env, "reservation-end-date", "2026-12-24");
  setValue(env, "reservation-address", "45 Boulevard Raspail, Paris");
  await env.dispatch("reservation-form", "submit");

  setValue(env, "document-kind", "passport");
  setValue(env, "document-title", "Maya passport");
  setValue(env, "document-holder", "Maya Dawkins");
  setValue(env, "document-number", "DEMO-P12345678");
  setValue(env, "document-country", "USA");
  setValue(env, "document-expiry", calendarOffset(800));
  await env.dispatch("document-form", "submit");

  setValue(env, "document-kind", "visa");
  setValue(env, "document-title", "Schengen visa");
  setValue(env, "document-number", "DEMO-V87654321");
  setValue(env, "document-expiry", calendarOffset(20));
  await env.dispatch("document-form", "submit");

  const onlineTrips = allTexts(env.elementRegistry.get("trips"));
  const onlineDocuments = allTexts(env.elementRegistry.get("documents"));
  printSection("Online wallet (real app.js + real loopback service):", [...onlineTrips, "", ...onlineDocuments]);
  console.log(`Ticket confirmation masked: ${!onlineTrips.some((t) => t.includes("CONF-DEMO-FLIGHT"))}`);
  console.log(`Document number masked:    ${!onlineDocuments.some((t) => t.includes("DEMO-P12345678"))}`);

  const ticketRecord = Object.values(JSON.parse(env.storageMap.get("dfh.travel.records.v1"))).find(
    (record) => record.type === "ticket"
  );
  const reveal = findAction(env.elementRegistry.get("trips"), ticketRecord.id, "reveal");
  await reveal.dispatch("click");
  console.log(
    `After explicit reveal, confirmation visible: ${allTexts(env.elementRegistry.get("trips")).some((t) =>
      t.includes("CONF-DEMO-FLIGHT")
    )}`
  );

  // Airplane mode + relaunch: no network, no session token in memory.
  env.setFetch(deadFetch);
  env.window.navigator.onLine = false;
  await app.boot();
  const offlineTrips = allTexts(env.elementRegistry.get("trips"));
  const offlineDocuments = allTexts(env.elementRegistry.get("documents"));
  printSection("\nOffline cold start (airplane mode, no session):", [...offlineTrips, "", ...offlineDocuments]);
  console.log(`Session: ${elementText(env, "session-status")}`);
  console.log(`Countdown note: ${elementText(env, "stale-note")}`);

  let shell = null;
  await sw.onFetch({
    request: { url: `${origin}/`, method: "GET", mode: "navigate" },
    respondWith: (promise) => {
      shell = promise;
    },
  });
  const served = await shell;
  console.log(`\nService worker offline shell status: ${served.status}`);
  console.log(`Shell includes the wallet UI: ${(await served.text()).includes("Travel documents")}`);
} finally {
  env.uninstall();
  globalThis.fetch = realFetch;
  await stopTravelServer(service);
}

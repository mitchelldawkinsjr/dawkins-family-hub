#!/usr/bin/env node
/**
 * WS3 demo harness (development only).
 *
 * Runs the WS2/WS3 preview dashboard with in-memory `network.status` and
 * `network.traffic` providers so the network and traffic cards can be exercised
 * before the wiring stream implements the operations in the firmware adapter.
 * Providers enforce the same LAN guard, session, and CSRF checks as WS1.
 *
 * Never point this at a real router; it is a loopback fixture.
 *
 * Usage:
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws3-network/demo.mjs
 *
 *   # Sign in, poll three times, print deltas, then exit.
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws3-network/demo.mjs --check
 *
 * Optional demo controls:
 *   PREVIEW_WAN=offline             report WAN/internet offline, LAN still up
 *   PREVIEW_TRAFFIC_RESET_AT=3      reset counters on the Nth traffic sample
 */
import { loadConfig } from "../../server/config.js";
import { createApiClient } from "../../web/api.js";
import { createNetworkMonitor, formatBytes, formatRate } from "../../web/network.js";
import { createNetworkView } from "../../web/network-view.js";
import { startPreviewServer } from "../../web/serve.mjs";
import { createFakeDocument, textOf } from "./fake-dom.js";
import { createCookieFetch, createNetworkSimulator } from "./helpers.js";

const config = loadConfig();
if (!config.adminUser) {
  console.error("Set HUB_ADMIN_USER and HUB_ADMIN_PASSWORD to sign in.");
  process.exit(1);
}

const requestedReset = Number(process.env.PREVIEW_TRAFFIC_RESET_AT ?? 0);
const resetOnCall = Number.isInteger(requestedReset) && requestedReset > 0
  ? requestedReset
  : 0;
const wanOnline = process.env.PREVIEW_WAN !== "offline";

const check = process.argv.includes("--check");
let clock = Date.now();
// The self-check drives a deterministic clock; the served demo uses real time
// so two curls a second apart show different counters.
const clockNow = check ? () => clock : () => Date.now();
const simulator = createNetworkSimulator({
  now: clockNow,
  wanOnline,
  resetOnCall,
});

const preview = await startPreviewServer({
  port: Number(process.env.PREVIEW_PORT ?? 8788),
  config,
  networkProvider: () => simulator.status(),
  trafficProvider: () => simulator.traffic(),
  now: clockNow,
});

console.log(`WS3 network demo listening on ${preview.url}`);
console.log("adapter=mock; loopback only; in-memory network fixture; no router writes");
if (!wanOnline) console.log("demo: WAN/internet reported offline; LAN up");
if (resetOnCall > 0) {
  console.log(`demo: counter reset on traffic sample ${resetOnCall}`);
}

if (check) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(config.adminUser, config.adminPassword);
  console.log(`signed in as ${session.user}`);

  const monitor = createNetworkMonitor({
    api,
    isSignedIn: () => true,
    now: clockNow,
  });
  const { document } = createFakeDocument();
  const view = createNetworkView({ document, now: clockNow });

  for (let poll = 1; poll <= 3; poll += 1) {
    clock += 1_000;
    const result = await monitor.refresh();
    const state = monitor.getState();
    console.log(
      `poll ${poll}: ${result.ok ? "ok" : `failed (${result.code})`} | ` +
        `LAN ${state.connectivity.lan} | WAN ${state.connectivity.wan} | ` +
        `internet ${state.connectivity.internet}`,
    );
    console.log(`  ${state.connectivity.headline}`);
    if (!state.traffic) {
      console.log("  no traffic sample");
    } else {
      for (const iface of state.traffic.interfaces) {
        const rates = iface.reset
          ? "counter reset"
          : `${formatRate(iface.rxRate)} down / ${formatRate(iface.txRate)} up`;
        console.log(
          `  ${iface.label.padEnd(10)} ${rates} ` +
            `(total ${formatBytes(iface.rxBytes)} down / ${formatBytes(iface.txBytes)} up)`,
        );
      }
      console.log(
        `  resets so far: ${state.traffic.resetCount}` +
          (state.trafficError ? ` | traffic: ${state.trafficError}` : ""),
      );
    }

    // Render through the real view against a DOM stub to show the card output.
    view.render(state);
    console.log(
      `  card: "${document.getElementById("network-headline").textContent}" ` +
        `[LAN ${document.getElementById("lan-state").textContent}, ` +
        `WAN ${document.getElementById("wan-state").textContent}, ` +
        `internet ${document.getElementById("internet-state").textContent}]`,
    );
    const clients = document.getElementById("client-list").children;
    console.log(
      `  devices: ${clients.length === 0 ? "none" : clients.map(textOf).join(" ; ")}`,
    );
  }

  await preview.close();
  process.exit(0);
}

const shutdown = () => {
  preview
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

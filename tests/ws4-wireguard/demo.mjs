#!/usr/bin/env node
/**
 * WS4 demo harness (development only).
 *
 * Runs the WS2/WS3/WS4 preview dashboard with in-memory WireGuard, AdGuard Home
 * and Tailscale providers so the remote-access cards can be exercised before the
 * wiring stream implements the operations in the firmware adapter. The preview
 * enforces the same LAN guard, session, and CSRF checks as WS1.
 *
 * Never point this at a real router; it is a loopback fixture.
 *
 * Usage:
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws4-wireguard/demo.mjs
 *
 *   # Sign in, read, toggle, select an exit node, print the result, then exit.
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws4-wireguard/demo.mjs --check
 */
import assert from "node:assert/strict";

import { loadConfig } from "../../server/config.js";
import { createApiClient } from "../../web/api.js";
import { createServiceMonitor } from "../../web/services.js";
import { createServiceView } from "../../web/services-view.js";
import { startPreviewServer } from "../../web/serve.mjs";
import { createFakeDocument, textOf } from "./fake-dom.js";
import { createCookieFetch, createServiceSimulator } from "./helpers.js";

const config = loadConfig();
const check = process.argv.includes("--check");

if (check && (!config.adminUser || !config.adminPassword)) {
  console.error(
    "Set HUB_ADMIN_USER and HUB_ADMIN_PASSWORD to run the authenticated demo.",
  );
  process.exit(1);
}

const simulator = createServiceSimulator();
const providers = simulator.providers();
const preview = await startPreviewServer({
  port: Number(process.env.PREVIEW_PORT ?? 8788),
  config,
  ...providers,
});

console.log(`WS4 services demo listening on ${preview.url}`);
console.log(
  "adapter=mock; loopback only; in-memory WireGuard/AdGuard/Tailscale fixture; no router writes",
);

function describe(state) {
  const wireguard = state.wireguard;
  const adguard = state.adguard;
  const tailscale = state.tailscale;
  return [
    `WireGuard ${wireguard?.available ? (wireguard.enabled ? "on" : "off") : "unavailable"}` +
      (wireguard?.available ? ` (${wireguard.interface}, ${wireguard.peerCount} peers)` : ""),
    `AdGuard ${adguard?.available ? (adguard.protectionEnabled ? "filtering" : "filtering off") : "unavailable"}` +
      (adguard?.totalQueries !== null && adguard?.totalQueries !== undefined
        ? ` (${adguard.blockedQueries}/${adguard.totalQueries} blocked)`
        : ""),
    `Tailscale ${tailscale?.available ? tailscale.state : "unavailable"}` +
      (tailscale?.authenticated ? ` (${tailscale.ipv4})` : "") +
      (tailscale?.exitNode ? ` via ${tailscale.exitNode.name}` : ""),
  ].join(" | ");
}

if (check) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(config.adminUser, config.adminPassword);
  console.log(`signed in as ${session.user}`);

  const monitor = createServiceMonitor({ api, isSignedIn: () => true });
  const { document } = createFakeDocument();
  const view = createServiceView({ document });

  const first = await monitor.refresh();
  assert.equal(first.ok, true);
  let state = monitor.getState();
  console.log(`\n1. status: ${describe(state)}`);
  console.log(`   conflicts: ${state.conflicts.length}`);

  const selected = await monitor.selectExitNode("nAbCd1234");
  assert.equal(selected.ok, true);
  state = monitor.getState();
  console.log(`\n2. exit node selected: ${describe(state)}`);
  console.log(
    `   provider saw: ${providers.calls.at(-2).operation}`,
  );

  const blocked = await monitor.toggleWireguard();
  assert.deepEqual(blocked, { ok: false, code: "conflict" });
  console.log(
    "\n3. WireGuard enable refused while the exit node is active (no provider call)",
  );

  const cleared = await monitor.clearExitNode();
  assert.equal(cleared.ok, true);
  console.log(`   exit node cleared: ${describe(monitor.getState())}`);

  const enabled = await monitor.toggleWireguard();
  assert.deepEqual(enabled, { ok: true, enabled: true });
  console.log(`\n4. WireGuard enabled: ${describe(monitor.getState())}`);
  console.log(`   provider saw: ${providers.calls.at(-2).operation}`);

  const filteringOff = await monitor.toggleAdguard();
  assert.deepEqual(filteringOff, { ok: true, protectionEnabled: false });
  state = monitor.getState();
  assert.equal(state.adguard.running, true, "DNS listener state is unchanged");
  console.log(`\n5. AdGuard filtering off: ${describe(state)}`);

  view.render(state);
  const message = textOf(document.getElementById("remote-conflicts"));
  console.log(
    `   card: "${document.getElementById("wireguard-state").textContent}" / ` +
      `"${document.getElementById("adguard-state").textContent}" / ` +
      `"${document.getElementById("tailscale-state").textContent}"`,
  );
  console.log(`   notices: ${message || "(none)"}`);
  assert.doesNotMatch(message, /MUST-NOT-RENDER/);
  assert.doesNotMatch(JSON.stringify(state), /MUST-NOT-RENDER/);

  console.log(
    `\nprovider call log: ${providers.calls.map((entry) => entry.operation).join(", ")}`,
  );
  console.log("demo checks passed; no router state was read or written");

  await preview.close();
  process.exit(0);
}

console.log(`
Exercise the operations with the dashboard or curl. Example:

  BASE=${preview.url}
  curl -s -c cookies.txt -H 'content-type: application/json' \\
    -d '{"username":"admin","password":"<password>"}' "$BASE/api/session"
  CSRF=$(curl -s -b cookies.txt "$BASE/api/session" | node -pe 'JSON.parse(require("fs").readFileSync(0)).csrfToken')
  curl -s -b cookies.txt "$BASE/api/capabilities"
  curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \\
    -d '{}' "$BASE/api/operations/wireguard.status"
  curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \\
    -d '{}' "$BASE/api/operations/wireguard.enable"
`);

const shutdown = () => {
  preview
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

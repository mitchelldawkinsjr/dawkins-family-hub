import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { ApiError } from "../../web/api.js";
import { createServiceMonitor } from "../../web/services.js";
import {
  SERVICE_ELEMENT_IDS,
  createServiceView,
} from "../../web/services-view.js";
import { createFakeDocument, textOf } from "./fake-dom.js";
import {
  createFakeApi,
  createServiceSimulator,
  tailscaleFixture,
} from "./helpers.js";

const NOW = 61_000;

function mount() {
  const { document, elements } = createFakeDocument();
  return {
    view: createServiceView({ document, now: () => NOW }),
    elements,
  };
}

async function readyState({ simulator, configure } = {}) {
  const active = simulator ?? createServiceSimulator();
  configure?.(active);
  const api = createFakeApi({ simulator: active });
  const monitor = createServiceMonitor({
    api,
    isSignedIn: () => true,
    now: () => 1_000,
  });
  await monitor.refresh();
  return monitor.getState();
}

function allText(elements) {
  return [...elements.values()].map(textOf).join(" ");
}

test("the view refuses to mount without every declared element", () => {
  const { document, elements } = createFakeDocument();
  elements.delete(SERVICE_ELEMENT_IDS.wireguardState);

  assert.throws(
    () => createServiceView({ document }),
    /Missing service view element: #wireguard-state/,
  );
  assert.throws(() => createServiceView({}), /document/);
});

test("every view element id exists in index.html", async () => {
  const html = await readFile(
    new URL("../../web/index.html", import.meta.url),
    "utf8",
  );
  for (const id of Object.values(SERVICE_ELEMENT_IDS)) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

test("a signed-out state renders unavailable cards with no controls", () => {
  const { view, elements } = mount();
  view.render({
    phase: "signed_out",
    wireguard: null,
    adguard: null,
    tailscale: null,
    conflicts: [],
    lastUpdatedAt: null,
    errors: { wireguard: null, adguard: null, tailscale: null },
    stale: false,
    busy: false,
    actionError: null,
    actionTarget: null,
  });

  assert.equal(elements.get("wireguard-state").textContent, "Unavailable");
  assert.equal(elements.get("adguard-state").textContent, "Unavailable");
  assert.equal(elements.get("tailscale-state").textContent, "Unavailable");
  assert.equal(elements.get("wireguard-interface").textContent, "—");
  assert.equal(elements.get("tailscale-ip").textContent, "—");
  assert.equal(elements.get("wireguard-toggle").disabled, true);
  assert.equal(elements.get("adguard-toggle").disabled, true);
  assert.equal(elements.get("tailscale-exit").disabled, true);
  assert.equal(elements.get("services-updated").textContent, "");
});

test("a ready state renders WireGuard, AdGuard and Tailscale facts", async () => {
  const { view, elements } = mount();
  view.render(await readyState());

  assert.equal(elements.get("wireguard-state").textContent, "Off");
  assert.equal(elements.get("wireguard-interface").textContent, "wg0");
  assert.equal(elements.get("wireguard-peers").textContent, "2 peers");
  assert.equal(elements.get("wireguard-detail").textContent, "Remote access is off.");
  assert.equal(elements.get("wireguard-toggle").textContent, "Turn on");
  assert.equal(elements.get("wireguard-toggle").disabled, false);

  assert.equal(elements.get("adguard-state").textContent, "Filtering");
  assert.equal(elements.get("adguard-queries").textContent, "12,000 queries");
  assert.equal(elements.get("adguard-blocked").textContent, "3,456 (29%)");
  assert.match(
    elements.get("adguard-detail").textContent,
    /Only DNS filtering changes here/,
  );
  assert.equal(elements.get("adguard-toggle").textContent, "Turn filtering off");

  assert.equal(elements.get("tailscale-state").textContent, "Signed in");
  assert.equal(elements.get("tailscale-ip").textContent, "100.101.102.103");
  assert.equal(elements.get("tailscale-exit").children.length, 3);
  assert.equal(elements.get("tailscale-exit").disabled, false);
  assert.equal(elements.get("tailscale-exit-apply").disabled, false);
  assert.equal(elements.get("tailscale-exit-clear").disabled, true);

  assert.equal(
    elements.get("remote-conflict-summary").textContent,
    "No remote-access conflicts detected.",
  );
  assert.equal(elements.get("remote-conflicts").children.length, 0);
  assert.equal(elements.get("services-updated").textContent, "Updated 1m ago");
});

test("an enabled WireGuard interface and an active exit node are rendered", async () => {
  const { view, elements } = mount();
  const state = await readyState({
    configure(simulator) {
      simulator.setWireguard({ enabled: true });
      simulator.setTailscale({
        exitNode: { key: "nAbCd1234", name: "home-server" },
      });
    },
  });
  view.render(state);

  assert.equal(elements.get("wireguard-state").textContent, "On");
  assert.equal(elements.get("wireguard-toggle").textContent, "Turn off");
  assert.equal(elements.get("tailscale-exit").value, "nAbCd1234");
  assert.match(
    elements.get("tailscale-detail").textContent,
    /uses the exit node “home-server”/,
  );
  assert.equal(elements.get("tailscale-exit-clear").disabled, false);
  assert.equal(elements.get("remote-conflicts").children.length, 2);
  assert.equal(
    elements.get("remote-conflicts").children[0].className,
    "conflict-row is-conflict",
  );
  assert.equal(
    elements.get("remote-conflicts").children[1].className,
    "conflict-row is-warning",
  );
  assert.equal(
    elements.get("remote-conflict-summary").textContent,
    "2 safety notices",
  );
});

test("unavailable, stale, and conflict messages are safe and specific", async () => {
  const api = createFakeApi();
  api.queue("wireguard.status", new ApiError(404, "operation_not_found"));
  const monitor = createServiceMonitor({
    api,
    isSignedIn: () => true,
    now: () => 1_000,
  });
  await monitor.refresh();

  const { view, elements } = mount();
  view.render(monitor.getState());
  assert.equal(elements.get("wireguard-state").textContent, "Unavailable");
  assert.equal(
    elements.get("wireguard-message").textContent,
    "Not available on this firmware.",
  );
  assert.equal(elements.get("wireguard-message").hidden, false);

  const staleDemo = createFakeApi();
  const staleMonitor = createServiceMonitor({
    api: staleDemo,
    isSignedIn: () => true,
    now: () => 1_000,
  });
  await staleMonitor.refresh();
  staleDemo.queue("wireguard.status", { available: true, enabled: "yes" });
  await staleMonitor.refresh();
  view.render(staleMonitor.getState());
  assert.match(
    elements.get("wireguard-message").textContent,
    /could not be verified/,
  );

  const conflictSimulator = createServiceSimulator();
  conflictSimulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const conflictApi = createFakeApi({ simulator: conflictSimulator });
  const conflictMonitor = createServiceMonitor({
    api: conflictApi,
    isSignedIn: () => true,
  });
  await conflictMonitor.refresh();
  await conflictMonitor.toggleWireguard();
  view.render(conflictMonitor.getState());
  assert.equal(
    elements.get("wireguard-message").textContent,
    "Turn off the other remote-access service first.",
  );
});

test("needs-login and stopped Tailscale states never expose an auth link", async () => {
  const { view, elements } = mount();
  const needsLogin = createFakeApi();
  needsLogin.queue(
    "tailscale.status",
    tailscaleFixture({ authenticated: false, ipv4: null }),
  );
  const loginMonitor = createServiceMonitor({
    api: needsLogin,
    isSignedIn: () => true,
    now: () => 1_000,
  });
  await loginMonitor.refresh();
  view.render(loginMonitor.getState());

  assert.equal(elements.get("tailscale-state").textContent, "Needs sign-in");
  assert.equal(elements.get("tailscale-ip").textContent, "—");
  assert.match(
    elements.get("tailscale-detail").textContent,
    /never shows auth links or tokens/,
  );
  assert.equal(elements.get("tailscale-exit").disabled, true);
  assert.doesNotMatch(allText(elements), /login\.tailscale\.com/);

  const stopped = createFakeApi();
  stopped.queue(
    "tailscale.status",
    tailscaleFixture({ running: false, authenticated: false }),
  );
  const stoppedMonitor = createServiceMonitor({
    api: stopped,
    isSignedIn: () => true,
  });
  await stoppedMonitor.refresh();
  view.render(stoppedMonitor.getState());
  assert.equal(elements.get("tailscale-state").textContent, "Off");
  assert.equal(
    elements.get("tailscale-detail").textContent,
    "Tailscale is stopped.",
  );
});

test("secrets from firmware fixtures never reach the DOM", async () => {
  const { view, elements } = mount();
  view.render(await readyState());
  const text = allText(elements);
  assert.doesNotMatch(text, /MUST-NOT-RENDER/);
  assert.doesNotMatch(text, /privateKey|presharedKey|authToken|authUrl|apiToken/i);
});

test("a poll does not overwrite an exit-node choice the user has not applied", async () => {
  const { view, elements } = mount();
  const state = await readyState();
  view.render(state);

  const select = elements.get("tailscale-exit");
  assert.equal(select.children.length, 3);
  select.value = "nZzYy9876";
  view.render(state);
  assert.equal(select.value, "nZzYy9876");

  const simulator = createServiceSimulator();
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const next = await readyState({ simulator });
  view.render(next);
  assert.equal(select.value, "nAbCd1234");
});

test("busy and unmanageable states disable mutations", async () => {
  const api = createFakeApi();
  api.queue("wireguard.status", {
    available: true,
    enabled: false,
    manageable: false,
    interface: "wg0",
    peers: [],
  });
  const monitor = createServiceMonitor({
    api,
    isSignedIn: () => true,
  });
  await monitor.refresh();

  const { view, elements } = mount();
  view.render(monitor.getState());
  assert.equal(elements.get("wireguard-toggle").disabled, true);

  const ready = await readyState();
  ready.busy = true;
  view.render(ready);
  assert.equal(elements.get("wireguard-toggle").disabled, true);
  assert.equal(elements.get("adguard-toggle").disabled, true);
  assert.equal(elements.get("tailscale-exit").disabled, true);
  assert.equal(elements.get("tailscale-exit-apply").disabled, true);
  assert.equal(elements.get("tailscale-exit-clear").disabled, true);
});

test("node and peer lists stay bounded", async () => {
  const simulator = createServiceSimulator();
  simulator.setTailscale({
    exitNodes: new Array(40).fill(null).map((_, index) => ({
      key: `nNode${index}`,
      name: `node ${index}`,
    })),
  });
  simulator.setWireguard({
    peers: new Array(40).fill(null).map((_, index) => ({
      name: `peer-${index}`,
      allowedIps: ["203.0.113.9/32"],
    })),
  });
  const { view, elements } = mount();
  view.render(await readyState({ simulator }));

  assert.equal(elements.get("tailscale-exit").children.length, 33);
  assert.equal(elements.get("wireguard-peers").textContent, "32 peers");
  assert.equal(
    elements.get("adguard-toggle").disabled,
    false,
    "unrelated controls stay usable",
  );
});

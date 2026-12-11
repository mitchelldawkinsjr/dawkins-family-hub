import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { ApiError } from "../../web/api.js";
import {
  NETWORK_ELEMENT_IDS,
  createNetworkView,
} from "../../web/network-view.js";
import {
  createNetworkMonitor,
  formatRate,
} from "../../web/network.js";
import { createFakeDocument, textOf } from "./fake-dom.js";
import {
  createFakeApi,
  interfaceRow,
  statusFixture,
  trafficFixture,
} from "./helpers.js";

function mount() {
  const { document, elements } = createFakeDocument();
  return { view: createNetworkView({ document, now: () => 5_000 }), elements };
}

async function readyState({ status = statusFixture(), traffic } = {}) {
  const api = createFakeApi({ status, traffic });
  const monitor = createNetworkMonitor({
    api,
    isSignedIn: () => true,
    now: () => 1_000,
  });
  await monitor.refresh();
  return monitor.getState();
}

test("the view refuses to mount without every declared element", () => {
  const { document, elements } = createFakeDocument();
  elements.delete(NETWORK_ELEMENT_IDS.headline);

  assert.throws(
    () => createNetworkView({ document }),
    /Missing network view element: #network-headline/,
  );
  assert.throws(() => createNetworkView({}), /document/);
});

test("every view element id exists in index.html", async () => {
  const html = await readFile(
    new URL("../../web/index.html", import.meta.url),
    "utf8",
  );
  for (const id of Object.values(NETWORK_ELEMENT_IDS)) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

test("offline internet with LAN up is rendered as a distinct condition", async () => {
  const { view, elements } = mount();
  const state = await readyState({
    status: statusFixture({
      wan: { status: "up", ipv4: "203.0.113.7", protocol: "dhcp" },
      internet: { status: "offline", latencyMs: null },
    }),
  });

  view.render(state);

  assert.equal(elements.get("network-headline").textContent, "Internet is offline");
  assert.match(
    elements.get("network-detail").textContent,
    /Family Wi-Fi is still up/,
  );
  assert.equal(elements.get("lan-state").textContent, "Up");
  assert.equal(elements.get("wan-state").textContent, "Up");
  assert.equal(elements.get("internet-state").textContent, "Offline");
  assert.equal(elements.get("lan-state").className, "badge badge-good");
  assert.equal(elements.get("internet-state").className, "badge badge-bad");
});

test("a LAN outage is rendered as the family network being down", async () => {
  const { view, elements } = mount();
  const state = await readyState({
    status: statusFixture({
      lan: { status: "down" },
      internet: { status: "unknown" },
    }),
  });

  view.render(state);

  assert.equal(
    elements.get("network-headline").textContent,
    "Family network is down",
  );
  assert.equal(elements.get("lan-state").textContent, "Down");
  assert.equal(elements.get("internet-state").textContent, "Unknown");
});

test("client rows are text nodes: a hostile hostname is never markup", async () => {
  const { view, elements } = mount();
  const hostile = "<script>alert(1)</script>";
  const state = await readyState({
    status: statusFixture({
      clients: {
        dhcp: [
          {
            hostname: hostile,
            ipv4: "192.168.8.112",
            interface: "lan",
            leaseSeconds: 4_300,
          },
        ],
        wireless: [
          {
            hostname: "tv",
            ipv4: "192.168.8.120",
            band: "5GHz",
            signalDbm: -52,
            connectedSeconds: 900,
          },
        ],
      },
    }),
  });

  view.render(state);

  const list = elements.get("client-list");
  assert.equal(list.children.length, 2);
  const wifiRow = list.children[0];
  assert.equal(
    wifiRow.children[1].textContent,
    "192.168.8.120 · 5GHz · -52 dBm",
  );
  const hostileRow = list.children[1];
  const name = hostileRow.children[0];
  assert.equal(name.textContent, hostile);
  assert.equal(name.children.length, 0, "no child nodes are created from data");
  assert.equal(
    hostileRow.children[1].textContent,
    "192.168.8.112 · lease 1h 11m · Wired",
  );
  assert.equal(
    elements.get("client-summary").textContent,
    "2 devices · 1 on Wi-Fi · 1 DHCP lease",
  );
});

test("a device that appears in both wireless and DHCP is listed once", async () => {
  const { view, elements } = mount();
  const state = await readyState({
    status: statusFixture({
      clients: {
        dhcp: [
          {
            hostname: "phone",
            ipv4: "192.168.8.120",
            interface: "wlan",
            leaseSeconds: 100,
          },
        ],
        wireless: [
          {
            hostname: "phone",
            ipv4: "192.168.8.120",
            band: "5GHz",
            signalDbm: -48,
            connectedSeconds: 100,
          },
        ],
      },
    }),
  });

  view.render(state);

  assert.equal(elements.get("client-list").children.length, 1);
  assert.match(elements.get("client-summary").textContent, /^1 device/);
});

test("traffic rows show per-interface rates and mark a counter reset", async () => {
  const api = createFakeApi();
  api.queueTraffic(
    trafficFixture(
      [interfaceRow("wan", 1_000, 500), interfaceRow("lan", 2_000, 800)],
      { observedAtMs: 1_000 },
    ),
  );
  api.queueStatus(statusFixture());
  api.queueTraffic(
    trafficFixture(
      [interfaceRow("wan", 10, 5), interfaceRow("lan", 10_000, 2_800)],
      { observedAtMs: 3_000 },
    ),
  );

  const monitor = createNetworkMonitor({
    api,
    isSignedIn: () => true,
    now: () => 3_000,
  });
  await monitor.refresh();
  await monitor.refresh();
  const state = monitor.getState();

  const { view, elements } = mount();
  view.render(state);

  const body = elements.get("traffic-body");
  assert.equal(body.children.length, 2);
  const wan = body.children[0];
  const lan = body.children[1];

  assert.equal(wan.className, "traffic-row is-reset");
  assert.equal(wan.children[1].textContent, "—");
  assert.equal(wan.children[2].textContent, "—");
  assert.equal(wan.children[5].textContent, "reset");

  assert.equal(lan.className, "");
  assert.equal(lan.children[1].textContent, formatRate(4_000));
  assert.equal(lan.children[2].textContent, formatRate(1_000));
  assert.equal(lan.children[3].textContent, "9.77 KB");
  assert.match(
    elements.get("traffic-message").textContent,
    /counter reset/i,
  );
});

test("the first traffic sample explains why rates are pending", async () => {
  const { view, elements } = mount();
  const state = await readyState();
  view.render(state);
  assert.match(
    elements.get("traffic-message").textContent,
    /First sample recorded/,
  );
  assert.equal(elements.get("traffic-body").children.length, 1);
});

test("an unsupported operation renders an unavailable card without crashing", async () => {
  const api = createFakeApi();
  api.queueStatus(new ApiError(404, "operation_not_found"));
  const monitor = createNetworkMonitor({ api, isSignedIn: () => true });
  await monitor.refresh();

  const { view, elements } = mount();
  view.render(monitor.getState());

  assert.equal(
    elements.get("network-headline").textContent,
    "Network status unavailable",
  );
  assert.equal(elements.get("lan-state").textContent, "Unknown");
  assert.equal(elements.get("network-message").hidden, false);
  assert.match(
    elements.get("network-message").textContent,
    /not available on this firmware/,
  );
  assert.equal(elements.get("client-list").children.length, 0);
});

test("stale and busy states are visible", async () => {
  const { view, elements } = mount();
  const state = await readyState();

  state.stale = true;
  state.busy = true;
  view.render(state);

  assert.equal(elements.get("network-refresh").disabled, true);
  assert.equal(elements.get("network-message").hidden, false);
  assert.match(elements.get("network-message").textContent, /last known reading/);
});

test("a signed-out render clears previous readings", async () => {
  const { view, elements } = mount();
  const state = await readyState();
  view.render(state);
  assert.ok(elements.get("client-list").children.length > 0);

  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: () => false });
  await monitor.refresh();
  view.render(monitor.getState());

  assert.equal(
    elements.get("network-headline").textContent,
    "Network status unavailable",
  );
  assert.equal(elements.get("lan-address").textContent, "—");
  assert.equal(elements.get("client-list").children.length, 0);
  assert.equal(elements.get("traffic-body").children.length, 0);
  assert.equal(elements.get("network-updated").textContent, "");
  assert.equal(elements.get("network-message").hidden, true);
});

test("rendered rows are plain text at every depth", async () => {
  const { view, elements } = mount();
  const state = await readyState();
  view.render(state);

  const text = textOf(elements.get("client-list"));
  assert.match(text, /tv/);
  assert.match(text, /kid-tablet/);
  assert.doesNotMatch(text, /</);
});

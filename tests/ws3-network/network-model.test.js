import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_CLIENTS,
  NETWORK_STATUS_OPERATION,
  NETWORK_TRAFFIC_OPERATION,
  deriveConnectivity,
  formatBytes,
  formatDuration,
  formatLatency,
  formatRate,
  formatRelative,
  formatSignal,
  parseNetworkStatus,
  parseTrafficSnapshot,
  statusLabel,
  statusTone,
} from "../../web/network.js";
import { statusFixture } from "./helpers.js";

test("operation ids match the documented allowlist contract", () => {
  assert.equal(NETWORK_STATUS_OPERATION, "network.status");
  assert.equal(NETWORK_TRAFFIC_OPERATION, "network.traffic");
});

test("parseNetworkStatus normalizes a valid payload", () => {
  const status = parseNetworkStatus(statusFixture());
  assert.ok(status);
  assert.equal(status.observedAtMs, Date.parse("2026-12-11T20:00:00.000Z"));
  assert.equal(status.uptimeSeconds, 3600);
  assert.deepEqual(status.lan, {
    status: "up",
    ipv4: "192.168.8.1",
    netmask: "255.255.255.0",
    dhcpEnabled: true,
    dhcpLeases: 2,
  });
  assert.deepEqual(status.wan, {
    status: "up",
    ipv4: "203.0.113.7",
    protocol: "dhcp",
    uptimeSeconds: 3500,
  });
  assert.deepEqual(status.internet, {
    status: "online",
    latencyMs: 18,
    checkedAtMs: Date.parse("2026-12-11T20:00:00.000Z"),
  });
  assert.equal(status.clients.dhcp.length, 1);
  assert.equal(status.clients.wireless.length, 1);
  assert.equal(status.clients.wireless[0].band, "5GHz");
  assert.equal(status.clients.wireless[0].signalDbm, -52);
});

test("parseNetworkStatus rejects non-objects and missing sections", () => {
  for (const raw of [null, undefined, "status", 42, [], {}]) {
    assert.equal(parseNetworkStatus(raw), null);
  }
  assert.equal(
    parseNetworkStatus({ lan: { status: "up" }, wan: { status: "up" } }),
    null,
  );
  assert.equal(
    parseNetworkStatus({
      lan: { status: "up" },
      wan: { status: "up" },
      internet: { status: "online" },
      clients: [],
    }),
    null,
  );
});

test("parseNetworkStatus rejects unknown state values", () => {
  const cases = [
    (value) => {
      value.lan.status = "UP";
    },
    (value) => {
      value.lan.status = "connected";
    },
    (value) => {
      value.wan.status = "online";
    },
    (value) => {
      value.internet.status = "down";
    },
    (value) => {
      value.internet.status = "reachable";
    },
  ];
  for (const mutate of cases) {
    const value = statusFixture();
    mutate(value);
    assert.equal(parseNetworkStatus(value), null);
  }
});

test("parseNetworkStatus accepts missing optional evidence as nulls", () => {
  const status = parseNetworkStatus({
    lan: { status: "up" },
    wan: { status: "down" },
    internet: { status: "unknown" },
  });
  assert.ok(status);
  assert.equal(status.observedAtMs, null);
  assert.equal(status.uptimeSeconds, null);
  assert.equal(status.lan.ipv4, null);
  assert.equal(status.lan.dhcpEnabled, null);
  assert.equal(status.wan.protocol, null);
  assert.equal(status.internet.latencyMs, null);
  assert.deepEqual(status.clients, { dhcp: [], wireless: [] });
});

test("parseNetworkStatus ignores impossible values without leaking them", () => {
  const status = parseNetworkStatus(
    statusFixture({
      uptimeSeconds: -5,
      lan: {
        status: "up",
        ipv4: "192.168.8.1; reboot",
        netmask: "not-a-mask",
        dhcpEnabled: "yes",
        dhcpLeases: 1.5,
      },
      wan: { status: "up", ipv4: "999.1.1.1", protocol: "telnet" },
      internet: { status: "online", latencyMs: -3 },
    }),
  );
  assert.ok(status);
  assert.equal(status.uptimeSeconds, null);
  assert.equal(status.lan.ipv4, null);
  assert.equal(status.lan.netmask, null);
  assert.equal(status.lan.dhcpEnabled, null);
  assert.equal(status.lan.dhcpLeases, null);
  assert.equal(status.wan.ipv4, null);
  assert.equal(status.wan.protocol, null);
  assert.equal(status.internet.latencyMs, null);
});

test("parseNetworkStatus drops malformed leases but rejects a non-array list", () => {
  const status = parseNetworkStatus(
    statusFixture({
      clients: {
        dhcp: [
          { hostname: "good", ipv4: "192.168.8.9" },
          { hostname: "bad", ipv4: "not-an-ip" },
          "oops",
        ],
        wireless: [{ hostname: "bad", ipv4: null }],
      },
    }),
  );
  assert.ok(status);
  assert.equal(status.clients.dhcp.length, 1);
  assert.equal(status.clients.dhcp[0].hostname, "good");
  assert.equal(status.clients.wireless.length, 0);

  const rejected = statusFixture();
  rejected.clients.dhcp = "not-an-array";
  assert.equal(parseNetworkStatus(rejected), null);
});

test("parseNetworkStatus caps rendered clients and rejects huge arrays", () => {
  const many = Array.from({ length: MAX_CLIENTS + 40 }, (_, index) => ({
    hostname: `device-${index}`,
    ipv4: `192.168.8.${(index % 200) + 2}`,
  }));
  const capped = parseNetworkStatus(
    statusFixture({ clients: { dhcp: many, wireless: [] } }),
  );
  assert.ok(capped);
  assert.equal(capped.clients.dhcp.length, MAX_CLIENTS);

  const huge = Array.from({ length: MAX_CLIENTS * 4 + 1 }, (_, index) => ({
    hostname: `device-${index}`,
    ipv4: "192.168.8.2",
  }));
  assert.equal(
    parseNetworkStatus(statusFixture({ clients: { dhcp: huge, wireless: [] } })),
    null,
  );
});

test("parseTrafficSnapshot accepts known interfaces and normalizes ids", () => {
  const snapshot = parseTrafficSnapshot({
    observedAt: "2026-12-11T20:00:00.000Z",
    uptimeSeconds: 3600,
    interfaces: [
      { id: "wan", rxBytes: 10, txBytes: 20, label: "hostile" },
      { id: "lan", rxBytes: 30, txBytes: 40 },
      { id: "wlan", rxBytes: 50, txBytes: 60 },
    ],
  });
  assert.ok(snapshot);
  assert.equal(snapshot.observedAtMs, Date.parse("2026-12-11T20:00:00.000Z"));
  assert.deepEqual(
    snapshot.interfaces.map((row) => [row.id, row.label]),
    [
      ["wan", "WAN"],
      ["lan", "LAN"],
      ["wlan", "Wi-Fi"],
    ],
  );
});

test("parseTrafficSnapshot rejects ambiguous or untrustworthy counters", () => {
  assert.equal(parseTrafficSnapshot(null), null);
  assert.equal(parseTrafficSnapshot({ interfaces: [] }), null);
  assert.equal(parseTrafficSnapshot({ interfaces: "wan" }), null);
  assert.equal(parseTrafficSnapshot({ interfaces: [null] }), null);
  assert.equal(
    parseTrafficSnapshot({
      interfaces: [
        { id: "wan", rxBytes: 1, txBytes: 2 },
        { id: "wan", rxBytes: 3, txBytes: 4 },
      ],
    }),
    null,
    "duplicate interface ids are ambiguous",
  );

  for (const bytes of [-1, 1.5, "10", Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      parseTrafficSnapshot({
        interfaces: [{ id: "wan", rxBytes: bytes, txBytes: 2 }],
      }),
      null,
      `rxBytes=${String(bytes)}`,
    );
  }

  assert.equal(
    parseTrafficSnapshot({
      interfaces: [{ id: "unknown0", rxBytes: 1, txBytes: 2 }],
    }),
    null,
    "unknown-only payloads cannot be labeled",
  );

  const mixed = parseTrafficSnapshot({
    interfaces: [
      { id: "wan", rxBytes: 1, txBytes: 2 },
      { id: "eth9", rxBytes: 3, txBytes: 4 },
    ],
  });
  assert.ok(mixed);
  assert.deepEqual(
    mixed.interfaces.map((row) => row.id),
    ["wan"],
  );
});

test("deriveConnectivity keeps internet offline distinct from LAN down", () => {
  const offline = deriveConnectivity(
    parseNetworkStatus(
      statusFixture({
        wan: { status: "up", ipv4: "203.0.113.7", protocol: "dhcp" },
        internet: { status: "offline", latencyMs: null },
      }),
    ),
  );
  assert.equal(offline.lan, "up");
  assert.equal(offline.wan, "up");
  assert.equal(offline.internet, "offline");
  assert.equal(offline.level, "degraded");
  assert.equal(offline.headline, "Internet is offline");
  assert.match(offline.detail, /Family Wi-Fi is still up/);
  assert.match(offline.detail, /Local media/);

  const lanDown = deriveConnectivity(
    parseNetworkStatus(
      statusFixture({
        lan: { status: "down" },
        internet: { status: "unknown" },
      }),
    ),
  );
  assert.equal(lanDown.level, "down");
  assert.equal(lanDown.headline, "Family network is down");
  assert.match(lanDown.detail, /LAN is down/);

  const noWan = deriveConnectivity(
    parseNetworkStatus(
      statusFixture({
        wan: { status: "down" },
        internet: { status: "unknown" },
      }),
    ),
  );
  assert.equal(noWan.level, "degraded");
  assert.equal(noWan.headline, "No internet link detected");
  assert.match(noWan.detail, /family Wi-Fi is up/i);

  const online = deriveConnectivity(parseNetworkStatus(statusFixture()));
  assert.equal(online.level, "ok");
  assert.equal(online.headline, "Internet is online");

  const unknown = deriveConnectivity(null);
  assert.equal(unknown.level, "unknown");
  assert.equal(unknown.headline, "Network status unavailable");
});

test("status labels and tones cover every state", () => {
  assert.equal(statusLabel("up"), "Up");
  assert.equal(statusLabel("down"), "Down");
  assert.equal(statusLabel("online"), "Online");
  assert.equal(statusLabel("offline"), "Offline");
  assert.equal(statusLabel("unknown"), "Unknown");
  assert.equal(statusLabel("bogus"), "Unknown");

  assert.equal(statusTone("up"), "good");
  assert.equal(statusTone("online"), "good");
  assert.equal(statusTone("down"), "bad");
  assert.equal(statusTone("offline"), "bad");
  assert.equal(statusTone("unknown"), "muted");
  assert.equal(statusTone("bogus"), "muted");
});

test("formatters never emit NaN or Infinity", () => {
  for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.equal(formatDuration(value), "—");
    assert.equal(formatBytes(value), "—");
    assert.equal(formatRate(value), "—");
    assert.equal(formatLatency(value), "—");
  }

  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(59), "59s");
  assert.equal(formatDuration(60), "1m");
  assert.equal(formatDuration(3_600), "1h");
  assert.equal(formatDuration(3_660), "1h 1m");
  assert.equal(formatDuration(90_000), "1d 1h");

  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1.00 KB");
  assert.equal(formatBytes(1536), "1.50 KB");
  assert.equal(formatBytes(10 * 1024), "10.0 KB");
  assert.equal(formatBytes(100 * 1024), "100 KB");
  assert.equal(formatBytes(1024 ** 4), "1.00 TB");
  assert.equal(formatRate(2048), "2.00 KB/s");
  assert.equal(formatLatency(18.4), "18 ms");
  assert.equal(formatSignal(-52), "-52 dBm");
  assert.equal(formatSignal(3), "—");
});

test("formatRelative is bounded and monotonic", () => {
  const now = 1_000_000;
  assert.equal(formatRelative(now - 1_000, now), "just now");
  assert.equal(formatRelative(now - 30_000, now), "30s ago");
  assert.equal(formatRelative(now - 90_000, now), "1m ago");
  assert.equal(formatRelative(now - 3_600_000, now), "1h ago");
  assert.equal(formatRelative(now + 60_000, now), "just now");
  assert.equal(formatRelative(null, now), "—");
});

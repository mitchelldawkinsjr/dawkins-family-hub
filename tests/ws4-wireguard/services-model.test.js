import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_EXIT_NODES,
  MAX_PEERS,
  detectConflicts,
  exitNodeSelectBody,
  hasBlockingConflict,
  parseAdguardStatus,
  parseTailscaleStatus,
  parseWireguardStatus,
} from "../../web/services.js";
import {
  ADGUARD_TOKEN,
  TAILSCALE_AUTH_URL,
  TAILSCALE_TOKEN,
  WIREGUARD_PSK,
  WIREGUARD_SECRET,
  adguardFixture,
  tailscaleFixture,
  wireguardFixture,
} from "./helpers.js";

function leaksSecrets(value) {
  const text = JSON.stringify(value);
  return [WIREGUARD_SECRET, WIREGUARD_PSK, ADGUARD_TOKEN, TAILSCALE_TOKEN, TAILSCALE_AUTH_URL].some(
    (secret) => text.includes(secret),
  );
}

test("WireGuard: an unsupported firmware result is explicit and inert", () => {
  const parsed = parseWireguardStatus({
    available: false,
    enabled: true,
    privateKey: WIREGUARD_SECRET,
  });
  assert.equal(parsed.available, false);
  assert.equal(parsed.enabled, false);
  assert.equal(parsed.manageable, false);
  assert.equal(parsed.interface, null);
  assert.equal(parsed.peerCount, 0);
  assert.deepEqual(parsed.peers, []);
});

test("WireGuard: a valid status is normalized without keys or secrets", () => {
  const parsed = parseWireguardStatus(wireguardFixture({ enabled: true }));
  assert.equal(parsed.available, true);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.manageable, true);
  assert.equal(parsed.interface, "wg0");
  assert.equal(parsed.peerCount, 2);
  assert.deepEqual(parsed.peers[0], {
    name: "phone",
    latestHandshakeSeconds: 45,
    rxBytes: 1024,
    txBytes: 2048,
    allowedIps: ["203.0.113.9/32"],
    routedAll: false,
    routedPrivate: false,
  });
  assert.equal("privateKey" in parsed, false);
  assert.equal("privateKey" in parsed.peers[0], false);
  assert.equal(leaksSecrets(parsed), false);
});

test("WireGuard: malformed status shapes fail closed", () => {
  for (const raw of [
    null,
    [],
    {},
    { available: "yes" },
    { available: true },
    { available: true, enabled: "on", manageable: true },
    { available: true, enabled: true, manageable: "yes" },
    { available: true, enabled: true, manageable: true, interface: null },
    { available: true, enabled: true, manageable: true, peers: "two" },
    {
      available: true,
      enabled: true,
      manageable: true,
      peers: new Array(MAX_PEERS * 4 + 1).fill({ name: "x" }),
    },
  ]) {
    assert.equal(parseWireguardStatus(raw), null, JSON.stringify(raw));
  }
});

test("WireGuard: malformed peers are dropped and the list is bounded", () => {
  const peers = new Array(MAX_PEERS + 8).fill(null).map((_, index) => ({
    name: `peer-${index}`,
    rxBytes: index,
    txBytes: index,
    allowedIps: ["203.0.113.9/32"],
  }));
  peers.push("not-an-object", { name: "bad", allowedIps: [{}] });

  const parsed = parseWireguardStatus(
    wireguardFixture({ enabled: true, peers }),
  );
  assert.equal(parsed.peerCount, MAX_PEERS);
  assert.equal(parsed.peers.length, MAX_PEERS);
});

test("WireGuard: peer names with control characters fall back to a safe label", () => {
  const parsed = parseWireguardStatus(
    wireguardFixture({
      peers: [
        {
          name: "bad\u0000name",
          allowedIps: ["203.0.113.9/32"],
        },
      ],
    }),
  );
  assert.equal(parsed.peers[0].name, "Peer");
});

test("WireGuard: a peer without allowed IPs is still a valid status row", () => {
  const parsed = parseWireguardStatus(
    wireguardFixture({ peers: [{ name: "no-routes" }] }),
  );
  assert.equal(parsed.peerCount, 1);
  assert.deepEqual(parsed.peers[0].allowedIps, []);
  assert.equal(parsed.peers[0].routedAll, false);
  assert.equal(parsed.peers[0].routedPrivate, false);
});

test("WireGuard: full-tunnel and private routes are detected, invalid CIDRs dropped", () => {
  const full = parseWireguardStatus(
    wireguardFixture({
      peers: [{ name: "all", allowedIps: ["0.0.0.0/0"] }],
    }),
  );
  assert.equal(full.peers[0].routedAll, true);

  const fullV6 = parseWireguardStatus(
    wireguardFixture({
      peers: [{ name: "all6", allowedIps: ["::/0"] }],
    }),
  );
  assert.equal(fullV6.peers[0].routedAll, true);

  const privateV4 = parseWireguardStatus(
    wireguardFixture({
      peers: [{ name: "lan", allowedIps: ["192.168.8.0/24"] }],
    }),
  );
  assert.equal(privateV4.peers[0].routedPrivate, true);

  const privateV6 = parseWireguardStatus(
    wireguardFixture({
      peers: [{ name: "ula", allowedIps: ["fd12:3456::/64"] }],
    }),
  );
  assert.equal(privateV6.peers[0].routedPrivate, true);

  const invalid = parseWireguardStatus(
    wireguardFixture({
      peers: [
        {
          name: "junk",
          allowedIps: ["999.1.1.1/33", "192.168.1.1/99", "<script>"],
        },
      ],
    }),
  );
  assert.deepEqual(invalid.peers[0].allowedIps, []);
  assert.equal(invalid.peers[0].routedPrivate, false);
});

test("AdGuard: unsupported and stopped states are explicit", () => {
  const unsupported = parseAdguardStatus({
    available: false,
    running: true,
    apiToken: ADGUARD_TOKEN,
  });
  assert.equal(unsupported.available, false);
  assert.equal(unsupported.running, false);
  assert.equal(unsupported.manageable, false);

  const stopped = parseAdguardStatus(
    adguardFixture({ running: false, protectionEnabled: false }),
  );
  assert.equal(stopped.running, false);
  assert.equal(stopped.manageable, false);
});

test("AdGuard: a valid status is normalized and secrets are dropped", () => {
  const parsed = parseAdguardStatus(adguardFixture());
  assert.equal(parsed.available, true);
  assert.equal(parsed.running, true);
  assert.equal(parsed.protectionEnabled, true);
  assert.equal(parsed.manageable, true);
  assert.equal(parsed.totalQueries, 12000);
  assert.equal(parsed.blockedQueries, 3456);
  assert.equal(parsed.upstreamCount, 2);
  assert.equal(parsed.version, "0.107.52");
  assert.equal("apiToken" in parsed, false);
  assert.equal(leaksSecrets(parsed), false);
});

test("AdGuard: inconsistent or malformed evidence fails closed", () => {
  for (const raw of [
    null,
    [],
    {},
    { available: true },
    { available: true, running: "yes", protectionEnabled: true, manageable: true },
    {
      available: true,
      running: true,
      protectionEnabled: "on",
      manageable: true,
    },
    {
      available: true,
      running: true,
      protectionEnabled: true,
      manageable: "yes",
    },
    {
      available: true,
      running: false,
      protectionEnabled: true,
      manageable: true,
    },
  ]) {
    assert.equal(parseAdguardStatus(raw), null, JSON.stringify(raw));
  }
});

test("AdGuard: impossible query counts are not rendered", () => {
  const parsed = parseAdguardStatus(
    adguardFixture({ totalQueries: 10, blockedQueries: 11 }),
  );
  assert.equal(parsed.totalQueries, null);
  assert.equal(parsed.blockedQueries, null);
});

test("Tailscale: unsupported, stopped, and needs-login states are distinct", () => {
  const unsupported = parseTailscaleStatus({
    available: false,
    authToken: TAILSCALE_TOKEN,
  });
  assert.equal(unsupported.state, "unavailable");
  assert.equal(unsupported.available, false);

  const stopped = parseTailscaleStatus(
    tailscaleFixture({ running: false, authenticated: false }),
  );
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.ipv4, null);

  const needsLogin = parseTailscaleStatus(
    tailscaleFixture({ authenticated: false, ipv4: "203.0.113.9" }),
  );
  assert.equal(needsLogin.state, "needs_login");
  assert.equal(needsLogin.ipv4, null);
});

test("Tailscale: a valid status exposes only the CGNAT IP and bounded exit nodes", () => {
  const parsed = parseTailscaleStatus(tailscaleFixture());
  assert.equal(parsed.state, "authenticated");
  assert.equal(parsed.ipv4, "100.101.102.103");
  assert.equal(parsed.exitNode, null);
  assert.deepEqual(
    parsed.exitNodes.map((node) => node.key),
    ["nAbCd1234", "nZzYy9876"],
  );
  assert.equal(leaksSecrets(parsed), false);
  assert.equal("authToken" in parsed, false);
  assert.equal("authUrl" in parsed, false);
});

test("Tailscale: substituted or malformed status shapes fail closed", () => {
  for (const raw of [
    null,
    [],
    {},
    { available: "yes" },
    { available: true },
    {
      available: true,
      running: "yes",
      authenticated: true,
      ipv4: "100.101.102.103",
    },
    {
      available: true,
      running: true,
      authenticated: "yes",
      ipv4: "100.101.102.103",
    },
    {
      available: true,
      running: false,
      authenticated: true,
      ipv4: "100.101.102.103",
    },
    tailscaleFixture({ ipv4: "203.0.113.9" }),
    tailscaleFixture({ ipv4: "192.168.8.50" }),
    tailscaleFixture({ ipv4: "100.64.0.0", exitNode: { key: "../bad" } }),
    tailscaleFixture({ exitNode: { key: "bad-key", name: "x" } }),
    tailscaleFixture({ exitNodes: "nope" }),
    tailscaleFixture({
      authenticated: false,
      ipv4: null,
      exitNode: { key: "nAbCd1234", name: "not-authenticated" },
    }),
  ]) {
    assert.equal(parseTailscaleStatus(raw), null, JSON.stringify(raw));
  }
});

test("Tailscale: invalid node keys are dropped and the current exit node is preserved", () => {
  const parsed = parseTailscaleStatus(
    tailscaleFixture({
      exitNodes: [
        { key: "nValid123", name: "valid" },
        { key: "bad-key", name: "invalid" },
        { key: "nValid123", name: "duplicate" },
      ],
      exitNode: { key: "nUnknown9", name: "current" },
    }),
  );
  assert.deepEqual(
    parsed.exitNodes.map((node) => node.key),
    ["nUnknown9", "nValid123"],
  );
  assert.deepEqual(parsed.exitNode, { key: "nUnknown9", name: "current" });
});

test("Tailscale: exit nodes are bounded and control-character names are safe", () => {
  const nodes = new Array(MAX_EXIT_NODES + 10).fill(null).map((_, index) => ({
    key: `nNode${index}`,
    name: `node ${index}`,
  }));
  nodes.push({ key: "nBadName", name: "bad\u001bname" });
  const parsed = parseTailscaleStatus(
    tailscaleFixture({ exitNodes: nodes }),
  );
  assert.equal(parsed.exitNodes.length, MAX_EXIT_NODES);
  assert.equal(
    parsed.exitNodes.some((node) => node.key === "nBadName"),
    false,
    "the list is capped before the malformed name",
  );
});

test("exit-node select bodies accept only bounded alphanumeric keys", () => {
  assert.deepEqual(exitNodeSelectBody("nAbCd1234"), { nodeKey: "nAbCd1234" });
  for (const key of ["", "bad-key", "../escape", "a/b", "x".repeat(65), null, 7]) {
    assert.equal(exitNodeSelectBody(key), null, String(key));
  }
});

test("conflict detection is quiet when nothing remote is active", () => {
  const conflicts = detectConflicts({
    wireguard: parseWireguardStatus(wireguardFixture({ enabled: false })),
    tailscale: parseTailscaleStatus(tailscaleFixture()),
  });
  assert.deepEqual(conflicts, []);
  assert.equal(hasBlockingConflict(conflicts), false);
});

test("conflict detection flags dual remote access and blocks exit-node + WireGuard", () => {
  const wireguard = parseWireguardStatus(wireguardFixture({ enabled: true }));
  const tailscale = parseTailscaleStatus(
    tailscaleFixture({
      exitNode: { key: "nAbCd1234", name: "home-server" },
    }),
  );
  const conflicts = detectConflicts({ wireguard, tailscale });
  assert.deepEqual(
    conflicts.map((conflict) => conflict.id),
    ["exit_node_with_wireguard", "remote_access_overlap"],
  );
  assert.equal(conflicts[0].severity, "conflict");
  assert.equal(hasBlockingConflict(conflicts), true);
});

test("conflict detection warns about full-tunnel and private peer routes only when enabled", () => {
  const routingPeers = [
    { name: "all", allowedIps: ["0.0.0.0/0"] },
    { name: "lan", allowedIps: ["192.168.8.0/24"] },
  ];
  const off = detectConflicts({
    wireguard: parseWireguardStatus(
      wireguardFixture({ enabled: false, peers: routingPeers }),
    ),
    tailscale: null,
  });
  assert.deepEqual(off, []);

  const on = detectConflicts({
    wireguard: parseWireguardStatus(
      wireguardFixture({ enabled: true, peers: routingPeers }),
    ),
    tailscale: null,
  });
  assert.deepEqual(
    on.map((conflict) => conflict.id),
    ["full_tunnel_peer", "private_route_peer"],
  );
  for (const conflict of on) {
    assert.equal(typeof conflict.title, "string");
    assert.equal(typeof conflict.detail, "string");
    assert.doesNotMatch(conflict.detail, /MUST-NOT-RENDER/);
  }
});

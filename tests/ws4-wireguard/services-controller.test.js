import test from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../../web/api.js";
import { createServiceMonitor } from "../../web/services.js";
import {
  adguardFixture,
  createFakeApi,
  createServiceSimulator,
  tailscaleFixture,
  wireguardFixture,
} from "./helpers.js";

function createMonitor(api, overrides = {}) {
  return createServiceMonitor({
    api,
    isSignedIn: () => true,
    now: () => 1_000,
    ...overrides,
  });
}

test("the monitor requires an API client and a sign-in predicate", () => {
  assert.throws(() => createServiceMonitor(), /API client/);
  assert.throws(
    () =>
      createServiceMonitor({
        api: { runOperation() {} },
        isSignedIn: "yes",
      }),
    /isSignedIn/,
  );
});

test("a signed-out monitor never calls the API", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api, { isSignedIn: () => false });

  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
  assert.equal(monitor.getState().phase, "signed_out");
});

test("a throwing sign-in predicate fails closed", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api, {
    isSignedIn: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(await monitor.refresh(), {
    ok: false,
    code: "authentication_required",
  });
  assert.deepEqual(api.calls, []);
});

test("a signed-in refresh reads all three services in order and computes conflicts", async () => {
  const simulator = createServiceSimulator();
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);

  const result = await monitor.refresh();
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls, [
    "wireguard.status",
    "adguard.status",
    "tailscale.status",
  ]);

  const state = monitor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.lastUpdatedAt, 1_000);
  assert.equal(state.wireguard.enabled, false);
  assert.equal(state.adguard.protectionEnabled, true);
  assert.equal(state.tailscale.state, "authenticated");
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.stale, false);
  assert.doesNotMatch(JSON.stringify(state), /MUST-NOT-RENDER/);
});

test("a lost session during any read aborts the rest and clears state", async () => {
  const api = createFakeApi();
  api.queue("adguard.status", new ApiError(401, "session_expired"));
  const monitor = createMonitor(api);

  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, ["wireguard.status", "adguard.status"]);
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().wireguard, null);
});

test("one unavailable service does not hide the others", async () => {
  const api = createFakeApi();
  api.queue("adguard.status", new ApiError(404, "operation_not_found"));
  const monitor = createMonitor(api);

  const result = await monitor.refresh();
  assert.equal(result.ok, true);
  const state = monitor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.adguard, null);
  assert.equal(state.errors.adguard, "unavailable");
  assert.equal(state.wireguard.available, true);
  assert.equal(state.tailscale.available, true);
});

test("a malformed reading never replaces good evidence and is marked stale", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const before = monitor.getState();

  api.queue("wireguard.status", { available: true, enabled: "yes" });
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(state.errors.wireguard, "invalid_response");
  assert.equal(state.stale, true);
  assert.deepEqual(state.wireguard, before.wireguard);
  assert.equal(state.tailscale.state, "authenticated");
});

test("a transient read failure keeps the previous reading and marks it stale", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const before = monitor.getState();

  api.queue("tailscale.status", new ApiError(0, "network_error"));
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(state.errors.tailscale, "network_error");
  assert.equal(state.stale, true);
  assert.deepEqual(state.tailscale, before.tailscale);
});

test("an invalid first reading leaves that service unavailable but recoverable", async () => {
  const api = createFakeApi();
  api.queue("wireguard.status", { available: true, enabled: "yes" });
  const monitor = createMonitor(api);

  const result = await monitor.refresh();
  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(state.wireguard, null);
  assert.equal(state.errors.wireguard, "invalid_response");
  assert.equal(state.phase, "ready");
  assert.equal(state.stale, false);
});

test("toggles are refused without a verified manageable reading and call nothing", async () => {
  const cases = [
    [wireguardFixture({ available: false }), "unavailable"],
    [wireguardFixture({ manageable: false }), "unavailable"],
  ];
  for (const [fixture, code] of cases) {
    const api = createFakeApi();
    api.queue("wireguard.status", fixture);
    const monitor = createMonitor(api);
    await monitor.refresh();

    const callsBefore = api.calls.length;
    const result = await monitor.toggleWireguard();
    assert.equal(result.code, code);
    assert.deepEqual(api.calls.slice(callsBefore), []);
  }
});

test("a signed-out toggle fails closed without an API call", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api, { isSignedIn: () => false });
  const result = await monitor.toggleWireguard();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
});

test("WireGuard toggling uses explicit enable/disable and confirms with a fresh read", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();

  const enable = await monitor.toggleWireguard();
  assert.deepEqual(enable, { ok: true, enabled: true });
  assert.deepEqual(api.calls.slice(-2), [
    "wireguard.enable",
    "wireguard.status",
  ]);
  assert.equal(monitor.getState().wireguard.enabled, true);

  const disable = await monitor.toggleWireguard();
  assert.deepEqual(disable, { ok: true, enabled: false });
  assert.deepEqual(api.calls.slice(-2), [
    "wireguard.disable",
    "wireguard.status",
  ]);
  assert.equal(monitor.getState().wireguard.enabled, false);
});

test("a mutation is never reported optimistically when the fresh read disagrees", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();

  api.queue("wireguard.enable", { applied: true });
  api.queue("wireguard.status", wireguardFixture({ enabled: false }));
  const result = await monitor.toggleWireguard();

  assert.equal(result.ok, false);
  assert.equal(result.code, "confirmation_failed");
  const state = monitor.getState();
  assert.equal(state.wireguard.enabled, false);
  assert.equal(state.actionError, "confirmation_failed");
});

test("a failed confirmation read is not replaced by invented state", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const before = monitor.getState();

  api.queue("wireguard.enable", { applied: true });
  api.queue("wireguard.status", new ApiError(0, "network_error"));
  const result = await monitor.toggleWireguard();

  assert.equal(result.code, "confirmation_failed");
  const state = monitor.getState();
  assert.deepEqual(state.wireguard, before.wireguard);
  assert.equal(state.errors.wireguard, "network_error");
});

test("mutation failures are normalized and never change state", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const before = monitor.getState();

  api.queue("wireguard.enable", new ApiError(409, "capability_unsupported"));
  const result = await monitor.toggleWireguard();
  assert.equal(result.code, "unavailable");
  assert.equal(monitor.getState().wireguard.enabled, before.wireguard.enabled);
  assert.equal(monitor.getState().actionError, "unavailable");
});

test("a stale CSRF token is reported without changing state", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const before = monitor.getState();

  api.queue("wireguard.enable", new ApiError(403, "csrf_invalid"));
  const result = await monitor.toggleWireguard();

  assert.equal(result.code, "session_stale");
  assert.equal(monitor.getState().actionError, "session_stale");
  assert.deepEqual(monitor.getState().wireguard, before.wireguard);
});

test("enabling WireGuard while an exit node is active is blocked before the provider", async () => {
  const simulator = createServiceSimulator();
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();

  const callsBefore = api.calls.length;
  const result = await monitor.toggleWireguard();
  assert.deepEqual(result, { ok: false, code: "conflict" });
  assert.deepEqual(api.calls.slice(callsBefore), []);
});

test("turning WireGuard off remains allowed while an exit node is active", async () => {
  const simulator = createServiceSimulator();
  simulator.setWireguard({ enabled: true });
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();

  assert.equal(monitor.getState().conflicts[0].id, "exit_node_with_wireguard");
  const result = await monitor.toggleWireguard();
  assert.equal(result.ok, true);
  assert.equal(monitor.getState().wireguard.enabled, false);
  assert.deepEqual(monitor.getState().conflicts, []);
});

test("AdGuard toggles filtering only, and refuses a stopped or unmanageable service", async () => {
  for (const fixture of [
    adguardFixture({ running: false, protectionEnabled: false }),
    adguardFixture({ manageable: false }),
  ]) {
    const api = createFakeApi();
    api.queue("adguard.status", fixture);
    const monitor = createMonitor(api);
    await monitor.refresh();
    const callsBefore = api.calls.length;

    const result = await monitor.toggleAdguard();
    assert.equal(result.ok, false);
    assert.ok(["not_running", "unavailable"].includes(result.code));
    assert.deepEqual(api.calls.slice(callsBefore), []);
  }

  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const off = await monitor.toggleAdguard();
  assert.deepEqual(off, { ok: true, protectionEnabled: false });
  assert.deepEqual(api.calls.slice(-2), [
    "adguard.protection.disable",
    "adguard.status",
  ]);
  assert.equal(monitor.getState().adguard.protectionEnabled, false);
  assert.equal(monitor.getState().adguard.running, true);

  const on = await monitor.toggleAdguard();
  assert.deepEqual(on, { ok: true, protectionEnabled: true });
  assert.deepEqual(api.calls.slice(-2), [
    "adguard.protection.enable",
    "adguard.status",
  ]);
});

test("exit-node selection accepts only a key from the verified status", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();

  for (const key of ["nNotListed", "bad-key", "", null]) {
    const callsBefore = api.calls.length;
    const result = await monitor.selectExitNode(key);
    assert.equal(result.code, "unknown_node", String(key));
    assert.deepEqual(api.calls.slice(callsBefore), []);
  }
});

test("exit-node selection is refused when Tailscale is not authenticated", async () => {
  const api = createFakeApi();
  api.queue(
    "tailscale.status",
    tailscaleFixture({ authenticated: false, ipv4: null }),
  );
  const monitor = createMonitor(api);
  await monitor.refresh();
  const callsBefore = api.calls.length;

  const result = await monitor.selectExitNode("nAbCd1234");
  assert.equal(result.code, "not_authenticated");
  assert.deepEqual(api.calls.slice(callsBefore), []);
});

test("exit-node selection uses the bounded operation id and confirms with a fresh read", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();

  const result = await monitor.selectExitNode("nAbCd1234");
  assert.equal(result.ok, true);
  assert.deepEqual(result.exitNode, {
    key: "nAbCd1234",
    name: "home-server",
  });
  assert.deepEqual(api.calls.slice(-2), [
    "tailscale.exit.select",
    "tailscale.status",
  ]);
  assert.deepEqual(api.bodies, [
    { operation: "tailscale.exit.select", body: { nodeKey: "nAbCd1234" } },
  ]);
  assert.equal(monitor.getState().tailscale.exitNode.key, "nAbCd1234");
});

test("selecting the exit node already in use does not call the API", async () => {
  const simulator = createServiceSimulator();
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();
  const callsBefore = api.calls.length;

  const result = await monitor.selectExitNode("nAbCd1234");
  assert.deepEqual(result, {
    ok: true,
    unchanged: true,
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  assert.deepEqual(api.calls.slice(callsBefore), []);
});

test("selecting an exit node while WireGuard is on is blocked before the provider", async () => {
  const simulator = createServiceSimulator();
  simulator.setWireguard({ enabled: true });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();
  const callsBefore = api.calls.length;

  const result = await monitor.selectExitNode("nAbCd1234");
  assert.deepEqual(result, { ok: false, code: "conflict" });
  assert.deepEqual(api.calls.slice(callsBefore), []);
});

test("clearing the exit node is always allowed and confirmed", async () => {
  const simulator = createServiceSimulator();
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  simulator.setWireguard({ enabled: true });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();

  const result = await monitor.clearExitNode();
  assert.deepEqual(result, { ok: true, exitNode: null });
  assert.deepEqual(api.calls.slice(-2), [
    "tailscale.exit.clear",
    "tailscale.status",
  ]);
  assert.equal(monitor.getState().tailscale.exitNode, null);
  assert.deepEqual(
    monitor.getState().conflicts.map((conflict) => conflict.id),
    ["remote_access_overlap"],
    "clearing the exit node resolves the route conflict; the dual-service warning remains",
  );
});

test("clearing when no exit node is active does not call the API", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();
  const callsBefore = api.calls.length;

  const result = await monitor.clearExitNode();
  assert.deepEqual(result, {
    ok: true,
    unchanged: true,
    exitNode: null,
  });
  assert.deepEqual(api.calls.slice(callsBefore), []);
});

test("concurrent refreshes never double-call the API", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const api = {
    async runOperation(id) {
      calls.push(id);
      if (calls.length === 1) await gate;
      if (id === "wireguard.status") return wireguardFixture();
      if (id === "adguard.status") return adguardFixture();
      if (id === "tailscale.status") return tailscaleFixture();
      return { applied: true };
    },
  };
  const monitor = createMonitor(api);

  const first = monitor.refresh();
  const second = await monitor.refresh();
  assert.deepEqual(second, { ok: false, code: "busy" });

  release();
  assert.equal((await first).ok, true);
  assert.equal(calls.filter((id) => id === "wireguard.status").length, 1);
});

test("reset clears every reading and conflict", async () => {
  const simulator = createServiceSimulator();
  simulator.setWireguard({ enabled: true });
  simulator.setTailscale({
    exitNode: { key: "nAbCd1234", name: "home-server" },
  });
  const api = createFakeApi({ simulator });
  const monitor = createMonitor(api);
  await monitor.refresh();
  assert.ok(monitor.getState().conflicts.length > 0);

  monitor.reset();
  const state = monitor.getState();
  assert.equal(state.phase, "signed_out");
  assert.equal(state.wireguard, null);
  assert.equal(state.adguard, null);
  assert.equal(state.tailscale, null);
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.lastUpdatedAt, null);
});

test("snapshots are copies that cannot mutate monitor state", async () => {
  const api = createFakeApi();
  const monitor = createMonitor(api);
  await monitor.refresh();

  const state = monitor.getState();
  state.wireguard.peers[0].name = "hacked";
  state.wireguard.peers.length = 0;
  state.tailscale.exitNodes.length = 0;
  state.errors.wireguard = "tampered";
  state.conflicts.push({ id: "fake" });

  const fresh = monitor.getState();
  assert.equal(fresh.wireguard.peers.length, 2);
  assert.equal(fresh.wireguard.peers[0].name, "phone");
  assert.equal(fresh.tailscale.exitNodes.length, 2);
  assert.equal(fresh.errors.wireguard, null);
  assert.deepEqual(fresh.conflicts, []);
});

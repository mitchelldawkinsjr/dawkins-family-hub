import test from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../../web/api.js";
import { createNetworkMonitor } from "../../web/network.js";
import {
  createFakeApi,
  interfaceRow,
  statusFixture,
  trafficFixture,
} from "./helpers.js";

const SIGNED_IN = () => true;

test("the monitor requires an API client and a sign-in predicate", () => {
  assert.throws(() => createNetworkMonitor(), /API client/);
  assert.throws(
    () => createNetworkMonitor({ api: { runOperation() {} }, isSignedIn: "yes" }),
    /isSignedIn/,
  );
});

test("a signed-out monitor never calls the API", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: () => false });
  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().status, null);
});

test("a throwing sign-in predicate fails closed", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({
    api,
    isSignedIn: () => {
      throw new Error("boom");
    },
  });
  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
});

test("a signed-in refresh reads both operations in order and normalizes state", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({
    api,
    isSignedIn: SIGNED_IN,
    now: () => 1_000,
  });

  const result = await monitor.refresh();
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls, ["network.status", "network.traffic"]);

  const state = monitor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.lastUpdatedAt, 1_000);
  assert.equal(state.error, null);
  assert.equal(state.trafficError, null);
  assert.equal(state.stale, false);
  assert.equal(state.busy, false);
  assert.equal(state.connectivity.lan, "up");
  assert.equal(state.connectivity.internet, "online");
  assert.equal(state.connectivity.headline, "Internet is online");
  assert.equal(state.clients.dhcp.length, 1);
  assert.equal(state.clients.wireless.length, 1);
  assert.equal(state.traffic.interfaces[0].baseline, true);
});

test("successive refreshes compute traffic deltas through the real tracker", async () => {
  const api = createFakeApi();
  api.queueStatus(statusFixture());
  api.queueTraffic(
    trafficFixture([interfaceRow("wan", 1_000, 500)], {
      observedAtMs: 1_000,
    }),
  );
  api.queueStatus(statusFixture());
  api.queueTraffic(
    trafficFixture([interfaceRow("wan", 3_000, 1_500)], {
      observedAtMs: 3_000,
    }),
  );

  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  assert.equal((await monitor.refresh()).ok, true);
  assert.equal((await monitor.refresh()).ok, true);

  const wan = monitor.getState().traffic.interfaces[0];
  assert.equal(wan.rxDelta, 2_000);
  assert.equal(wan.txDelta, 1_000);
  assert.equal(wan.rxRate, 1_000);
  assert.equal(wan.txRate, 500);
  assert.equal(wan.reset, false);
});

test("unavailable operations fail closed without a traffic call", async () => {
  for (const code of [
    "operation_not_found",
    "capability_unsupported",
    "firmware_unreachable",
    "firmware_error",
  ]) {
    const api = createFakeApi();
    api.queueStatus(new ApiError(404, code));
    const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

    const result = await monitor.refresh();
    assert.equal(result.ok, false, code);
    assert.equal(result.code, "unavailable", code);
    assert.equal(monitor.getState().phase, "unavailable", code);
    assert.equal(monitor.getState().status, null, code);
    assert.deepEqual(api.calls, ["network.status"], code);
  }
});

test("a lost session during the status read clears all network state", async () => {
  for (const code of ["authentication_required", "session_expired"]) {
    const api = createFakeApi();
    api.queueStatus(new ApiError(401, code));
    const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

    const result = await monitor.refresh();
    assert.deepEqual(result, { ok: false, code: "authentication_required" });
    assert.equal(monitor.getState().phase, "signed_out");
    assert.equal(monitor.getState().status, null);
  }
});

test("a lost session during the traffic read clears all network state", async () => {
  const api = createFakeApi();
  api.queueStatus(statusFixture());
  api.queueTraffic(new ApiError(401, "session_expired"));
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().status, null);
});

test("a transient error keeps the last good reading and marks it stale", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  await monitor.refresh();
  const before = monitor.getState();
  assert.equal(before.phase, "ready");

  api.queueStatus(new ApiError(0, "network_error"));
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, false);
  assert.equal(result.code, "network_error");
  assert.equal(state.phase, "ready");
  assert.equal(state.stale, true);
  assert.equal(state.error, "network_error");
  assert.deepEqual(state.status, before.status);
  assert.deepEqual(state.traffic, before.traffic);
});

test("a malformed status never replaces good evidence or reaches the tracker", async () => {
  let samples = 0;
  const tracker = {
    sample() {
      samples += 1;
      return null;
    },
    reset() {},
    getResetCount: () => 0,
  };
  const api = createFakeApi();
  const monitor = createNetworkMonitor({
    api,
    isSignedIn: SIGNED_IN,
    tracker,
  });
  await monitor.refresh();
  assert.equal(samples, 1);

  api.queueStatus({ lan: "up", wan: {}, internet: {} });
  const callsBefore = api.calls.length;
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_response");
  assert.equal(state.phase, "ready");
  assert.equal(state.stale, true);
  assert.equal(state.error, "invalid_response");
  assert.equal(state.status.lan.status, "up");
  assert.deepEqual(
    api.calls.slice(callsBefore),
    ["network.status"],
    "an untrusted status must stop before the traffic read",
  );
  assert.equal(
    samples,
    1,
    "a rejected reading must not be fed to the traffic tracker",
  );
});

test("a malformed status with no prior reading leaves the card unavailable", async () => {
  const api = createFakeApi();
  api.queueStatus({ lan: { status: "up" }, wan: { status: "up" } });
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

  const result = await monitor.refresh();
  const state = monitor.getState();
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_response");
  assert.equal(state.phase, "unavailable");
  assert.equal(state.status, null);
  assert.deepEqual(api.calls, ["network.status"]);
});

test("a malformed traffic snapshot keeps status but reports the traffic error", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  await monitor.refresh();

  api.queueStatus(statusFixture());
  api.queueTraffic({ interfaces: [interfaceRow("wan", -1, 0)] });
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(result.trafficError, "invalid_response");
  assert.equal(state.phase, "ready");
  assert.equal(state.status.lan.status, "up");
  assert.equal(state.trafficError, "invalid_response");
});

test("an unsupported traffic operation does not hide status", async () => {
  const api = createFakeApi();
  api.queueTraffic(new ApiError(409, "capability_unsupported"));
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

  const result = await monitor.refresh();
  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(result.trafficError, "unavailable");
  assert.equal(state.phase, "ready");
  assert.equal(state.status.lan.status, "up");
  assert.equal(state.traffic, null);
  assert.equal(state.trafficError, "unavailable");
});

test("offline internet with LAN up is represented distinctly in state", async () => {
  const api = createFakeApi();
  api.queueStatus(
    statusFixture({
      wan: { status: "up", ipv4: "203.0.113.7", protocol: "dhcp" },
      internet: { status: "offline", latencyMs: null },
    }),
  );
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  await monitor.refresh();

  const state = monitor.getState();
  assert.equal(state.connectivity.lan, "up");
  assert.equal(state.connectivity.internet, "offline");
  assert.equal(state.connectivity.headline, "Internet is offline");
  assert.match(state.connectivity.detail, /Family Wi-Fi is still up/);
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
      if (id === "network.status") return statusFixture();
      return trafficFixture([interfaceRow("wan", 1_000, 500)]);
    },
  };
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });

  const first = monitor.refresh();
  const second = await monitor.refresh();
  assert.deepEqual(second, { ok: false, code: "busy" });

  release();
  assert.equal((await first).ok, true);
  assert.equal(calls.filter((id) => id === "network.status").length, 1);
});

test("reset clears data and the traffic baseline", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  await monitor.refresh();
  assert.equal(monitor.getState().phase, "ready");

  monitor.reset();
  const state = monitor.getState();
  assert.equal(state.phase, "signed_out");
  assert.equal(state.status, null);
  assert.equal(state.traffic, null);
  assert.equal(state.clients.dhcp.length, 0);
  assert.equal(state.lastUpdatedAt, null);
});

test("snapshots are copies that cannot mutate monitor state", async () => {
  const api = createFakeApi();
  const monitor = createNetworkMonitor({ api, isSignedIn: SIGNED_IN });
  await monitor.refresh();

  const state = monitor.getState();
  state.status.lan.status = "down";
  state.clients.dhcp.length = 0;
  state.traffic.interfaces.length = 0;

  const fresh = monitor.getState();
  assert.equal(fresh.status.lan.status, "up");
  assert.equal(fresh.clients.dhcp.length, 1);
  assert.equal(fresh.traffic.interfaces.length, 1);
});

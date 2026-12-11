import test from "node:test";
import assert from "node:assert/strict";

import { createMediaMonitor } from "../../web/family/portal.js";
import {
  mediaFixture,
  unavailableMediaFixture,
  createFakeApi,
} from "./helpers.js";

test("no session means no operation is called", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({ api, isSignedIn: () => false });

  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().media, null);
});

test("a throwing session predicate fails closed without an API call", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({
    api,
    isSignedIn: () => {
      throw new Error("boom");
    },
  });

  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.deepEqual(api.calls, []);
});

test("an authenticated read normalizes media and only calls media.status", async () => {
  let clock = 1_000_000;
  const api = createFakeApi();
  const monitor = createMediaMonitor({
    api,
    isSignedIn: () => true,
    now: () => clock,
  });

  const result = await monitor.refresh();
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls, ["media.status"]);

  const state = monitor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.error, null);
  assert.equal(state.stale, false);
  assert.equal(state.lastUpdatedAt, clock);
  assert.equal(state.media.usb.volumes[0].label, "Cinema");
  assert.equal(state.media.cinema.smb.share, "Cinema");

  // The monitor is read-only: there is no mutation surface at all.
  for (const name of Object.keys(monitor)) {
    assert.doesNotMatch(
      name,
      /start|stop|restart|enable|disable|toggle|apply|delete|write/i,
    );
  }
});

test("available:false is a supported, non-error reading", async () => {
  const api = createFakeApi({ media: unavailableMediaFixture() });
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  const result = await monitor.refresh();
  assert.equal(result.ok, true);

  const state = monitor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.media.available, false);
  assert.equal(state.media.usb.state, "unavailable");
  assert.equal(state.media.cinema.smb.available, false);
});

test("a substituted or malformed payload is refused and never replaces a good reading", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  assert.equal((await monitor.refresh()).ok, true);
  const good = monitor.getState().media;

  api.queueMedia({ available: true, usb: { state: "ready", volumes: [] } });
  const result = await monitor.refresh();

  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_response");
  const state = monitor.getState();
  assert.equal(state.media.usb.volumes[0].label, good.usb.volumes[0].label);
  assert.equal(state.stale, true);
  assert.equal(state.error, "invalid_response");
});

test("unavailable operations fail closed and keep instructions usable", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  api.queueMedia(
    Object.assign(new Error("unknown operation"), {
      code: "operation_not_found",
    }),
  );
  const result = await monitor.refresh();

  assert.equal(result.ok, false);
  assert.equal(result.code, "unavailable");
  assert.equal(monitor.getState().phase, "unavailable");
  assert.equal(monitor.getState().media, null);
  assert.equal(monitor.getState().error, "unavailable");
});

test("a transport failure is normalized, not echoed", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });
  api.queueMedia(
    Object.assign(new Error("/etc/secret"), { code: "network_error" }),
  );

  const result = await monitor.refresh();
  assert.equal(result.ok, false);
  assert.equal(result.code, "network_error");
  assert.equal(monitor.getState().error, "network_error");
  assert.doesNotMatch(JSON.stringify(monitor.getState()), /\/etc\/secret/);
});

test("a revoked session clears the monitor and stops further reads", async () => {
  const api = createFakeApi();
  let signedIn = true;
  const monitor = createMediaMonitor({ api, isSignedIn: () => signedIn });

  assert.equal((await monitor.refresh()).ok, true);
  const calls = api.calls.length;

  signedIn = false;
  const result = await monitor.refresh();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().media, null);
  assert.equal(api.calls.length, calls);
});

test("a server-side session loss is normalized and clears media", async () => {
  const api = createFakeApi();
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  assert.equal((await monitor.refresh()).ok, true);
  api.queueMedia(
    Object.assign(new Error("expired"), { code: "session_expired" }),
  );
  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().media, null);
});

test("reset drops all normalized state", async () => {
  const api = createFakeApi({ media: mediaFixture() });
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  await monitor.refresh();
  monitor.reset();

  assert.deepEqual(monitor.getState(), {
    phase: "signed_out",
    media: null,
    error: null,
    lastUpdatedAt: null,
    stale: false,
    busy: false,
  });
});

test("a busy monitor refuses a concurrent refresh without a second read", async () => {
  const api = createFakeApi();
  let release;
  api.queueMedia(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            available: false,
          });
      }),
  );
  const monitor = createMediaMonitor({ api, isSignedIn: () => true });

  const first = monitor.refresh();
  const second = await monitor.refresh();
  assert.deepEqual(second, { ok: false, code: "busy" });
  release();
  await first;
  assert.deepEqual(api.calls, ["media.status"]);
});

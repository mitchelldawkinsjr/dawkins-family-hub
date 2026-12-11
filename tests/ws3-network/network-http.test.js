import test from "node:test";
import assert from "node:assert/strict";

import { createApiClient } from "../../web/api.js";
import { createNetworkMonitor } from "../../web/network.js";
import { startPreviewServer } from "../../web/serve.mjs";
import {
  baseConfig,
  request,
  signIn,
  TEST_PASSWORD,
  TEST_USER,
} from "../helpers/service.js";
import {
  createCookieFetch,
  createNetworkSimulator,
  statusFixture,
  trafficFixture,
} from "./helpers.js";

async function startPreview(overrides = {}) {
  return startPreviewServer({
    port: 0,
    config: baseConfig(),
    ...overrides,
  });
}

function operationPath(id) {
  return `/api/operations/${id}`;
}

async function signedInMonitor(preview, { clock = () => 1_000_000 } = {}) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(TEST_USER, TEST_PASSWORD);
  assert.equal(session.user, TEST_USER, "sign-in must succeed for the fixture");
  const monitor = createNetworkMonitor({
    api,
    isSignedIn: () => true,
    now: clock,
  });
  return { jar, api, monitor };
}

test("without injected providers the network operations are unknown", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const response = await request(preview.url, operationPath("network.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });

  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, "operation_not_found");
  assert.deepEqual(preview.adapter.calls, []);
});

test("against the real WS1 app the monitor fails closed with no adapter call", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const before = preview.adapter.calls.length;
  const result = await monitor.refresh();

  assert.equal(result.ok, false);
  assert.equal(result.code, "unavailable");
  assert.equal(monitor.getState().phase, "unavailable");
  assert.equal(monitor.getState().status, null);
  assert.equal(preview.adapter.calls.length, before);
});

test("unauthenticated, stale-cookie, bad-CSRF, and wrong-method requests never call the provider", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    networkProvider: async () => {
      calls += 1;
      return statusFixture();
    },
    trafficProvider: async () => {
      calls += 1;
      return trafficFixture([
        { id: "wan", rxBytes: 1_000, txBytes: 500 },
      ]);
    },
  });
  t.after(() => preview.close());

  for (const path of ["network.status", "network.traffic"]) {
    const unauthenticated = await request(preview.url, operationPath(path), {
      method: "POST",
      body: {},
    });
    assert.equal(unauthenticated.status, 401, path);
    assert.equal(unauthenticated.json.error.code, "authentication_required");

    const stale = await request(preview.url, operationPath(path), {
      method: "POST",
      cookie: "hub_session=stale-token",
      body: {},
    });
    assert.equal(stale.status, 401, path);
  }

  const login = await signIn(preview.url);
  for (const csrf of [undefined, "wrong-token"]) {
    const response = await request(
      preview.url,
      operationPath("network.status"),
      { method: "POST", cookie: login.sessionCookie, csrf, body: {} },
    );
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, "csrf_invalid");
  }

  const wrongMethod = await request(
    preview.url,
    operationPath("network.status"),
    { method: "GET", cookie: login.sessionCookie },
  );
  assert.equal(wrongMethod.status, 405);

  assert.equal(calls, 0, "no provider may run before the full guard passes");
});

test("an authenticated read returns the provider result and no request data", async (t) => {
  const contexts = [];
  const preview = await startPreview({
    networkProvider: async (context) => {
      contexts.push(context);
      return statusFixture();
    },
  });
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const hostileBody = {
    command: "reboot",
    iface: "$(rm -rf /)",
    shell: "; cat /etc/passwd",
  };
  const response = await request(preview.url, operationPath("network.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: hostileBody,
  });

  assert.equal(response.status, 200);
  assert.equal(response.json.operation, "network.status");
  assert.equal(response.json.result.lan.status, "up");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  assert.equal(contexts.length, 1);
  assert.deepEqual(Object.keys(contexts[0]).sort(), ["now", "session"]);
  assert.equal(contexts[0].session.user, TEST_USER);
  for (const value of Object.values(hostileBody)) {
    assert.ok(
      !JSON.stringify(contexts[0].session).includes(value),
      "request data must not reach the provider",
    );
  }
  assert.deepEqual(preview.adapter.calls, []);
});

test("a hostile traffic body cannot substitute counters", async (t) => {
  let received = null;
  const preview = await startPreview({
    trafficProvider: async (context) => {
      received = context;
      return trafficFixture([
        { id: "wan", rxBytes: 1_000, txBytes: 500 },
      ]);
    },
  });
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const response = await request(preview.url, operationPath("network.traffic"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: { interfaces: [{ id: "wan", rxBytes: 999_999_999 }] },
  });

  assert.equal(response.status, 200);
  assert.equal(response.json.result.interfaces[0].rxBytes, 1_000);
  assert.deepEqual(Object.keys(received).sort(), ["now", "session"]);
});

test("malformed and oversized bodies are refused before the provider", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    networkProvider: async () => {
      calls += 1;
      return statusFixture();
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const invalidJson = await request(preview.url, operationPath("network.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    rawBody: "{not json",
    headers: { "content-type": "application/json" },
  });
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.json.error.code, "invalid_json");

  const oversized = await request(preview.url, operationPath("network.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    rawBody: JSON.stringify({ padding: "x".repeat(20_000) }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.error.code, "body_too_large");

  assert.equal(calls, 0);
});

test("a provider failure is normalized to 502 without leaking details", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    networkProvider: async () => {
      calls += 1;
      throw new Error("internal router path /etc/secret");
    },
    trafficProvider: async () => null,
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const failed = await request(preview.url, operationPath("network.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.code, "firmware_error");
  assert.doesNotMatch(failed.text, /\/etc\/secret/);

  const empty = await request(preview.url, operationPath("network.traffic"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(empty.status, 502);
  assert.equal(empty.json.error.code, "firmware_error");
  assert.equal(calls, 1);
});

test("the network modules are served from the static allowlist, serve.mjs is not", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  for (const path of ["/network.js", "/network-view.js"]) {
    const response = await fetch(`${preview.url}${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /text\/javascript/);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  const server = await fetch(`${preview.url}/serve.mjs`);
  assert.equal(server.status, 404);
});

test("end-to-end: deltas, then a counter reset, through the real HTTP entry point", async (t) => {
  let clock = 1_000_000;
  const simulator = createNetworkSimulator({
    now: () => clock,
    resetOnCall: 3,
  });
  const preview = await startPreview({
    networkProvider: () => simulator.status(),
    trafficProvider: () => simulator.traffic(),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview, { clock: () => clock });

  const first = await monitor.refresh();
  assert.equal(first.ok, true);
  assert.ok(simulator.statusCalls >= 1);
  assert.equal(simulator.trafficCalls, 1);
  assert.equal(monitor.getState().traffic.interfaces[0].baseline, true);

  clock += 1_000;
  const second = await monitor.refresh();
  assert.equal(second.ok, true);
  const wanAfterSecond = monitor
    .getState()
    .traffic.interfaces.find((row) => row.id === "wan");
  assert.equal(wanAfterSecond.reset, false);
  assert.ok(wanAfterSecond.rxDelta > 0);
  assert.ok(wanAfterSecond.rxRate > 0);
  assert.equal(monitor.getState().traffic.resetCount, 0);

  clock += 1_000;
  const third = await monitor.refresh();
  assert.equal(third.ok, true);
  const afterReset = monitor.getState().traffic;
  assert.equal(afterReset.reset, true);
  assert.equal(afterReset.resetCount, 3, "one reset per interface");
  for (const iface of afterReset.interfaces) {
    assert.equal(iface.reset, true);
    assert.equal(iface.rxDelta, null);
    assert.equal(iface.rxRate, null);
  }

  assert.equal(preview.adapter.calls.length, 0);
});

test("end-to-end: internet offline stays distinct from LAN up", async (t) => {
  const simulator = createNetworkSimulator({ wanOnline: false });
  const preview = await startPreview({
    networkProvider: () => simulator.status(),
    trafficProvider: () => simulator.traffic(),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const result = await monitor.refresh();
  assert.equal(result.ok, true);

  const state = monitor.getState();
  assert.equal(state.status.lan.status, "up");
  assert.equal(state.status.internet.status, "offline");
  assert.equal(state.connectivity.headline, "Internet is offline");
  assert.match(state.connectivity.detail, /Family Wi-Fi is still up/);
});

test("end-to-end: substituted status evidence is refused", async (t) => {
  const preview = await startPreview({
    networkProvider: async () => ({
      lan: "up",
      wan: 1,
      internet: "online",
    }),
    trafficProvider: () => trafficFixture([{ id: "wan", rxBytes: 1, txBytes: 1 }]),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_response");
  assert.equal(state.status, null);
  assert.equal(state.phase, "unavailable");
  assert.equal(state.connectivity.headline, "Network status unavailable");
});

test("end-to-end: unknown traffic interfaces are refused, status survives", async (t) => {
  const preview = await startPreview({
    networkProvider: () => statusFixture(),
    trafficProvider: () => ({
      interfaces: [{ id: "eth9", rxBytes: 1, txBytes: 2 }],
    }),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const result = await monitor.refresh();

  const state = monitor.getState();
  assert.equal(result.ok, true);
  assert.equal(result.trafficError, "invalid_response");
  assert.equal(state.status.lan.status, "up");
  assert.equal(state.traffic, null);
  assert.equal(state.trafficError, "invalid_response");
});

test("end-to-end: a revoked session clears the monitor and stops provider calls", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    networkProvider: async () => {
      calls += 1;
      return statusFixture();
    },
    trafficProvider: async () => {
      calls += 1;
      return trafficFixture([{ id: "wan", rxBytes: 1, txBytes: 1 }]);
    },
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  assert.equal((await monitor.refresh()).ok, true);
  const callsBefore = calls;

  preview.sessions.clear();
  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().status, null);
  assert.equal(calls, callsBefore, "the provider must not run without a session");
});

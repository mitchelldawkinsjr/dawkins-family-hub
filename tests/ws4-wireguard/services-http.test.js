import test from "node:test";
import assert from "node:assert/strict";

import { createApiClient } from "../../web/api.js";
import { createServiceMonitor } from "../../web/services.js";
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
  createServiceSimulator,
  wireguardFixture,
} from "./helpers.js";

const WS4_OPERATIONS = [
  "wireguard.status",
  "wireguard.enable",
  "wireguard.disable",
  "adguard.status",
  "adguard.protection.enable",
  "adguard.protection.disable",
  "tailscale.status",
  "tailscale.exit.clear",
  "tailscale.exit.select",
];

function operationPath(id) {
  return `/api/operations/${id}`;
}

async function startPreview(overrides = {}) {
  return startPreviewServer({
    port: 0,
    config: baseConfig(),
    ...overrides,
  });
}

async function signedInMonitor(preview, { clock = () => 1_000 } = {}) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(TEST_USER, TEST_PASSWORD);
  assert.equal(session.user, TEST_USER, "sign-in must succeed for the fixture");
  const monitor = createServiceMonitor({
    api,
    isSignedIn: () => true,
    now: clock,
  });
  return { jar, api, monitor };
}

function previewWithSimulator(simulator) {
  return startPreview(simulator.providers());
}

test("without injected providers every WS4 operation is unknown", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  for (const id of WS4_OPERATIONS) {
    const response = await request(preview.url, operationPath(id), {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    });
    assert.equal(response.status, 404, id);
    assert.equal(response.json.error.code, "operation_not_found", id);
  }
  assert.deepEqual(preview.adapter.calls, []);
});

test("against the real WS1 app the monitor fails closed with no adapter call", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const before = preview.adapter.calls.length;
  const result = await monitor.refresh();

  assert.equal(result.ok, false);
  assert.equal(monitor.getState().phase, "unavailable");
  assert.equal(monitor.getState().wireguard, null);
  assert.equal(monitor.getState().errors.wireguard, "unavailable");
  assert.equal(preview.adapter.calls.length, before);
});

test("unauthenticated, stale-cookie, bad-CSRF, and wrong-method requests never call a provider", async (t) => {
  const spies = [];
  const instrumented = createServiceSimulator();
  const wrapped = instrumented.providers();
  const preview = await startPreview({
    wireguardProvider: async (context) => {
      spies.push("wireguard.status");
      return wrapped.wireguardProvider(context);
    },
    wireguardToggleProvider: async (context) => {
      spies.push(context.operationId);
      return wrapped.wireguardToggleProvider(context);
    },
    adguardProvider: async (context) => {
      spies.push("adguard.status");
      return wrapped.adguardProvider(context);
    },
    adguardToggleProvider: async (context) => {
      spies.push(context.operationId);
      return wrapped.adguardToggleProvider(context);
    },
    tailscaleProvider: async (context) => {
      spies.push("tailscale.status");
      return wrapped.tailscaleProvider(context);
    },
    tailscaleExitNodeProvider: async (context) => {
      spies.push(context.operationId);
      return wrapped.tailscaleExitNodeProvider(context);
    },
  });
  t.after(() => preview.close());

  for (const id of [
    "wireguard.status",
    "wireguard.enable",
    "adguard.status",
    "tailscale.status",
    "tailscale.exit.select",
  ]) {
    const unauthenticated = await request(preview.url, operationPath(id), {
      method: "POST",
      body: { nodeKey: "nAbCd1234" },
    });
    assert.equal(unauthenticated.status, 401, id);
    assert.equal(unauthenticated.json.error.code, "authentication_required");

    const stale = await request(preview.url, operationPath(id), {
      method: "POST",
      cookie: "hub_session=stale-token",
      body: {},
    });
    assert.equal(stale.status, 401, id);
  }

  const login = await signIn(preview.url);
  for (const csrf of [undefined, "wrong-token"]) {
    const response = await request(
      preview.url,
      operationPath("wireguard.enable"),
      {
        method: "POST",
        cookie: login.sessionCookie,
        csrf,
        body: {},
      },
    );
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, "csrf_invalid");
  }

  const wrongMethod = await request(
    preview.url,
    operationPath("wireguard.status"),
    { method: "GET", cookie: login.sessionCookie },
  );
  assert.equal(wrongMethod.status, 405);

  // Schema refusals: the provider must never run for a bad body.
  for (const body of [
    {},
    { nodeKey: "bad-key" },
    { nodeKey: "../x" },
    { nodeKey: "x".repeat(65) },
    { nodeKey: 7 },
    { nodeKey: "nAbCd1234", operation: "tailscale.exit.clear" },
    ["nAbCd1234"],
    null,
  ]) {
    const refused = await request(
      preview.url,
      operationPath("tailscale.exit.select"),
      {
        method: "POST",
        cookie: login.sessionCookie,
        csrf: login.csrf,
        body,
      },
    );
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal(refused.json.error.code, "invalid_request");
  }

  // The retired dynamic id is not routed.
  const retired = await request(
    preview.url,
    "/api/operations/tailscale.exit.use.nAbCd1234",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );
  assert.equal(retired.status, 404);

  assert.deepEqual(spies, [], "no provider may run before the full guard passes");
  assert.deepEqual(preview.adapter.calls, []);
});

test("an authenticated read returns the provider result and ignores the body", async (t) => {
  const contexts = [];
  const preview = await startPreview({
    wireguardProvider: async (context) => {
      contexts.push(context);
      return wireguardFixture();
    },
  });
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const hostile = {
    command: "reboot",
    interface: "$(rm -rf /)",
    shell: "; cat /etc/passwd",
    enabled: true,
  };
  const response = await request(
    preview.url,
    operationPath("wireguard.status"),
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: hostile,
    },
  );

  assert.equal(response.status, 200);
  assert.equal(response.json.operation, "wireguard.status");
  assert.equal(response.json.result.enabled, false);
  assert.equal(response.headers.get("cache-control"), "no-store");

  assert.equal(contexts.length, 1);
  assert.deepEqual(Object.keys(contexts[0]).sort(), [
    "now",
    "operationId",
    "session",
  ]);
  assert.equal(contexts[0].operationId, "wireguard.status");
  assert.equal(contexts[0].session.user, TEST_USER);
  for (const value of Object.values(hostile)) {
    assert.ok(
      !JSON.stringify(contexts[0].session).includes(String(value)),
      "request data must not reach the provider",
    );
  }
  assert.deepEqual(preview.adapter.calls, []);
});

test("the exit-node select body reaches the provider as exactly { nodeKey }", async (t) => {
  const received = [];
  const preview = await startPreview({
    tailscaleExitNodeProvider: async (context) => {
      received.push(context);
      return { applied: true };
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const response = await request(
    preview.url,
    "/api/operations/tailscale.exit.select",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: { nodeKey: "nAbCd1234" },
    },
  );

  assert.equal(response.status, 200);
  assert.equal(received.length, 1);
  assert.equal(received[0].nodeKey, "nAbCd1234");
  assert.equal(received[0].operationId, "tailscale.exit.select");
});

test("malformed and oversized bodies are refused before the provider", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    wireguardProvider: async () => {
      calls += 1;
      return wireguardFixture();
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const invalidJson = await request(
    preview.url,
    operationPath("wireguard.status"),
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      rawBody: "{not json",
      headers: { "content-type": "application/json" },
    },
  );
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.json.error.code, "invalid_json");

  const oversized = await request(
    preview.url,
    operationPath("wireguard.status"),
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      rawBody: JSON.stringify({ padding: "x".repeat(20_000) }),
      headers: { "content-type": "application/json" },
    },
  );
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.error.code, "body_too_large");
  assert.equal(calls, 0);
});

test("a provider failure is normalized to 502 without leaking details", async (t) => {
  const preview = await startPreview({
    wireguardProvider: async () => {
      throw new Error("internal router path /etc/secret");
    },
    adguardProvider: async () => null,
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const failed = await request(preview.url, operationPath("wireguard.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.code, "firmware_error");
  assert.doesNotMatch(failed.text, /\/etc\/secret/);

  const empty = await request(preview.url, operationPath("adguard.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(empty.status, 502);
  assert.equal(empty.json.error.code, "firmware_error");
});

test("end-to-end: status, WireGuard and AdGuard toggles through the real HTTP entry point", async (t) => {
  const simulator = createServiceSimulator();
  const preview = await previewWithSimulator(simulator);
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const first = await monitor.refresh();
  assert.equal(first.ok, true);
  assert.equal(monitor.getState().wireguard.enabled, false);
  assert.equal(monitor.getState().adguard.protectionEnabled, true);

  const wg = await monitor.toggleWireguard();
  assert.deepEqual(wg, { ok: true, enabled: true });
  assert.equal(monitor.getState().wireguard.enabled, true);

  const ad = await monitor.toggleAdguard();
  assert.deepEqual(ad, { ok: true, protectionEnabled: false });
  assert.equal(monitor.getState().adguard.running, true);
  assert.doesNotMatch(JSON.stringify(monitor.getState()), /MUST-NOT-RENDER/);
  assert.deepEqual(preview.adapter.calls, []);
});

test("end-to-end: exit-node selection, conflict block, and clear", async (t) => {
  const simulator = createServiceSimulator();
  const preview = await previewWithSimulator(simulator);
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  await monitor.refresh();

  const selected = await monitor.selectExitNode("nAbCd1234");
  assert.equal(selected.ok, true);
  assert.equal(monitor.getState().tailscale.exitNode.key, "nAbCd1234");
  assert.deepEqual(
    monitor.getState().conflicts.map((conflict) => conflict.severity),
    [],
  );

  const blocked = await monitor.toggleWireguard();
  assert.deepEqual(blocked, { ok: false, code: "conflict" });
  assert.equal(monitor.getState().wireguard.enabled, false);

  const cleared = await monitor.clearExitNode();
  assert.equal(cleared.ok, true);
  assert.equal(monitor.getState().tailscale.exitNode, null);

  const enabled = await monitor.toggleWireguard();
  assert.equal(enabled.ok, true);
  assert.equal(monitor.getState().wireguard.enabled, true);
});

test("end-to-end: substituted status evidence disables the mutation path", async (t) => {
  let toggles = 0;
  const preview = await startPreview({
    wireguardProvider: async () => ({
      available: true,
      enabled: "yes",
      manageable: true,
      privateKey: "MUST-NOT-RENDER",
    }),
    wireguardToggleProvider: async () => {
      toggles += 1;
      return { applied: true };
    },
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  await monitor.refresh();
  assert.equal(monitor.getState().wireguard, null);
  assert.equal(
    monitor.getState().errors.wireguard,
    "invalid_response",
  );

  const result = await monitor.toggleWireguard();
  assert.equal(result.ok, false);
  assert.equal(result.code, "unavailable");
  assert.equal(toggles, 0, "the mutation callback must never run");
});

test("a revoked session clears the monitor and stops provider calls", async (t) => {
  const simulator = createServiceSimulator();
  const preview = await previewWithSimulator(simulator);
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  assert.equal((await monitor.refresh()).ok, true);

  preview.sessions.clear();
  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().wireguard, null);
});

test("the WS4 modules are served from the static allowlist, serve.mjs is not", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  for (const path of ["/services.js", "/services-view.js"]) {
    const response = await fetch(`${preview.url}${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /text\/javascript/);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  const server = await fetch(`${preview.url}/serve.mjs`);
  assert.equal(server.status, 404);
});

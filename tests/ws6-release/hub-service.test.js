// WS6 integration: the deployed LAN service entry point.
//
// These tests start the real integrated server and drive it over HTTP. They
// prove the static allowlist, the WS1 auth/CSRF/allowlist/capability pipeline,
// LAN-only bind validation, and fail-closed answers for operations that are not
// wired yet. They never reach a router.

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  assertBindHost,
  isLoopbackBind,
  startHubService,
} from "../../web/hub-service.mjs";
import { baseConfig, request, signIn } from "../helpers/service.js";

async function start(overrides = {}) {
  return startHubService({
    port: 0,
    host: "127.0.0.1",
    config: baseConfig(),
    logger: { error: () => {} },
    ...overrides,
  });
}

test("hub service binds loopback and serves the dashboard and family allowlist", async (t) => {
  const hub = await start();
  t.after(() => hub.close());

  assert.equal(hub.server.address().address, "127.0.0.1");
  assert.ok(hub.port > 0);
  assert.equal(hub.url, `http://127.0.0.1:${hub.port}`);

  const home = await fetch(`${hub.url}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(home.headers.get("cache-control"), "no-store");
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  assert.equal(home.headers.get("x-frame-options"), "DENY");

  const family = await fetch(`${hub.url}/family/`);
  assert.equal(family.status, 200);
  const familyBody = await family.text();
  assert.match(familyBody, /Little Sprouts/);

  const stylesheet = await fetch(`${hub.url}/styles.css`);
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get("content-type"), /text\/css/);
});

test("hub service refuses WAN, public, hostname and unspecified binds", async () => {
  for (const host of ["0.0.0.0", "::", "203.0.113.7", "8.8.8.8", "example.com"]) {
    assert.throws(() => assertBindHost(host), /no WAN listener/, host);
    await assert.rejects(
      () => startHubService({ host, port: 0, config: baseConfig() }),
      /no WAN listener|private LAN/,
      host,
    );
  }
  assert.equal(isLoopbackBind("127.0.0.1"), true);
  assert.equal(isLoopbackBind("::1"), true);
  assert.equal(isLoopbackBind("localhost"), true);
  assert.equal(isLoopbackBind("192.168.8.1"), false);
});

test("a private LAN bind needs the explicit opt-in", async () => {
  assert.throws(
    () => assertBindHost("192.168.8.1"),
    /HUB_ALLOW_LAN_BIND=true/,
  );
  assert.equal(
    assertBindHost("192.168.8.1", { allowLanBind: true }),
    "192.168.8.1",
  );
  await assert.rejects(
    () =>
      startHubService({
        host: "192.168.8.1",
        port: 0,
        config: baseConfig(),
      }),
    /HUB_ALLOW_LAN_BIND=true/,
  );
});

test("hub service refuses a non-mock adapter", async () => {
  await assert.rejects(
    () =>
      startHubService({
        host: "127.0.0.1",
        port: 0,
        config: { ...baseConfig(), adapter: "live" },
      }),
    /mock adapter/,
  );
});

test("an authenticated read succeeds through the real allowlist and adapter", async (t) => {
  const hub = await start();
  t.after(() => hub.close());

  const login = await signIn(hub.url);
  assert.equal(login.status, 200);
  assert.ok(login.sessionCookie);
  assert.ok(login.csrf);

  const capabilities = await request(hub.url, "/api/capabilities", {
    cookie: login.sessionCookie,
  });
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.json.capabilities["system.status"], "supported");

  const status = await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(status.status, 200);
  assert.equal(status.json.operation, "system.status");
  assert.equal(status.json.result.hostname, "family-hub-mock");
  // /api/capabilities and the operation both run a fresh probe.
  assert.deepEqual(hub.adapter.calls.slice(-2), [
    "probeCapabilities",
    "readSystemStatus",
  ]);
});

test("unauthenticated and CSRF refusals never reach the adapter", async (t) => {
  const hub = await start();
  t.after(() => hub.close());

  const anonymous = await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    body: {},
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.json.error.code, "authentication_required");

  const login = await signIn(hub.url);
  const missingCsrf = await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    cookie: login.sessionCookie,
    body: {},
  });
  assert.equal(missingCsrf.status, 403);
  assert.equal(missingCsrf.json.error.code, "csrf_invalid");

  const wrongCsrf = await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: "not-the-token",
    body: {},
  });
  assert.equal(wrongCsrf.status, 403);
  assert.equal(wrongCsrf.json.error.code, "csrf_invalid");

  assert.equal(hub.adapter.calls.length, 0);
  assert.equal(hub.adapter.probeCalls, 0);
});

test("unwired and unknown operations fail closed without a probe", async (t) => {
  const hub = await start();
  t.after(() => hub.close());

  const login = await signIn(hub.url);
  for (const operation of [
    "wifi.credentials",
    "network.status",
    "network.traffic",
    "media.status",
    "wireguard.status",
    "adblock.status",
    "reboot",
  ]) {
    const response = await request(hub.url, `/api/operations/${operation}`, {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    });
    assert.equal(response.status, 404, operation);
    assert.equal(response.json.error.code, "operation_not_found", operation);
  }

  // The preview-only providers are not mounted on the deployed service.
  assert.equal(hub.adapter.calls.length, 0);
  assert.equal(hub.adapter.probeCalls, 0);
});

test("an unsupported capability fails closed before the mutation", async (t) => {
  const config = baseConfig();
  const hub = await start({ config });
  t.after(() => hub.close());
  hub.adapter.setCapabilities({
    "system.status": "supported",
    "wifi.status": "supported",
  });

  const login = await signIn(hub.url);
  const response = await request(hub.url, "/api/operations/wifi.restart", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(response.status, 409);
  assert.equal(response.json.error.code, "capability_unsupported");
  assert.equal(hub.adapter.wifiRestarts, 0);
  assert.ok(!hub.adapter.calls.includes("restartWifi"));
});

test("static serving never exposes the service, config or repository", async (t) => {
  const hub = await start();
  t.after(() => hub.close());

  for (const path of [
    "/serve.mjs",
    "/hub-service.mjs",
    "/deploy.mjs",
    "/README.md",
    "/package.json",
    "/travel/",
    "/travel/index.html",
    "/node_modules/",
  ]) {
    const response = await fetch(`${hub.url}${path}`);
    assert.equal(response.status, 404, path);
  }

  const traversal = await fetch(
    `${hub.url}/%2e%2e%2fserver%2fconfig.js`,
  );
  assert.equal(traversal.status, 404);
  const body = await traversal.text();
  assert.ok(!body.includes("HUB_ADMIN"));

  const absolute = await fetch(`${hub.url}/etc/passwd`);
  assert.equal(absolute.status, 404);
  assert.ok(!(await absolute.text()).includes("root:"));

  const post = await fetch(`${hub.url}/`, { method: "POST" });
  assert.equal(post.status, 405);
});

test("the service never logs credentials, bodies or peer addresses", async (t) => {
  const captured = [];
  const hub = await start({
    logger: {
      error: (...args) => captured.push(args.join(" ")),
      info: (...args) => captured.push(args.join(" ")),
    },
    config: baseConfig(),
  });
  t.after(() => hub.close());

  const login = await signIn(hub.url);
  await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  await request(hub.url, "/api/session", {
    method: "POST",
    body: { username: "admin", password: "wrong-and-secret" },
  });
  await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    body: { shell: "rm -rf /" },
  });

  assert.deepEqual(captured, []);
});

test("the service source imports the real pipeline, not preview providers", async () => {
  const source = await readFile(
    new URL("../../web/hub-service.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /createApp/);
  assert.match(source, /server\/app\.js/);
  assert.doesNotMatch(source, /networkProvider|mediaProvider|wireguardProvider/);
  assert.doesNotMatch(source, /node:child_process/);
  assert.doesNotMatch(source, /\beval\s*\(/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createMockAdapter } from "../server/adapters/mock.js";
import { request, signIn, startTestService } from "./helpers/service.js";

test("unknown operations are rejected without probing or executing the adapter", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/reboot-router",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );

  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, "operation_not_found");
  assert.deepEqual(service.adapter.calls, []);
});

test("unsupported capabilities fail closed and never invoke the mutation", async (t) => {
  const adapter = createMockAdapter({
    capabilities: {
      "system.status": "supported",
      "wifi.status": "supported",
      "wifi.restart": "unsupported",
    },
  });
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );

  assert.equal(response.status, 409);
  assert.equal(response.json.error.code, "capability_unsupported");
  assert.equal(adapter.wifiRestarts, 0);
  assert.ok(!adapter.calls.includes("restartWifi"));
  assert.ok(adapter.calls.includes("probeCapabilities"));
});

test("non-supported capability values are treated as unsupported", async (t) => {
  const adapter = createMockAdapter({
    capabilities: { "wifi.restart": "yes-please" },
  });
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );

  assert.equal(response.status, 409);
  assert.equal(adapter.wifiRestarts, 0);
});

test("stale supported evidence does not authorize a later mutation", async (t) => {
  const adapter = createMockAdapter();
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const first = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );
  assert.equal(first.status, 200);
  assert.equal(adapter.wifiRestarts, 1);

  // Firmware profile changes to no longer support the operation. The next
  // request must re-probe and refuse rather than reuse the earlier result.
  adapter.setCapabilities({
    "system.status": "supported",
    "wifi.status": "supported",
    "wifi.restart": "unsupported",
  });

  const second = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );
  assert.equal(second.status, 409);
  assert.equal(second.json.error.code, "capability_unsupported");
  assert.equal(adapter.wifiRestarts, 1);
});

test("firmware probe failure fails closed", async (t) => {
  const adapter = createMockAdapter({ failProbe: true });
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );

  assert.equal(response.status, 503);
  assert.equal(response.json.error.code, "firmware_unreachable");
  assert.equal(adapter.wifiRestarts, 0);
});

test("capabilities endpoint reports probe failure without leaking errors", async (t) => {
  const adapter = createMockAdapter({ failProbe: true });
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(service.baseUrl, "/api/capabilities", {
    cookie: login.sessionCookie,
  });

  assert.equal(response.status, 200);
  assert.equal(response.json.reachable, false);
  assert.equal(response.json.capabilities["wifi.restart"], "unsupported");
  assert.ok(!response.text.includes("mock firmware probe failed"));
});

test("request bodies cannot inject commands or arguments into adapter calls", async (t) => {
  const adapter = createMockAdapter();
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const canary = join(
    tmpdir(),
    `dawkins-hub-injection-canary-${process.pid}-${Date.now()}`,
  );
  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {
        command: `touch ${canary}`,
        argv: [";", "rm", "-rf", "/"],
        operation: "shell.exec",
      },
    },
  );

  assert.equal(response.status, 200);
  assert.equal(adapter.wifiRestarts, 1);
  assert.equal(adapter.restartArgs.length, 1);
  assert.equal(adapter.restartArgs[0].length, 0);
  assert.equal(existsSync(canary), false);
  rmSync(canary, { force: true });
});

test("malformed JSON is rejected before adapter execution", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      rawBody: '{"broken":',
      headers: { "content-type": "application/json" },
    },
  );

  assert.equal(response.status, 400);
  assert.equal(response.json.error.code, "invalid_json");
  assert.equal(service.adapter.wifiRestarts, 0);
});

test("oversized bodies are rejected before adapter execution", async (t) => {
  const service = await startTestService({ config: { maxBodyBytes: 1024 } });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      rawBody: JSON.stringify({ padding: "x".repeat(4096) }),
      headers: { "content-type": "application/json" },
    },
  );

  assert.equal(response.status, 413);
  assert.equal(response.json.error.code, "body_too_large");
  assert.equal(service.adapter.wifiRestarts, 0);
});

test("non-allowlisted HTTP methods are rejected", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/wifi.restart",
    { method: "GET", cookie: login.sessionCookie, csrf: login.csrf },
  );

  assert.equal(response.status, 405);
  assert.equal(service.adapter.wifiRestarts, 0);
});

test("adapter failures are normalized without leaking internals", async (t) => {
  const mock = createMockAdapter();
  const adapter = {
    ...mock,
    async readSystemStatus() {
      throw new Error("internal path /secret/firmware/state");
    },
  };
  const service = await startTestService({ adapter });
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const response = await request(
    service.baseUrl,
    "/api/operations/system.status",
    {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    },
  );

  assert.equal(response.status, 502);
  assert.equal(response.json.error.code, "firmware_error");
  assert.ok(!response.text.includes("secret"));
  assert.ok(!response.text.includes("internal path"));
});

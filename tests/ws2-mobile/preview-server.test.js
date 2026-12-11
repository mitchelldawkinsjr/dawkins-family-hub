import test from "node:test";
import assert from "node:assert/strict";
import { startPreviewServer } from "../../web/serve.mjs";
import { baseConfig } from "../helpers/service.js";
import { rawHttpRequest } from "./helpers.js";
import { request, signIn } from "../helpers/service.js";

async function startPreview(overrides = {}) {
  return startPreviewServer({
    port: 0,
    config: baseConfig(),
    ...overrides,
  });
}

test("preview binds loopback only", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const address = preview.server.address();
  assert.equal(address.address, "127.0.0.1");
  assert.ok(preview.port > 0);
  assert.equal(preview.url, `http://127.0.0.1:${preview.port}`);
});

test("preview refuses WAN-capable or public hosts", async () => {
  for (const host of ["0.0.0.0", "::", "192.168.8.1", "example.com", "::1xff"]) {
    await assert.rejects(
      () => startPreviewServer({ host, port: 0, config: baseConfig() }),
      /loopback only/,
      host,
    );
  }
});

test("preview refuses a non-mock adapter", async () => {
  await assert.rejects(
    () =>
      startPreviewServer({
        port: 0,
        config: { ...baseConfig(), adapter: "live" },
      }),
    /preview ships only the mock adapter/,
  );
});

test("HEAD returns headers without a body", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const response = await fetch(`${preview.url}/index.html`, { method: "HEAD" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.match(response.headers.get("content-type"), /text\/html/);
});

test("unknown static routes are 404 and never expose the filesystem", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const result = await rawHttpRequest(preview.url, "/%2e%2e%2fserver%2fconfig.js");
  assert.equal(result.status, 404);
  assert.ok(!result.body.includes("HUB_ADMIN"));

  const absolute = await rawHttpRequest(preview.url, "/etc/passwd");
  assert.equal(absolute.status, 404);
  assert.ok(!absolute.body.includes("root:"));
});

test("sign-in fails closed when administrator credentials are absent", async (t) => {
  const preview = await startPreview({
    config: { ...baseConfig(), adminUser: null, adminPassword: null },
  });
  t.after(() => preview.close());

  const response = await fetch(`${preview.url}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "anything" }),
  });
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.error.code, "auth_not_configured");
  assert.equal(preview.sessions.size(), 0);
});

test("the preview credential fixture is absent unless explicitly injected", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  assert.equal(login.status, 200);
  const response = await request(
    preview.url,
    "/api/operations/wifi.credentials",
    { method: "POST", cookie: login.sessionCookie, csrf: login.csrf, body: {} },
  );
  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, "operation_not_found");
  assert.equal(preview.adapter.calls.length, 0);
});

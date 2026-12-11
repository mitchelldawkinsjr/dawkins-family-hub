import test from "node:test";
import assert from "node:assert/strict";
import { createApiClient } from "../../web/api.js";
import { createDashboard } from "../../web/dashboard.js";
import { qrToSvg } from "../../web/wifi-qr.js";
import { startPreviewServer } from "../../web/serve.mjs";
import { baseConfig, request, signIn, TEST_PASSWORD, TEST_USER } from "../helpers/service.js";
import { createCookieFetch } from "./helpers.js";

async function startPreview(overrides = {}) {
  const preview = await startPreviewServer({
    port: 0,
    config: baseConfig(),
    ...overrides,
  });
  return preview;
}

async function signedIn(preview) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const dashboard = createDashboard({ api });
  const login = await dashboard.signIn(TEST_USER, TEST_PASSWORD);
  assert.equal(login.ok, true);
  const refreshed = await dashboard.refresh();
  assert.equal(refreshed.ok, true);
  return { jar, api, dashboard };
}

test("preview serves the dashboard with strict headers and no secrets", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const response = await fetch(`${preview.url}/`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /id="login-form"/);
  assert.ok(!html.includes(TEST_PASSWORD));

  const script = await fetch(`${preview.url}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /text\/javascript/);
  const source = await script.text();
  assert.ok(!source.includes(TEST_PASSWORD));
});

test("preview refuses directory traversal and unknown files", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const attempts = [
    "/../server/config.js",
    "/%2e%2e/server/config.js",
    "/..%2fserver%2fconfig.js",
    "/server/config.js",
    "/.env",
    "/package.json",
    "/web/serve.mjs",
  ];
  for (const path of attempts) {
    const response = await fetch(`${preview.url}${path}`);
    assert.equal(response.status, 404, path);
    assert.ok(!(await response.text()).includes("HUB_ADMIN"));
  }
});

test("preview rejects non-GET methods for static assets", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const response = await fetch(`${preview.url}/index.html`, { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, HEAD");
});

test("health check is proxied to the real WS1 app", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const response = await fetch(`${preview.url}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("unauthenticated dashboard cannot reach Wi-Fi status or a credential", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const dashboard = createDashboard({ api });

  const resumed = await dashboard.resume();
  assert.equal(resumed.ok, false);
  assert.equal(dashboard.getState().phase, "signed_out");

  const reveal = await dashboard.revealStoredCredential();
  assert.deepEqual(reveal, { ok: false, code: "authentication_required" });
  assert.deepEqual(preview.adapter.calls, []);

  const response = await request(preview.url, "/api/capabilities");
  assert.equal(response.status, 401);
  assert.equal(response.json.error.code, "authentication_required");
});

test("authenticated dashboard reads live status through the allowlist", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const { dashboard } = await signedIn(preview);
  const state = dashboard.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.firmware.model, "GL-MT3600BE");
  assert.equal(state.wifi.ssid, "Mock-Family");
  assert.ok(preview.adapter.calls.includes("readSystemStatus"));
  assert.ok(preview.adapter.calls.includes("readWifiStatus"));
});

test("credential reveal fails closed when the operation is not allowlisted", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const { dashboard } = await signedIn(preview);
  const callsBefore = preview.adapter.calls.length;
  const result = await dashboard.revealStoredCredential();
  assert.deepEqual(result, { ok: false, code: "credential_unavailable" });
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().qr, null);
  assert.equal(
    preview.adapter.calls.length,
    callsBefore,
    "no adapter method may run for an unknown operation",
  );

  const qr = await dashboard.generateQr();
  assert.deepEqual(qr, { ok: false, code: "credential_required" });
});

test("missing or wrong CSRF tokens are refused without mutating", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  assert.equal(login.status, 200);

  for (const csrf of [undefined, "wrong-token"]) {
    const response = await request(
      preview.url,
      "/api/operations/wifi.restart",
      { method: "POST", cookie: login.sessionCookie, csrf, body: {} },
    );
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, "csrf_invalid");
  }
  assert.equal(preview.adapter.wifiRestarts, 0);
});

test("expired sessions clear the dashboard and never build a QR", async (t) => {
  const preview = await startPreview({
    credentialProvider: async () => ({
      ssid: "Mock-Family",
      security: "WPA",
      password: "fixture-passphrase",
    }),
  });
  t.after(() => preview.close());

  const { dashboard } = await signedIn(preview);
  preview.sessions.clear();

  const reveal = await dashboard.revealStoredCredential();
  assert.deepEqual(reveal, { ok: false, code: "session_expired" });
  assert.equal(dashboard.getState().phase, "signed_out");
  assert.equal(dashboard.getState().credential, null);

  const qr = await dashboard.generateQr();
  assert.deepEqual(qr, { ok: false, code: "authentication_required" });
});

test("sign-out destroys the server session and clears local secrets", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const { jar, dashboard } = await signedIn(preview);
  const before = jar.getCookie();
  assert.ok(before);

  await dashboard.signOut();
  assert.equal(dashboard.getState().phase, "signed_out");
  assert.equal(dashboard.getState().credential, null);
  assert.equal(jar.getCookie(), null);

  const response = await request(preview.url, "/api/session", { cookie: before });
  assert.equal(response.status, 401);
});

test("preview credential fixture requires a session and CSRF", async (t) => {
  let providerCalls = 0;
  const preview = await startPreview({
    credentialProvider: async (session) => {
      providerCalls += 1;
      assert.equal(session.user, TEST_USER);
      return {
        ssid: "Mock-Family",
        security: "WPA",
        password: "fixture-passphrase",
      };
    },
  });
  t.after(() => preview.close());

  const unauthenticated = await request(
    preview.url,
    "/api/operations/wifi.credentials",
    { method: "POST", body: {} },
  );
  assert.equal(unauthenticated.status, 401);
  assert.equal(providerCalls, 0);

  const login = await signIn(preview.url);
  const wrongCsrf = await request(
    preview.url,
    "/api/operations/wifi.credentials",
    { method: "POST", cookie: login.sessionCookie, csrf: "nope", body: {} },
  );
  assert.equal(wrongCsrf.status, 403);
  assert.equal(providerCalls, 0);

  const method = await request(
    preview.url,
    "/api/operations/wifi.credentials",
    { method: "GET", cookie: login.sessionCookie },
  );
  assert.equal(method.status, 405);
  assert.equal(providerCalls, 0);
});

test("authenticated reveal and QR run end to end against the contract fixture", async (t) => {
  const password = "fixture-passphrase";
  const preview = await startPreview({
    credentialProvider: async () => ({
      ssid: "Mock-Family",
      security: "WPA",
      password,
    }),
  });
  t.after(() => preview.close());

  const { dashboard } = await signedIn(preview);
  const reveal = await dashboard.revealStoredCredential();
  assert.equal(reveal.ok, true);
  assert.equal(dashboard.getState().credential.password, password);

  const qr = await dashboard.generateQr();
  assert.equal(qr.ok, true);
  assert.ok(qr.matrix.size >= 21);

  const svg = qrToSvg(qr.matrix);
  assert.ok(!svg.includes(password));
  assert.ok(!svg.includes("WIFI:"));
  assert.match(svg, /role="img"/);
});

test("substituted credential fixtures are never rendered", async (t) => {
  const preview = await startPreview({
    credentialProvider: async () => ({
      ssid: "Some-Other-Network",
      security: "WPA",
      password: "fixture-passphrase",
    }),
  });
  t.after(() => preview.close());

  const { dashboard } = await signedIn(preview);
  const reveal = await dashboard.revealStoredCredential();
  assert.deepEqual(reveal, { ok: false, code: "invalid_credential" });
  assert.equal(dashboard.getState().credential, null);
  assert.deepEqual(await dashboard.generateQr(), {
    ok: false,
    code: "credential_required",
  });
});

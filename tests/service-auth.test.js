import test from "node:test";
import assert from "node:assert/strict";
import { createPasswordAuthenticator } from "../server/auth.js";
import {
  request,
  signIn,
  startTestService,
  TEST_PASSWORD,
  TEST_USER,
} from "./helpers/service.js";

test("health check is public and secret-free", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await request(service.baseUrl, "/healthz");
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { status: "ok" });
});

test("protected endpoints reject unauthenticated requests", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const cases = [
    ["GET", "/api/session"],
    ["GET", "/api/capabilities"],
    ["POST", "/api/operations/system.status"],
    ["DELETE", "/api/session"],
  ];
  for (const [method, path] of cases) {
    const response = await request(service.baseUrl, path, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.equal(response.json.error.code, "authentication_required");
  }
  assert.deepEqual(service.adapter.calls, []);
});

test("invalid credentials are rejected without creating a session", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await signIn(service.baseUrl, { password: "wrong-password" });
  assert.equal(response.status, 401);
  assert.equal(response.json.error.code, "invalid_credentials");
  assert.equal(response.sessionCookie, null);
  assert.equal(service.sessions.size(), 0);
});

test("successful sign-in returns a strict HttpOnly cookie and CSRF token", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await signIn(service.baseUrl);
  assert.equal(response.status, 200);
  assert.equal(response.json.user, TEST_USER);
  assert.match(response.cookie, /HttpOnly/);
  assert.match(response.cookie, /SameSite=Strict/);
  assert.match(response.cookie, /Path=\//);
  assert.ok(response.sessionCookie.startsWith("hub_session="));
  assert.ok(response.csrf.length >= 32);
  assert.equal(service.sessions.size(), 1);

  const info = await request(service.baseUrl, "/api/session", {
    cookie: response.sessionCookie,
  });
  assert.equal(info.status, 200);
  assert.equal(info.json.user, TEST_USER);
  assert.equal(info.json.csrfToken, response.csrf);
});

test("session cookies are not marked Secure over plain local HTTP by default", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await signIn(service.baseUrl);
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.cookie, /;\s*Secure/i);
});

test("operations require a valid CSRF token", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  for (const csrf of [undefined, "wrong-token"]) {
    const response = await request(
      service.baseUrl,
      "/api/operations/wifi.restart",
      { method: "POST", cookie: login.sessionCookie, csrf, body: {} },
    );
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, "csrf_invalid");
  }
  assert.equal(service.adapter.wifiRestarts, 0);
});

test("authenticated read succeeds through the allowlist", async (t) => {
  const service = await startTestService();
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

  assert.equal(response.status, 200);
  assert.equal(response.json.operation, "system.status");
  assert.equal(response.json.result.model, "GL-MT3600BE");
  assert.ok(service.adapter.calls.includes("readSystemStatus"));
});

test("authenticated mutation succeeds only with a valid CSRF token", async (t) => {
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
      body: {},
    },
  );

  assert.equal(response.status, 200);
  assert.equal(response.json.result.restarted, true);
  assert.equal(service.adapter.wifiRestarts, 1);
});

test("logout requires CSRF and invalidates the session", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const login = await signIn(service.baseUrl);
  const withoutCsrf = await request(service.baseUrl, "/api/session", {
    method: "DELETE",
    cookie: login.sessionCookie,
  });
  assert.equal(withoutCsrf.status, 403);
  assert.equal(service.sessions.size(), 1);

  const logout = await request(service.baseUrl, "/api/session", {
    method: "DELETE",
    cookie: login.sessionCookie,
    csrf: login.csrf,
  });
  assert.equal(logout.status, 204);
  assert.equal(service.sessions.size(), 0);

  const after = await request(service.baseUrl, "/api/session", {
    cookie: login.sessionCookie,
  });
  assert.equal(after.status, 401);
});

test("login fails closed when administrator credentials are not configured", async (t) => {
  const service = await startTestService({
    authenticator: createPasswordAuthenticator({}),
    config: { adminUser: null, adminPassword: null },
  });
  t.after(() => service.close());

  const response = await signIn(service.baseUrl, {
    username: "anyone",
    password: "anything",
  });
  assert.equal(response.status, 503);
  assert.equal(response.json.error.code, "auth_not_configured");
  assert.equal(service.sessions.size(), 0);
});

test("repeated failed logins are throttled, including a later correct password", async (t) => {
  const service = await startTestService({
    config: { loginMaxAttempts: 3 },
  });
  t.after(() => service.close());

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await signIn(service.baseUrl, { password: "wrong" });
    assert.equal(response.status, 401);
  }

  const blocked = await signIn(service.baseUrl, { password: TEST_PASSWORD });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error.code, "too_many_attempts");
});

test("login rejects non-JSON content types", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await request(service.baseUrl, "/api/session", {
    method: "POST",
    rawBody: "username=admin&password=nope",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  assert.equal(response.status, 415);
  assert.equal(response.json.error.code, "unsupported_media_type");
});

test("login accepts JSON content type with a charset parameter", async (t) => {
  const service = await startTestService();
  t.after(() => service.close());

  const response = await request(service.baseUrl, "/api/session", {
    method: "POST",
    rawBody: JSON.stringify({
      username: TEST_USER,
      password: TEST_PASSWORD,
    }),
    headers: { "content-type": "application/json; charset=utf-8" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.user, TEST_USER);
});

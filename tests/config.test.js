import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../server/config.js";

test("defaults are loopback-only, mock-adapter, and credential-free", () => {
  const config = loadConfig({});

  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.adapter, "mock");
  assert.equal(config.adminUser, null);
  assert.equal(config.adminPassword, null);
  assert.equal(config.secureCookie, false);
  assert.equal(config.cookieName, "hub_session");
});

test("unknown or live adapters are refused", () => {
  assert.throws(
    () => loadConfig({ HUB_ADAPTER: "live" }),
    /Unsupported HUB_ADAPTER/,
  );
  assert.throws(
    () => loadConfig({ HUB_ADAPTER: "ubus" }),
    /Unsupported HUB_ADAPTER/,
  );
});

test("WAN-capable bind addresses are refused", () => {
  assert.throws(
    () => loadConfig({ HUB_HOST: "0.0.0.0" }),
    /no WAN listener/,
  );
  assert.throws(
    () => loadConfig({ HUB_HOST: "8.8.8.8" }),
    /no WAN listener/,
  );
  assert.throws(
    () => loadConfig({ HUB_HOST: "::" }),
    /no WAN listener/,
  );
});

test("private LAN bind requires explicit opt-in", () => {
  assert.throws(
    () => loadConfig({ HUB_HOST: "192.168.8.1" }),
    /HUB_ALLOW_LAN_BIND/,
  );

  const config = loadConfig({
    HUB_HOST: "192.168.8.1",
    HUB_ALLOW_LAN_BIND: "true",
  });
  assert.equal(config.host, "192.168.8.1");
});

test("partial administrator credentials are refused", () => {
  assert.throws(
    () => loadConfig({ HUB_ADMIN_USER: "admin" }),
    /must be set together/,
  );
  assert.throws(
    () => loadConfig({ HUB_ADMIN_PASSWORD: "secret" }),
    /must be set together/,
  );
});

test("invalid ports, limits, and cookie names are refused", () => {
  assert.throws(() => loadConfig({ HUB_PORT: "not-a-port" }), /HUB_PORT/);
  assert.throws(() => loadConfig({ HUB_PORT: "70000" }), /HUB_PORT/);
  assert.throws(
    () => loadConfig({ HUB_MAX_BODY_BYTES: "10" }),
    /HUB_MAX_BODY_BYTES/,
  );
  assert.throws(
    () => loadConfig({ HUB_COOKIE_NAME: "bad;name" }),
    /HUB_COOKIE_NAME/,
  );
});

test("integer and boolean environment values are parsed", () => {
  const config = loadConfig({
    HUB_PORT: "0",
    HUB_SESSION_TTL_MS: "60000",
    HUB_SECURE_COOKIE: "true",
    HUB_LOGIN_MAX_ATTEMPTS: "2",
  });
  assert.equal(config.port, 0);
  assert.equal(config.sessionTtlMs, 60_000);
  assert.equal(config.secureCookie, true);
  assert.equal(config.loginMaxAttempts, 2);
});

// Fail-closed configuration rules: the travel service may only bind to
// loopback or RFC1918 LAN addresses, and a LAN bind REQUIRES a trusted
// HTTPS origin (plain LAN HTTP cannot host the offline PWA).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ConfigError,
  isLoopback,
  isPrivateLan,
  validateBind,
  validateConfig,
  validateOrigin,
} from "../../server/travel/config.mjs";
import { WEB_ROOT } from "./helpers/server-util.mjs";

const baseConfig = {
  bind: "127.0.0.1",
  port: 8788,
  origin: "http://127.0.0.1:8788",
  familyId: "dawkins",
  dataDir: "/tmp/dfh-travel-config-test",
  parentPasscode: "test-parent-pass-1234",
  kidPasscode: "test-kid-pass-5678",
  bootstrapEnrollCode: "TRV-TEST-CODE",
  webRoot: WEB_ROOT,
};

test("bind allowlist: loopback and RFC1918 LAN addresses are permitted", () => {
  assert.equal(validateBind("127.0.0.1"), "127.0.0.1");
  assert.equal(validateBind("localhost"), "localhost");
  assert.equal(validateBind("::1"), "::1");
  assert.equal(validateBind("192.168.8.1"), "192.168.8.1"); // router LAN
  assert.equal(validateBind("10.1.2.3"), "10.1.2.3");
  assert.equal(validateBind("172.20.0.5"), "172.20.0.5");
  assert.ok(isLoopback("127.0.0.5"));
  assert.ok(!isPrivateLan("127.0.0.5"));
});

test("bind allowlist: WAN-facing binds are refused", () => {
  for (const bad of ["0.0.0.0", "::", "*", "", null, undefined, 12345]) {
    assert.throws(() => validateBind(bad), (err) => err instanceof ConfigError);
  }
});

test("bind allowlist: public IPs and arbitrary hostnames are refused", () => {
  for (const bad of ["8.8.8.8", "203.0.113.10", "example.com", "169.254.1.1", "172.32.0.1", "172.15.0.1"]) {
    assert.throws(() => validateBind(bad), (err) => err.reason === "bind_not_allowed", `expected refusal for ${bad}`);
  }
  // Octets outside 0-255 are not silently treated as private LAN addresses.
  for (const bad of ["192.168.999.999", "10.0.0.999", "127.0.0.999", "172.16.0.999"]) {
    assert.throws(() => validateBind(bad), (err) => err.reason === "bind_not_allowed", `expected refusal for ${bad}`);
  }
});

test("origin policy: loopback http is allowed (dev/CI secure context)", () => {
  assert.equal(validateOrigin("http://127.0.0.1:8788", { bind: "127.0.0.1" }), "http://127.0.0.1:8788");
  assert.equal(validateOrigin("http://localhost:8788", { bind: "127.0.0.1" }), "http://localhost:8788");
});

test("origin policy: a LAN bind requires trusted HTTPS (no plain LAN HTTP PWA)", () => {
  assert.equal(validateOrigin("https://travel.dawkins.lan:8443", { bind: "192.168.8.1" }), "https://travel.dawkins.lan:8443");
  assert.throws(
    () => validateOrigin("http://192.168.8.1:8788", { bind: "192.168.8.1" }),
    (err) => err.reason === "lan_origin_must_be_https"
  );
  assert.throws(() => validateOrigin("ftp://192.168.8.1", { bind: "192.168.8.1" }), ConfigError);
});

test("origin policy: http on a LAN hostname is refused even with a nice DNS name", () => {
  assert.throws(
    () => validateOrigin("http://travel.dawkins.lan", { bind: "192.168.8.1" }),
    (err) => err.reason === "lan_origin_must_be_https"
  );
});

test("origin policy: http bound to loopback may not claim a LAN hostname", () => {
  assert.throws(
    () => validateOrigin("http://travel.dawkins.lan", { bind: "127.0.0.1" }),
    (err) => err.reason === "http_origin_requires_loopback"
  );
});

test("full config validation rejects missing pieces (fail closed)", () => {
  assert.throws(() => validateConfig({ ...baseConfig, bind: "0.0.0.0" }), ConfigError);
  assert.throws(() => validateConfig({ ...baseConfig, origin: "http://0.0.0.0:8788" }), ConfigError);
  assert.throws(() => validateConfig({ ...baseConfig, parentPasscode: "123" }), (e) => e.reason === "passcode_invalid");
  assert.throws(() => validateConfig({ ...baseConfig, kidPasscode: "elevenchars" }), (e) => e.reason === "passcode_invalid"); // 11 < 12 minimum
  assert.throws(() => validateConfig({ ...baseConfig, bootstrapEnrollCode: "nope" }), ConfigError);
  assert.throws(() => validateConfig({ ...baseConfig, port: 70000 }), ConfigError);
  assert.throws(() => validateConfig({ ...baseConfig, limits: { maxPushBatch: -1 } }), (e) => e.reason === "limits_invalid");
  // port 0 is valid (ephemeral, used by tests)
  const cfg = validateConfig({ ...baseConfig, port: 0 });
  assert.equal(cfg.port, 0);
});

test("full config validation defaults limits from the shared module", () => {
  const cfg = validateConfig(baseConfig);
  assert.equal(cfg.limits.maxRecordsPerFamily, 2000);
  assert.equal(cfg.schemaVersion, 1);
  assert.ok(typeof cfg.now === "function");
});

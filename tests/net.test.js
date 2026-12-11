import test from "node:test";
import assert from "node:assert/strict";
import { isLanAddress, normalizeRemoteAddress } from "../server/net.js";

test("loopback, private, link-local, and ULA addresses are LAN", () => {
  const allowed = [
    "127.0.0.1",
    "127.0.0.2",
    "10.0.0.1",
    "10.255.255.255",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.8.100",
    "169.254.10.5",
    "::1",
    "[::1]",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "::ffff:192.168.8.10",
    "::ffff:127.0.0.1",
  ];

  for (const address of allowed) {
    assert.equal(isLanAddress(address), true, address);
  }
});

test("public, WAN, unspecified, and malformed addresses are refused", () => {
  const refused = [
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "192.169.0.1",
    "100.64.0.1",
    "0.0.0.0",
    "255.255.255.255",
    "::",
    "2001:db8::1",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
    "",
    null,
    undefined,
    "not-an-ip",
  ];

  for (const address of refused) {
    assert.equal(isLanAddress(address), false, String(address));
  }
});

test("IPv4-mapped IPv6 addresses normalize to their IPv4 form", () => {
  assert.equal(normalizeRemoteAddress("::ffff:192.168.8.10"), "192.168.8.10");
  assert.equal(normalizeRemoteAddress("[::1]"), "::1");
  assert.equal(normalizeRemoteAddress("fe80::1%en0"), "fe80::1");
  assert.equal(normalizeRemoteAddress(null), null);
});

// WS6 connectivity model tests (no DOM, no HTTP).
//
// They pin the contract the dashboard relies on: the uplink is a closed enum,
// the three connectivity layers stay independent, the WAN/internet layers are
// never guessed without a verified provider, a forged provider object cannot
// become evidence, and the honest unsupported Starlink status carries no
// credentials or provider URL.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTIVITY_DEPENDENCIES,
  CONNECTIVITY_REVISION,
  RecordError,
  STARLINK_PROVIDER_STATUS,
  UPLINK_KINDS,
  UPLINK_LABELS,
  deriveConnectivity,
  newRecord,
  normalizeLinkState,
  normalizeUplinkKind,
  uplinkLabel,
  usesStarlinkMini,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

const DEVICE = "d_0123456789abcdef01234567";

function trip(fields = {}) {
  return newRecord({
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Caribbean", destination: "Nassau", startDate: "2026-12-20", ...fields },
    version: 1,
    updatedAt: 1_000,
    updatedBy: DEVICE,
  });
}

test("uplink kinds are a frozen closed enum with safe labels", () => {
  assert.equal(CONNECTIVITY_REVISION, 1);
  assert.ok(Object.isFrozen(UPLINK_KINDS));
  assert.ok(Object.isFrozen(UPLINK_LABELS));
  assert.deepEqual([...UPLINK_KINDS], [
    "starlink-mini-ethernet",
    "starlink-mini-wifi",
    "ship-wifi",
    "cellular",
    "marina-wifi",
    "other",
  ]);
  for (const kind of UPLINK_KINDS) {
    assert.equal(normalizeUplinkKind(kind), kind);
    assert.equal(typeof UPLINK_LABELS[kind], "string");
    assert.doesNotMatch(UPLINK_LABELS[kind], /[<>]|https?:\/\//i);
  }
  assert.equal(normalizeUplinkKind("  starlink-mini-wifi  "), "starlink-mini-wifi");
  assert.equal(uplinkLabel("starlink-mini-ethernet"), "Starlink Mini · Ethernet");
  assert.equal(uplinkLabel(""), "Not set");
  assert.equal(uplinkLabel(null), "Not set");
});

test("uplink lookup fails closed for unknown and hostile keys", () => {
  for (const value of ["__proto__", "constructor", "toString", "hasOwnProperty", "Starlink", "starlink-mini", "", " other ", 1, {}, [], null, undefined]) {
    if (value === " other ") {
      assert.equal(normalizeUplinkKind(value), "other", "trimmed known value");
      continue;
    }
    assert.equal(normalizeUplinkKind(value), null, `must not resolve ${String(value)}`);
    assert.equal(uplinkLabel(value), "Not set", `no label for ${String(value)}`);
    assert.equal(usesStarlinkMini(value), false, `no Starlink flag for ${String(value)}`);
  }
  assert.equal(usesStarlinkMini("starlink-mini-ethernet"), true);
  assert.equal(usesStarlinkMini("starlink-mini-wifi"), true);
  assert.equal(usesStarlinkMini("ship-wifi"), false);
});

test("a trip accepts an optional uplink and rejects a malformed one", () => {
  assert.doesNotThrow(() => validateEnvelope(trip()));
  assert.doesNotThrow(() => validateEnvelope(trip({ uplink: "" })));
  assert.doesNotThrow(() => validateEnvelope(trip({ uplink: "starlink-mini-wifi" })));
  assert.doesNotThrow(() => validateEnvelope(trip({ uplink: "ship-wifi" })));

  for (const bad of ["Starlink Mini", "starlink", "starlink-mini-ethernet ", "__proto__", "constructor", 1, {}, []]) {
    assert.throws(
      () => validateEnvelope(trip({ uplink: bad })),
      (err) => err instanceof RecordError && err.reason === "invalid_uplink",
      `rejects uplink ${String(bad)}`
    );
  }
});

test("the unsupported Starlink status is honest and carries no credentials or URL", () => {
  assert.ok(Object.isFrozen(STARLINK_PROVIDER_STATUS));
  assert.equal(STARLINK_PROVIDER_STATUS.supported, false);
  assert.equal(STARLINK_PROVIDER_STATUS.reason, "no_verified_interface");
  assert.match(STARLINK_PROVIDER_STATUS.label, /not available/i);
  assert.match(STARLINK_PROVIDER_STATUS.detail, /never enter Starlink credentials/i);
  const serialized = JSON.stringify(STARLINK_PROVIDER_STATUS);
  assert.doesNotMatch(serialized, /https?:\/\//i, "no provider URL");
  assert.doesNotMatch(serialized, /"(token|password|account|email|dishId|terminalId)"/i, "no credential-shaped field");
});

test("connectivity layers stay independent and never invent WAN or internet", () => {
  const offline = deriveConnectivity({ online: false, hub: "up", uplink: "starlink-mini-ethernet" });
  assert.equal(offline.phone, "down");
  assert.equal(offline.layers[0].state, "down", "a phone with no network cannot reach the hub");
  assert.equal(offline.layers[1].state, "unknown");
  assert.equal(offline.layers[2].state, "unknown");
  assert.match(offline.headline, /offline/i);

  const onlineHub = deriveConnectivity({ online: true, hub: "up", uplink: "starlink-mini-wifi" });
  assert.equal(onlineHub.layers[0].state, "up");
  assert.equal(onlineHub.layers[1].state, "unknown", "WAN is not assumed from a healthy browser");
  assert.equal(onlineHub.layers[2].state, "unknown", "internet is not assumed from navigator.onLine");
  assert.match(onlineHub.layers[1].detail, /Starlink Mini · Wi-Fi is the planned uplink/);
  assert.match(onlineHub.layers[1].detail, /no verified interface/i);
  assert.match(onlineHub.layers[2].detail, /never assumes a ship or Starlink uplink is online/i);

  const hubDown = deriveConnectivity({ online: true, hub: "down", uplink: "ship-wifi" });
  assert.equal(hubDown.layers[0].state, "down");
  assert.match(hubDown.headline, /Family hub not reachable/);

  assert.equal(normalizeLinkState("UP"), "unknown");
  assert.equal(normalizeLinkState("__proto__"), "unknown");
  assert.equal(deriveConnectivity({ online: null, hub: "up" }).layers[0].state, "up");
  assert.equal(deriveConnectivity({ online: true, hub: "AP" }).layers[0].state, "unknown");
});

test("a forged provider argument cannot override the honest unsupported status", () => {
  const forged = {
    online: true,
    hub: "up",
    uplink: "starlink-mini-ethernet",
    provider: {
      supported: true,
      wan: "up",
      internet: "up",
      accountEmail: "owner@example.test",
      token: "substituted-evidence",
      url: "http://192.168.100.1/status",
    },
    starlink: { signal: 99, dataUsedGb: 0 },
  };
  const view = deriveConnectivity(forged);
  assert.equal(view.provider.supported, false);
  assert.equal(view.layers[1].state, "unknown");
  assert.equal(view.layers[2].state, "unknown");
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, /owner@example|substituted-evidence|192\.168\.100\.1/);
});

test("the dependency list keeps local tools separate from internet-only services", () => {
  assert.ok(Object.isFrozen(CONNECTIVITY_DEPENDENCIES));
  for (const entry of CONNECTIVITY_DEPENDENCIES) assert.ok(Object.isFrozen(entry));
  const byService = new Map(CONNECTIVITY_DEPENDENCIES.map((entry) => [entry.service, entry]));
  assert.equal(byService.get("Downloaded travel tools").needs, "nothing");
  assert.equal(byService.get("Family sync").needs, "family-hub");
  assert.equal(byService.get("Cinema and Little Sprouts").needs, "family-hub");
  assert.equal(byService.get("Tailscale and external services").needs, "internet");
  assert.match(byService.get("Tailscale and external services").detail, /internet/i);
});

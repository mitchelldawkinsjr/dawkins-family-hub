import test from "node:test";
import assert from "node:assert/strict";
import {
  assertAdapterContract,
  ADAPTER_METHODS,
} from "../server/adapters/contract.js";
import { createMockAdapter } from "../server/adapters/mock.js";
import { probeFirmware } from "../server/firmware/discovery.js";
import { OPERATIONS } from "../server/operations.js";

test("mock firmware advertises every allowlisted capability", async () => {
  const result = await probeFirmware(createMockAdapter(), {
    now: () => 0,
  });

  assert.equal(result.reachable, true);
  assert.equal(result.source, "mock");
  assert.equal(result.firmware.model, "GL-MT3600BE");
  assert.equal(result.firmware.version, "mock-1.0.0");
  assert.equal(result.probedAt, new Date(0).toISOString());
  for (const operation of OPERATIONS) {
    assert.equal(result.capabilities[operation.capability], "supported");
  }
});

test("missing or non-supported values normalize to unsupported", async () => {
  const adapter = createMockAdapter({
    capabilities: {
      "system.status": "supported",
      "wifi.restart": "yes",
      // wifi.status omitted entirely
    },
  });

  const result = await probeFirmware(adapter, { now: () => 0 });
  assert.equal(result.capabilities["system.status"], "supported");
  assert.equal(result.capabilities["wifi.status"], "unsupported");
  assert.equal(result.capabilities["wifi.restart"], "unsupported");
});

test("malformed probe responses fail closed", async () => {
  const adapter = {
    async probeCapabilities() {
      return null;
    },
    async readSystemStatus() {},
    async readWifiStatus() {},
    async restartWifi() {},
  };

  const result = await probeFirmware(adapter, { now: () => 0 });
  assert.equal(result.reachable, true);
  assert.equal(result.firmware.model, "unknown");
  assert.equal(result.source, "unknown");
  for (const operation of OPERATIONS) {
    assert.equal(result.capabilities[operation.capability], "unsupported");
  }
});

test("probe errors report unreachable and unsupported capabilities", async () => {
  const result = await probeFirmware(createMockAdapter({ failProbe: true }), {
    now: () => 0,
  });

  assert.equal(result.reachable, false);
  assert.equal(result.firmware.model, "unknown");
  for (const operation of OPERATIONS) {
    assert.equal(result.capabilities[operation.capability], "unsupported");
  }
});

test("adapter contract rejects missing or malformed adapters", () => {
  assert.throws(() => assertAdapterContract(null), /must be an object/);
  assert.throws(() => assertAdapterContract({}), /probeCapabilities/);

  for (const method of ADAPTER_METHODS) {
    const partial = createMockAdapter();
    delete partial[method];
    assert.throws(() => assertAdapterContract(partial), new RegExp(method));
  }

  const adapter = createMockAdapter();
  assert.equal(assertAdapterContract(adapter), adapter);
});

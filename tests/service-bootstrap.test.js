import test from "node:test";
import assert from "node:assert/strict";
import { buildService, startServer } from "../server/index.js";
import { baseConfig } from "./helpers/service.js";

test("service builder refuses any non-mock adapter", () => {
  assert.throws(
    () => buildService({ config: baseConfig({ adapter: "live" }) }),
    /mock adapter/,
  );
});

test("service builder wires the mock adapter and configured authenticator", () => {
  const service = buildService({ config: baseConfig() });

  assert.equal(service.config.adapter, "mock");
  assert.equal(service.authenticator.configured, true);
  assert.equal(typeof service.app, "function");
  assert.equal(service.sessions.size(), 0);
});

test("service builder can start with unconfigured auth and fail closed", () => {
  const service = buildService({
    config: baseConfig({ adminUser: null, adminPassword: null }),
  });

  assert.equal(service.authenticator.configured, false);
});

test("startServer binds an ephemeral loopback port and closes cleanly", async () => {
  const service = await startServer({ config: baseConfig({ port: 0 }) });
  try {
    const response = await fetch(`http://127.0.0.1:${service.port}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  } finally {
    await service.close();
  }
});

test("startServer rejects a non-mock adapter instead of listening", async () => {
  await assert.rejects(
    () => startServer({ config: baseConfig({ adapter: "live" }) }),
    /mock adapter/,
  );
});

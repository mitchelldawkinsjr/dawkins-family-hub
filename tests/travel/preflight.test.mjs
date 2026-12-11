// Deployment preflight: the read-only checks an owner runs against the exact
// router origin. It must pass on the reference service and refuse origins that
// can never host an offline PWA (plain LAN HTTP, public IPs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOrigin, originPolicy } from "../../server/travel/preflight.mjs";
import { startTravelServer, stopTravelServer } from "./helpers/server-util.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const run = promisify(execFile);

test("origin policy accepts trusted HTTPS and loopback HTTP, refuses WAN/plain LAN", () => {
  assert.equal(originPolicy("https://travel.dawkins.lan:8443").ok, true);
  assert.equal(originPolicy("http://127.0.0.1:8788").ok, true);
  assert.equal(originPolicy("http://localhost:8788").ok, true);

  assert.equal(originPolicy("http://192.168.8.1:8788").reason, "lan_origin_must_be_https");
  assert.equal(originPolicy("https://8.8.8.8:8443").reason, "origin_public_ip_forbidden");
  assert.equal(originPolicy("https://travel.dawkins.lan/path").reason, "origin_must_be_origin");
  assert.equal(originPolicy("ftp://travel.dawkins.lan").reason, "origin_protocol_invalid");
});

test("preflight passes all checks against the real reference service", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const result = await checkOrigin(origin);
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    for (const check of result.checks) assert.equal(check.ok, true, `${check.name}: ${check.detail}`);
    // The preflight is read-only: the refused push created nothing.
    assert.equal(service.store.currentSeq(), 0);
  } finally {
    await stopTravelServer(service);
  }
});

test("preflight CLI exits non-zero for a plain LAN HTTP origin", async () => {
  await assert.rejects(
    () => run(process.execPath, [resolve(REPO_ROOT, "server/travel/preflight.mjs"), "--url", "http://192.168.8.1:8788", "--json"]),
    (err) => {
      assert.equal(err.code, 1);
      const parsed = JSON.parse(err.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.checks[0].reason ?? parsed.checks[0].name, "lan_origin_must_be_https");
      return true;
    }
  );
});

test("demo CLI refuses a LAN bind instead of serving plain HTTP there", async () => {
  await assert.rejects(
    () => run(process.execPath, [resolve(REPO_ROOT, "server/travel/cli.mjs"), "--bind", "192.168.8.1", "--port", "0"]),
    (err) => {
      assert.equal(err.code, 2);
      assert.match(err.stderr, /Refusing a non-loopback bind/);
      return true;
    }
  );
});

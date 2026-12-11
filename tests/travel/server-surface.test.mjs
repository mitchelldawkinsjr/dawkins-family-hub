// Server surface security: route allowlist, static asset serving with
// correct MIME types, path traversal refusal, method discipline, no WAN
// bind possible, and source-level hygiene (no shell exec, no innerHTML).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTravelServer } from "../../server/travel/app.mjs";
import { apiFetch, enrollParent, startTravelServer, stopTravelServer } from "./helpers/server-util.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("health endpoint is public, JSON, no-store, nosniff", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const res = await fetch(origin + "/health");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const body = await res.json();
    assert.equal(body.service, "travel-companion");
    assert.equal(body.schemaVersion, 1);
  } finally {
    await stopTravelServer(service);
  }
});

test("route allowlist: unknown API paths and admin-ish paths are 404", async () => {
  const { service, origin } = await startTravelServer();
  try {
    for (const path of [
      "/api/status",
      "/api/system",
      "/api/router/admin",
      "/cgi-bin/luci",
      "/admin",
      "/api/travel/unknown",
      "/api/travel/devices/list",
      "/api/v1/anything",
    ]) {
      const res = await fetch(origin + path);
      assert.equal(res.status, 404, `expected 404 for ${path}`);
      const body = await res.json();
      assert.equal(body.error, "not_found");
    }
    // No route enumeration hints: 404 body is identical for API and static.
  } finally {
    await stopTravelServer(service);
  }
});

test("path traversal and encoded traversal never escape the static allowlist", async () => {
  const { service, origin } = await startTravelServer();
  try {
    for (const path of [
      "/../package.json",
      "/..%2f..%2fpackage.json",
      "/%2e%2e/%2e%2e/AGENTS.md",
      "/lib/../../server/travel/app.mjs",
      "/lib/core.js/../../../package.json",
      "/./../../.github/agent-manifest.json",
    ]) {
      const res = await fetch(origin + path);
      assert.equal(res.status, 404, `expected 404 for ${path}`);
    }
  } finally {
    await stopTravelServer(service);
  }
});

test("static shell serves the exact allowlisted files with correct MIME types", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const index = await fetch(origin + "/");
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type"), /^text\/html/);
    const html = await index.text();
    assert.match(html, /Dawkins Travel Companion/);

    const sw = await fetch(origin + "/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("content-type"), /^text\/javascript/);

    const manifest = await fetch(origin + "/manifest.webmanifest");
    assert.match(manifest.headers.get("content-type"), /^application\/manifest\+json/);

    const core = await fetch(origin + "/lib/core.js");
    assert.equal(core.status, 200);
    assert.match(sw.headers.get("content-type"), /^text\/javascript/);

    // Unknown files are not guessed at — fail closed.
    const missing = await fetch(origin + "/secret.js");
    assert.equal(missing.status, 404);
    const noExt = await fetch(origin + "/lib");
    assert.equal(noExt.status, 404);
  } finally {
    await stopTravelServer(service);
  }
});

test("method discipline: verbs outside the contract get 405/404, nothing else", async () => {
  const { service, origin } = await startTravelServer();
  try {
    const del = await fetch(origin + "/api/travel/sync/push", { method: "DELETE" });
    assert.equal(del.status, 405);
    const put = await fetch(origin + "/", { method: "PUT" });
    assert.equal(put.status, 405);
    const head = await fetch(origin + "/", { method: "HEAD" });
    assert.equal(head.status, 405);
    const options = await fetch(origin + "/api/travel/session", { method: "OPTIONS" });
    assert.equal(options.status, 405);
  } finally {
    await stopTravelServer(service);
  }
});

test("a WAN-facing listen is impossible: createTravelServer and listen both refuse", async () => {
  await assert.rejects(
    async () => {
      createTravelServer({
        bind: "0.0.0.0",
        port: 8788,
        origin: "http://0.0.0.0:8788",
        familyId: "dawkins-test",
        dataDir: "/tmp/dfh-nowhere",
        parentPasscode: "test-parent-pass-1234",
        kidPasscode: "test-kid-pass-5678",
        bootstrapEnrollCode: "TRV-TEST-CODE",
        webRoot: resolve(REPO_ROOT, "web/travel"),
      }).listen();
    },
    (err) => /wan_bind_forbidden|bind_not_allowed/.test(err.message)
  );

  // Even with a valid creation config, listen() re-validates the host.
  const { service } = await startTravelServer();
  try {
    await assert.rejects(
      () => service.listen({ host: "8.8.8.8", port: 12345 }),
      (err) => /bind_not_allowed/.test(err.message)
    );
    await assert.rejects(
      () => service.listen({ host: "0.0.0.0", port: 12345 }),
      (err) => /wan_bind_forbidden/.test(err.message)
    );
  } finally {
    await stopTravelServer(service);
  }
});

test("source hygiene: no shell execution, no eval, no innerHTML in the travel service or web app", async () => {
  const files = [
    ...(await readdir(join(REPO_ROOT, "server/travel"))).map((f) => join(REPO_ROOT, "server/travel", f)),
    ...(await readdir(join(REPO_ROOT, "web/travel"))).map((f) => join(REPO_ROOT, "web/travel", f)),
    ...(await readdir(join(REPO_ROOT, "web/travel/lib"))).map((f) => join(REPO_ROOT, "web/travel/lib", f)),
  ].filter((f) => f.endsWith(".mjs") || f.endsWith(".js"));
  assert.ok(files.length >= 8);
  for (const file of files) {
    const source = await readFile(file, "utf-8");
    assert.equal(/child_process|spawnSync|execSync|[^a-zA-Z]eval\(/.test(source), false, `${file} must not execute shell or eval`);
    if (file.startsWith(join(REPO_ROOT, "web"))) {
      assert.equal(
        /(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\s*[=(]/.test(source),
        false,
        `${file} must render via textContent only`
      );
    }
    // The travel service never imports router-admin or firmware adapters.
    if (file.startsWith(join(REPO_ROOT, "server"))) {
      assert.equal(/ubus|gl-sdk|glkinet|luci|opkg|uci\./.test(source), false, `${file} must stay separate from router admin`);
    }
  }
});

test("the persisted family file never contains passcode plaintext or session tokens", async () => {
  const { service, origin, dataDir } = await startTravelServer();
  try {
    const parent = await enrollParent(origin);
    await apiFetch(origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: {
        changes: [
          {
            schema: 1,
            type: "trip",
            id: crypto.randomUUID(),
            fields: { title: "Persisted trip" },
            version: 1,
            updatedAt: Date.now(),
            updatedBy: parent.deviceId,
            deleted: false,
          },
        ],
      },
    });
    await service.close();
    const raw = await readFile(join(dataDir, "family.json"), "utf-8");
    assert.ok(!raw.includes("test-parent-pass-1234"), "parent passcode must never hit disk");
    assert.ok(!raw.includes("test-kid-pass-5678"), "kid passcode must never hit disk");
    assert.ok(!raw.includes(parent.token), "session token must never hit disk");
    assert.ok(!raw.includes("TRV-TEST-CODE"), "bootstrap code must only be stored hashed");
  } finally {
    // service already closed in the happy path; close() is idempotent enough
    await service.close().catch(() => {});
  }
});

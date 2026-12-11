#!/usr/bin/env node
/**
 * WS6 release demo.
 *
 * Starts the integrated LAN service with throwaway in-memory credentials, drives
 * it over HTTP, then runs install -> update -> failed-health update -> rollback
 * -> uninstall against a temporary deployment root.
 *
 *   node tests/ws6-release/demo.mjs --check
 *
 * Nothing leaves loopback, nothing is written outside the temporary root, and
 * no credential is printed or committed.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readlink, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startHubService } from "../../web/hub-service.mjs";
import { resolvePaths, runDeploy } from "../../web/deploy.mjs";
import { baseConfig, request, signIn } from "../helpers/service.js";

function pass(label) {
  console.log(`PASS ${label}`);
}

async function closedLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function checkService() {
  const password = randomBytes(18).toString("base64url");
  const hub = await startHubService({
    host: "127.0.0.1",
    port: 0,
    config: baseConfig({ adminPassword: password }),
    logger: { error: () => {} },
  });
  try {
    assert.equal((await fetch(`${hub.url}/healthz`)).status, 200);
    pass(`LAN service healthz on ${hub.url}`);

    const home = await fetch(`${hub.url}/`);
    assert.equal(home.status, 200);
    assert.match(
      home.headers.get("content-security-policy") ?? "",
      /frame-ancestors 'none'/,
    );
    assert.equal(home.headers.get("cache-control"), "no-store");
    pass("dashboard served with CSP and no-store headers");

    const family = await fetch(`${hub.url}/family/`);
    assert.equal(family.status, 200);
    assert.match(await family.text(), /Little Sprouts/);
    pass("family portal served on the same origin");

    const anonymous = await request(hub.url, "/api/operations/system.status", {
      method: "POST",
      body: {},
    });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.json.error.code, "authentication_required");
    pass("unauthenticated operation refused with 401");

    const login = await signIn(hub.url, { password });
    assert.equal(login.status, 200);
    const status = await request(hub.url, "/api/operations/system.status", {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    });
    assert.equal(status.status, 200);
    assert.equal(status.json.operation, "system.status");
    pass(`authenticated read: ${status.json.result.hostname}`);

    const noCsrf = await request(hub.url, "/api/operations/system.status", {
      method: "POST",
      cookie: login.sessionCookie,
      body: {},
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json.error.code, "csrf_invalid");
    pass("missing CSRF token refused with 403");

    for (const operation of ["network.status", "media.status", "wifi.credentials"]) {
      const response = await request(hub.url, `/api/operations/${operation}`, {
        method: "POST",
        cookie: login.sessionCookie,
        csrf: login.csrf,
        body: {},
      });
      assert.equal(response.status, 404, operation);
      assert.equal(response.json.error.code, "operation_not_found", operation);
    }
    pass("unwired operations fail closed with 404 before any probe");

    const hidden = await fetch(`${hub.url}/serve.mjs`);
    assert.equal(hidden.status, 404);
    pass("service source is outside the static allowlist");

    await assert.rejects(
      () =>
        startHubService({
          host: "0.0.0.0",
          port: 0,
          config: baseConfig(),
        }),
      /no WAN listener/,
    );
    pass("0.0.0.0 bind refused (no WAN listener)");
  } finally {
    await hub.close();
  }
}

async function checkDeployment() {
  const root = await mkdtemp(join(tmpdir(), "hub-release-demo-"));
  const paths = resolvePaths(root);
  try {
    const installed = await runDeploy({ action: "install", root, apply: true });
    const firstTarget = await readlink(paths.current);
    assert.equal(firstTarget, `releases/${installed.releaseId}`);
    pass("install wrote a versioned release and switched current");

    const deployed = await import(
      pathToFileURL(join(paths.appDir, firstTarget, "web", "hub-service.mjs")).href
    );
    const deployedHub = await deployed.startHubService({
      host: "127.0.0.1",
      port: 0,
      config: baseConfig(),
      logger: { error: () => {} },
    });
    try {
      assert.equal((await fetch(`${deployedHub.url}/healthz`)).status, 200);
      assert.equal((await fetch(`${deployedHub.url}/`)).status, 200);
      pass("installed release starts and serves the dashboard");
    } finally {
      await deployedHub.close();
    }

    const scope = await readFile(paths.scopeFile, "utf8");
    assert.match(scope, /^wan=deny$/m);
    assert.match(scope, /^default=deny$/m);
    pass("LAN-only firewall scope written (not applied)");

    const updated = await runDeploy({ action: "update", root, apply: true });
    assert.equal(await readlink(paths.current), `releases/${updated.releaseId}`);
    pass("update switched to a new release");

    const port = await closedLoopbackPort();
    await assert.rejects(
      () =>
        runDeploy({
          action: "update",
          root,
          apply: true,
          healthUrl: `http://127.0.0.1:${port}/healthz`,
          healthTimeoutMs: 400,
        }),
      /rolled back/,
    );
    assert.equal(await readlink(paths.current), `releases/${updated.releaseId}`);
    pass("failed health check rolled the update back automatically");

    await runDeploy({ action: "rollback", root, apply: true });
    assert.equal(await readlink(paths.current), firstTarget);
    pass("rollback restored the previous release");

    const removed = await runDeploy({ action: "uninstall", root, apply: true });
    assert.equal(removed.backupsRetained, true);
    const status = await runDeploy({ action: "status", root });
    assert.equal(status.current, null);
    assert.ok(status.backups.length >= 1);
    pass("uninstall removed managed files and kept backups");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function main() {
  await checkService();
  await checkDeployment();
  console.log("WS6 release check: PASS");
}

main().catch((error) => {
  console.error(`WS6 release check: FAIL — ${error.message}`);
  process.exitCode = 1;
});

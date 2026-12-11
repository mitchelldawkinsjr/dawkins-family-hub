// WS6 reversible deployment.
//
// Every test runs against a temporary root. The tool never applies firewall
// rules, never writes credentials outside owner-only (0600/0700) backups, and
// defaults to a dry run. These tests prove
// versioned releases, SHA-256 manifests, backups with integrity records,
// automatic rollback on a failed health check, owner-preserving uninstall, and
// the LAN-only firewall scope.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_LAN_SOURCES,
  buildLanScope,
  formatLanScope,
  isLanCidr,
  parseEnvText,
  resolvePaths,
  runDeploy,
  validateHubEnv,
  verifyBackup,
  verifyRelease,
} from "../../web/deploy.mjs";
import { baseConfig, request, signIn } from "../helpers/service.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function makeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "hub-ws6-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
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

async function install(root) {
  return runDeploy({ action: "install", root, apply: true });
}

test("install is a dry run by default and writes nothing", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);

  const result = await runDeploy({ action: "install", root });
  assert.equal(result.applied, false);
  assert.ok(result.plan.length >= 4);
  assert.equal(await exists(paths.appDir), false);
  assert.equal(await exists(paths.current), false);
});

test("install writes a verified release, LAN-only scope and credential-free template", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);
  const result = await install(root);

  assert.equal(result.action, "install");
  assert.equal(result.applied, true);
  const target = await readlink(paths.current);
  assert.equal(target, `releases/${result.releaseId}`);
  assert.equal(await exists(join(paths.appDir, target)), true);

  const manifest = await verifyRelease(join(paths.appDir, target));
  for (const required of [
    "web/index.html",
    "web/family/index.html",
    "web/hub-service.mjs",
    "web/serve.mjs",
    "server/app.js",
    "server/operations.js",
    "package.json",
  ]) {
    assert.ok(required in manifest.files, `manifest must include ${required}`);
  }
  for (const excluded of [
    "web/deploy.mjs",
    "web/README.md",
    "web/travel/index.html",
    "server/travel/app.mjs",
  ]) {
    assert.ok(!(excluded in manifest.files), `manifest must exclude ${excluded}`);
  }

  const template = await readFile(paths.configTemplate, "utf8");
  const parsed = parseEnvText(template);
  assert.equal(parsed.HUB_HOST, "127.0.0.1");
  assert.equal(parsed.HUB_PORT, "8787");
  assert.equal(parsed.HUB_ADMIN_USER, undefined);
  assert.equal(parsed.HUB_ADMIN_PASSWORD, undefined);
  assert.doesNotMatch(template, /HUB_ADMIN_PASSWORD=[^\s#<]/);

  const scope = await readFile(paths.scopeFile, "utf8");
  assert.match(scope, /dawkins-family-hub\/lan-scope v1/);
  assert.match(scope, /^wan=deny$/m);
  assert.match(scope, /^default=deny$/m);
  assert.doesNotMatch(scope, /0\.0\.0\.0\/0/);
  for (const source of scope.match(/^allow_sources=(.+)$/m)[1].split(",")) {
    assert.ok(isLanCidr(source), `${source} must be LAN-only`);
  }

  const state = JSON.parse(await readFile(paths.stateFile, "utf8"));
  assert.equal(state.releaseId, result.releaseId);
  assert.equal(state.current, target);
});

test("install refuses a WAN or public bind in the owner config", async (t) => {
  for (const host of ["0.0.0.0", "203.0.113.7", "example.com"]) {
    const root = await makeRoot(t);
    const paths = resolvePaths(root);
    await mkdir(paths.configDir, { recursive: true });
    await writeFile(paths.configFile, `HUB_HOST=${host}\n`);

    await assert.rejects(
      () => install(root),
      /no WAN listener|private LAN/,
      host,
    );
    assert.equal(await exists(paths.current), false, host);
  }
});

test("update switches releases, keeps the old release and records the backup", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);

  const first = await install(root);
  const firstTarget = await readlink(paths.current);

  const second = await runDeploy({ action: "update", root, apply: true });
  assert.equal(second.applied, true);
  assert.notEqual(second.releaseId, first.releaseId);
  assert.equal(second.previousRelease, firstTarget);

  const target = await readlink(paths.current);
  assert.equal(target, `releases/${second.releaseId}`);
  assert.equal(await exists(join(paths.appDir, firstTarget)), true);
  assert.equal(await exists(join(paths.appDir, target)), true);

  const status = await runDeploy({ action: "status", root });
  assert.equal(status.current, target);
  assert.equal(status.state.previousRelease, firstTarget);
  assert.ok(status.backups.length >= 2);

  const updateBackup = (
    await Promise.all(
      status.backups.map(async (entry) => ({
        entry,
        record: await verifyBackup(entry.dir),
      })),
    )
  ).find(({ record }) => record.reason === "update");
  assert.ok(updateBackup, "expected an update backup");
  assert.equal(updateBackup.record.previousRelease, firstTarget);
  assert.ok(updateBackup.record.files.length > 0);
  assert.equal(
    await exists(join(updateBackup.entry.dir, "bundle", "web", "index.html")),
    true,
  );
});

test("F-001: backups holding hub.env credentials are owner-only, restore keeps 0600", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);
  await mkdir(paths.configDir, { recursive: true });
  const ownerConfig = "HUB_ADMIN_USER=owner\nHUB_ADMIN_PASSWORD=s3cret-pass\n";
  await writeFile(paths.configFile, ownerConfig, { mode: 0o644 });

  await install(root);
  await runDeploy({ action: "update", root, apply: true });
  await runDeploy({ action: "rollback", root, apply: true });

  const mode = async (path) => (await stat(path)).mode & 0o777;
  for (const dir of [paths.backups, paths.configDir, paths.stateDir]) {
    assert.equal(await mode(dir), 0o700, dir);
  }
  const { backups } = await runDeploy({ action: "status", root });
  const withConfig = [];
  for (const { dir } of backups) {
    assert.equal(await mode(dir), 0o700, dir);
    const copy = join(dir, "config", "hub.env");
    if (!(await exists(copy))) continue;
    withConfig.push(copy);
    assert.equal(await mode(join(dir, "config")), 0o700, copy);
    assert.equal(await mode(copy), 0o600, copy);
  }
  assert.ok(withConfig.length >= 2, "update and rollback must snapshot hub.env");
  // rollback restored hub.env from a backup: still owner-only, content intact.
  assert.equal(await mode(paths.configFile), 0o600);
  assert.equal(await readFile(paths.configFile, "utf8"), ownerConfig);
});

test("a failed health check automatically rolls the update back", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);

  const first = await install(root);
  const firstTarget = await readlink(paths.current);
  const port = await closedLoopbackPort();

  await assert.rejects(
    () =>
      runDeploy({
        action: "update",
        root,
        apply: true,
        healthUrl: `http://127.0.0.1:${port}/healthz`,
        healthTimeoutMs: 500,
      }),
    /rolled back/,
  );

  assert.equal(await readlink(paths.current), firstTarget);
  const state = JSON.parse(await readFile(paths.stateFile, "utf8"));
  assert.equal(state.releaseId, first.releaseId);
  assert.equal(state.current, firstTarget);
});

test("rollback restores the previous release and snapshots the rollback", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);

  const first = await install(root);
  const firstTarget = await readlink(paths.current);
  const second = await runDeploy({ action: "update", root, apply: true });
  assert.equal(await readlink(paths.current), `releases/${second.releaseId}`);

  const result = await runDeploy({ action: "rollback", root, apply: true });
  assert.equal(result.applied, true);
  assert.equal(await readlink(paths.current), firstTarget);

  const state = JSON.parse(await readFile(paths.stateFile, "utf8"));
  assert.equal(state.releaseId, first.releaseId);
  assert.equal(state.current, firstTarget);
  assert.ok(state.restoredFrom);

  const status = await runDeploy({ action: "status", root });
  assert.ok(status.backups.some((entry) => entry.reason === "rollback"));
});

test("uninstall removes only managed files and preserves owner config and backups", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);
  const result = await install(root);

  await mkdir(paths.configDir, { recursive: true });
  const ownerConfig = "HUB_HOST=127.0.0.1\nHUB_PORT=8787\n";
  await writeFile(paths.configFile, ownerConfig);

  const removed = await runDeploy({ action: "uninstall", root, apply: true });
  assert.equal(removed.applied, true);
  assert.equal(removed.backupsRetained, true);

  assert.equal(await exists(paths.current), false);
  assert.equal(await exists(paths.releases), false);
  assert.equal(await exists(paths.stateDir), false);
  assert.equal(await exists(paths.scopeFile), false);
  assert.equal(await exists(paths.configTemplate), false);
  assert.equal(await exists(paths.backups), true);
  assert.equal(await readFile(paths.configFile, "utf8"), ownerConfig);

  const status = await runDeploy({ action: "status", root });
  assert.equal(status.current, null);
  assert.ok(status.backups.length >= 1);
  const uninstallBackup = status.backups.find(
    (entry) => entry.reason === "uninstall",
  );
  assert.ok(uninstallBackup);
  const record = await verifyBackup(uninstallBackup.dir);
  assert.equal(record.previousRelease, `releases/${result.releaseId}`);
});

test("uninstall refuses a firewall scope it did not create", async (t) => {
  const root = await makeRoot(t);
  const paths = resolvePaths(root);
  await install(root);

  await writeFile(paths.scopeFile, "# owner-managed rules\nwan=allow\n");
  await assert.rejects(
    () => runDeploy({ action: "uninstall", root, apply: true }),
    /not created by this tool/,
  );
  assert.equal(await exists(paths.current), true);
  assert.equal(await readFile(paths.scopeFile, "utf8"), "# owner-managed rules\nwan=allow\n");
});

test("firewall scope refuses WAN sources and binds", () => {
  const scope = buildLanScope({ port: 8787 });
  assert.equal(scope.wan, "deny");
  assert.equal(scope.defaultPolicy, "deny");
  assert.deepEqual(scope.allowSources, [...DEFAULT_LAN_SOURCES]);
  const text = formatLanScope(scope);
  assert.match(text, /^wan=deny$/m);
  assert.doesNotMatch(text, /0\.0\.0\.0\/0/);

  assert.throws(
    () => buildLanScope({ port: 8787, allowSources: ["0.0.0.0/0"] }),
    /would expose the service to WAN/,
  );
  assert.throws(
    () => buildLanScope({ port: 8787, allowSources: ["::/0"] }),
    /would expose the service to WAN/,
  );
  for (const source of ["203.0.113.0/24", "8.8.8.0/24", "192.0.0.0/8"]) {
    assert.throws(
      () => buildLanScope({ port: 8787, allowSources: [source] }),
      /not a loopback or private LAN range/,
      source,
    );
  }
  assert.throws(
    () => buildLanScope({ port: 8787, bindHost: "0.0.0.0" }),
    /no WAN listener/,
  );
  assert.throws(
    () => buildLanScope({ port: 8787, bindHost: "203.0.113.7" }),
    /no WAN listener/,
  );
  assert.equal(
    buildLanScope({ port: 8787, bindHost: "192.168.8.1" }).bind,
    "192.168.8.1",
  );

  for (const cidr of [
    "127.0.0.1/32",
    "10.1.2.0/24",
    "172.16.0.0/12",
    "192.168.8.0/24",
    "fc00::/7",
    "fe80::/10",
    "::1/128",
  ]) {
    assert.equal(isLanCidr(cidr), true, cidr);
  }
  for (const cidr of [
    "0.0.0.0/0",
    "::/0",
    "8.8.8.8/32",
    "100.64.0.0/10",
    "192.0.0.0/8",
    "not-a-cidr",
  ]) {
    assert.equal(isLanCidr(cidr), false, cidr);
  }
});

test("owner env validation fails closed", () => {
  assert.throws(
    () => validateHubEnv("HUB_HOST=192.168.8.1\n"),
    /HUB_ALLOW_LAN_BIND=true/,
  );
  assert.deepEqual(
    validateHubEnv("HUB_HOST=192.168.8.1\nHUB_ALLOW_LAN_BIND=true\nHUB_PORT=9000\n"),
    { host: "192.168.8.1", port: 9000, adapter: "mock" },
  );
  assert.throws(
    () => validateHubEnv("HUB_ADAPTER=live\n"),
    /only the mock adapter/,
  );
  assert.throws(
    () => validateHubEnv("HUB_ADMIN_USER=admin\n"),
    /must be set together/,
  );
  assert.throws(
    () => validateHubEnv("HUB_PORT=70000\n"),
    /HUB_PORT/,
  );
  assert.deepEqual(parseEnvText('# c\nHUB_HOST="127.0.0.1"\nexport HUB_PORT=8787\n'), {
    HUB_HOST: "127.0.0.1",
    HUB_PORT: "8787",
  });
});

test("the installed release starts and serves the real pipeline", async (t) => {
  const root = await makeRoot(t);
  await install(root);
  const paths = resolvePaths(root);
  const target = await readlink(paths.current);

  const deployed = await import(
    pathToFileURL(join(paths.appDir, target, "web", "hub-service.mjs")).href
  );
  const hub = await deployed.startHubService({
    host: "127.0.0.1",
    port: 0,
    config: baseConfig(),
    logger: { error: () => {} },
  });
  t.after(() => hub.close());

  const home = await fetch(`${hub.url}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Dawkins Family Hub|dashboard/i);

  const family = await fetch(`${hub.url}/family/`);
  assert.equal(family.status, 200);

  const login = await signIn(hub.url);
  assert.equal(login.status, 200);
  const status = await request(hub.url, "/api/operations/system.status", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(status.status, 200);
  assert.equal(status.json.operation, "system.status");

  const unwired = await request(hub.url, "/api/operations/network.status", {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });
  assert.equal(unwired.status, 404);
  assert.equal(unwired.json.error.code, "operation_not_found");
});

test("the CLI installs and reports status through the real entry point", async (t) => {
  const root = await makeRoot(t);

  const installRun = spawnSync(
    process.execPath,
    ["web/deploy.mjs", "install", "--root", root, "--apply", "--json"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(installRun.status, 0, installRun.stderr);
  const installed = JSON.parse(installRun.stdout);
  assert.equal(installed.action, "install");
  assert.equal(installed.applied, true);

  const statusRun = spawnSync(
    process.execPath,
    ["web/deploy.mjs", "status", "--root", root],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(statusRun.status, 0, statusRun.stderr);
  assert.match(statusRun.stdout, /current: releases\//);
  assert.match(statusRun.stdout, /backups: 1/);

  const dryRun = spawnSync(
    process.execPath,
    ["web/deploy.mjs", "update", "--root", root],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /dry-run: update/);
});

#!/usr/bin/env node
/**
 * WS6 reversible deployment tool.
 *
 * The tool stages the reference LAN service as versioned releases and switches
 * a `current` symlink atomically. Every mutating action:
 *
 *   1. validates the owner configuration (LAN-only bind, mock adapter, paired
 *      credentials) before writing anything;
 *   2. copies the audited bundle into `releases/<id>` and verifies every file
 *      against a SHA-256 manifest;
 *   3. snapshots the previous release, config and firewall scope under
 *      `backups/<stamp>-<reason>/` with its own integrity manifest;
 *   4. switches `current`, then runs an optional loopback/LAN health check;
 *   5. restores the snapshot automatically when the health check fails.
 *
 * Default mode is a dry run. `--apply` is required for any write, so an agent
 * can inspect the plan but cannot change a host implicitly. The tool never
 * applies firewall rules; it writes a declarative LAN-only scope file for the
 * owner. It never writes credentials of its own; the owner's `hub.env` (which
 * may hold HUB_ADMIN_PASSWORD) is copied only into owner-only backups (dirs
 * 0700, file 0600) and restored as 0600. It never writes outside the `--root`
 * layout it owns.
 *
 * Router firmware integration remains owner-gated hardware work. This bundle
 * is the reference LAN service used for verification; it does not claim a
 * router runtime.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_ADAPTERS } from "../server/config.js";
import { assertBindHost, isLoopbackBind } from "./hub-service.mjs";
import { STATIC_FILES } from "./serve.mjs";

export const APP_DIR = "opt/dawkins-family-hub";
export const SCOPE_MARKER = "dawkins-family-hub/lan-scope v1";
export const ACTIONS = Object.freeze([
  "install",
  "update",
  "rollback",
  "uninstall",
  "status",
]);

export const DEFAULT_LAN_SOURCES = Object.freeze([
  "127.0.0.1/32",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
]);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function stamp(now) {
  return new Date(now()).toISOString().replace(/[-:.]/g, "");
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function listFiles(dir, base = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(full, base)));
    } else if (entry.isFile()) {
      files.push(full.slice(base.length + 1).split("\\").join("/"));
    }
  }
  return files.sort();
}

export function resolvePaths(root) {
  if (typeof root !== "string" || root.trim() === "") {
    throw new Error("--root is required");
  }
  const appDir = join(resolve(root), APP_DIR);
  return {
    root: resolve(root),
    appDir,
    releases: join(appDir, "releases"),
    current: join(appDir, "current"),
    backups: join(appDir, "backups"),
    configDir: join(appDir, "config"),
    configFile: join(appDir, "config", "hub.env"),
    configTemplate: join(appDir, "config", "hub.env.example"),
    scopeDir: join(appDir, "firewall"),
    scopeFile: join(appDir, "firewall", "lan-scope.txt"),
    stateDir: join(appDir, "state"),
    stateFile: join(appDir, "state", "release.json"),
  };
}

function minimumPrefix(address, version) {
  if (version === 4) {
    const octets = address.split(".").map(Number);
    if (octets[0] === 127) return 8;
    if (octets[0] === 10) return 8;
    if (octets[0] === 192 && octets[1] === 168) return 16;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return 12;
    if (octets[0] === 169 && octets[1] === 254) return 16;
    return null;
  }
  const lower = address.toLowerCase();
  if (lower === "::1") return 128;
  if (/^f[cd][0-9a-f]{2}:/.test(lower)) return 7;
  if (/^fe[89ab][0-9a-f]:/.test(lower)) return 10;
  return null;
}

/** True only for a loopback or private-LAN CIDR that cannot span WAN space. */
export function isLanCidr(cidr) {
  if (typeof cidr !== "string") return false;
  const parts = cidr.trim().split("/");
  if (parts.length !== 2) return false;
  const [address, prefixText] = parts;
  const version = isIP(address);
  const prefix = Number(prefixText);
  if (version === 0 || !Number.isInteger(prefix) || prefix < 0) return false;
  const minimum = minimumPrefix(address, version);
  if (minimum === null) return false;
  return prefix >= minimum && prefix <= (version === 4 ? 32 : 128);
}

/**
 * Build the declarative LAN-only firewall scope. Public sources, `0.0.0.0/0`,
 * `::/0` and non-private binds are refused. The tool never applies the scope;
 * an owner applies it to the router firewall during hardware acceptance.
 */
export function buildLanScope({
  port,
  bindHost = "127.0.0.1",
  allowSources = DEFAULT_LAN_SOURCES,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("LAN scope port must be an integer between 1 and 65535");
  }
  const host = assertBindHost(bindHost, { allowLanBind: !isLoopbackBind(bindHost) });
  const sources = [...allowSources].map((source) => String(source).trim());
  if (sources.length === 0) {
    throw new Error("LAN scope needs at least one loopback or private source range");
  }
  for (const source of sources) {
    const [address] = source.split("/");
    if (source === "0.0.0.0/0" || source === "::/0") {
      throw new Error(
        `Refusing LAN scope: ${source} would expose the service to WAN`,
      );
    }
    if (!isLanCidr(source)) {
      throw new Error(
        `Refusing LAN scope: ${source} is not a loopback or private LAN range`,
      );
    }
    if (address === "0.0.0.0" || address === "::") {
      throw new Error(
        `Refusing LAN scope: ${source} would expose the service to WAN`,
      );
    }
  }
  return {
    marker: SCOPE_MARKER,
    service: "dawkins-family-hub",
    transport: "tcp",
    port,
    bind: host,
    allowSources: sources,
    defaultPolicy: "deny",
    wan: "deny",
  };
}

export function formatLanScope(scope) {
  return [
    `# marker: ${scope.marker}`,
    "# Dawkins Family Hub LAN-only firewall scope.",
    "# The owner applies this to the router firewall; this tool never applies it.",
    `service=${scope.service}`,
    `transport=${scope.transport}`,
    `port=${scope.port}`,
    `bind=${scope.bind}`,
    `allow_sources=${scope.allowSources.join(",")}`,
    `default=${scope.defaultPolicy}`,
    `wan=${scope.wan}`,
    "",
  ].join("\n");
}

export function parseEnvText(text) {
  const env = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice(7) : line;
    const separator = withoutExport.indexOf("=");
    if (separator === -1) continue;
    const key = withoutExport.slice(0, separator).trim();
    let value = withoutExport.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/**
 * Validate an owner-provided `hub.env`. Fails closed on a WAN/public bind, a
 * private bind without the explicit opt-in, a non-mock adapter, or partial
 * administrator credentials. Never returns credential values.
 */
export function validateHubEnv(text) {
  const env = parseEnvText(text);
  const host = env.HUB_HOST ?? "127.0.0.1";
  assertBindHost(host, { allowLanBind: env.HUB_ALLOW_LAN_BIND === "true" });

  const adapter = env.HUB_ADAPTER ?? "mock";
  if (!SUPPORTED_ADAPTERS.includes(adapter)) {
    throw new Error(
      `Unsupported HUB_ADAPTER "${adapter}" in hub.env; only the mock adapter is available`,
    );
  }

  if (Boolean(env.HUB_ADMIN_USER) !== Boolean(env.HUB_ADMIN_PASSWORD)) {
    throw new Error(
      "HUB_ADMIN_USER and HUB_ADMIN_PASSWORD must be set together in hub.env",
    );
  }

  const port =
    env.HUB_PORT === undefined || env.HUB_PORT === ""
      ? 8787
      : Number(env.HUB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("HUB_PORT must be an integer between 1 and 65535");
  }

  return { host, port, adapter };
}

/** Collect exactly the files the LAN service needs, with content hashes. */
export async function collectBundle({ repoRoot = REPO_ROOT, now = Date.now } = {}) {
  const webDir = join(repoRoot, "web");
  const files = new Map();
  const staticFiles = new Set(
    [...STATIC_FILES.values()].map((asset) => asset.file),
  );
  for (const file of staticFiles) {
    files.set(`web/${file}`, await readFile(join(webDir, file)));
  }
  files.set("web/hub-service.mjs", await readFile(join(webDir, "hub-service.mjs")));
  files.set("web/serve.mjs", await readFile(join(webDir, "serve.mjs")));

  const serverDir = join(repoRoot, "server");
  for (const file of await listFiles(serverDir)) {
    if (!file.endsWith(".js")) continue;
    files.set(`server/${file}`, await readFile(join(serverDir, file)));
  }

  files.set(
    "package.json",
    Buffer.from(
      `${JSON.stringify(
        {
          name: "dawkins-family-hub",
          private: true,
          type: "module",
          description:
            "LAN-only Dawkins Family Hub reference bundle; no runtime dependencies.",
        },
        null,
        2,
      )}\n`,
    ),
  );

  const fileHashes = {};
  for (const path of [...files.keys()].sort()) {
    fileHashes[path] = sha256(files.get(path));
  }
  const contentHash = sha256(
    Object.entries(fileHashes)
      .map(([path, hash]) => `${path}\0${hash}`)
      .join("\n"),
  ).slice(0, 12);
  const releaseId = `${contentHash}-${stamp(now)}-${randomBytes(3).toString("hex")}`;

  return {
    releaseId,
    contentHash,
    createdAt: new Date(now()).toISOString(),
    files,
    manifest: { releaseId, contentHash, createdAt: new Date(now()).toISOString(), files: fileHashes },
  };
}

async function writeRelease(paths, bundle) {
  const releaseDir = join(paths.releases, bundle.releaseId);
  for (const [relativePath, contents] of bundle.files) {
    const target = join(releaseDir, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  await writeFile(
    join(releaseDir, "manifest.json"),
    `${JSON.stringify(bundle.manifest, null, 2)}\n`,
  );
  await verifyRelease(releaseDir);
  return releaseDir;
}

export async function verifyRelease(releaseDir) {
  const manifest = JSON.parse(
    await readFile(join(releaseDir, "manifest.json"), "utf8"),
  );
  for (const [relativePath, expected] of Object.entries(manifest.files)) {
    const actual = sha256(await readFile(join(releaseDir, relativePath)));
    if (actual !== expected) {
      throw new Error(`Release integrity check failed for ${relativePath}`);
    }
  }
  return manifest;
}

async function pointCurrent(paths, target) {
  if (!/^releases\/[A-Za-z0-9._-]+$/.test(target)) {
    throw new Error(`Refusing to point current at an unexpected target: ${target}`);
  }
  await mkdir(paths.appDir, { recursive: true });
  const temporary = join(paths.appDir, `.current-${randomBytes(4).toString("hex")}`);
  await symlink(target, temporary);
  await rename(temporary, paths.current);
}

async function readCurrentTarget(paths) {
  if (!(await exists(paths.current))) return null;
  return readlink(paths.current);
}

/** chmod too: mkdir's mode is masked by umask and ignored for an existing dir. */
async function privateDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

/** Copy the owner's hub.env (may hold HUB_ADMIN_PASSWORD) as owner-only. */
async function copySecret(from, to) {
  await privateDir(dirname(to));
  await cp(from, to);
  await chmod(to, 0o600);
}

async function writeState(paths, state) {
  await privateDir(paths.stateDir);
  await writeFile(paths.stateFile, `${JSON.stringify(state, null, 2)}\n`);
}

async function readState(paths) {
  if (!(await exists(paths.stateFile))) return null;
  return JSON.parse(await readFile(paths.stateFile, "utf8"));
}

async function assertScopeManaged(paths) {
  if (!(await exists(paths.scopeFile))) return;
  const text = await readFile(paths.scopeFile, "utf8");
  if (!text.includes(SCOPE_MARKER)) {
    throw new Error(
      `Refusing to touch ${paths.scopeFile}: it was not created by this tool`,
    );
  }
}

async function writeScope(paths, { port, bindHost }) {
  await assertScopeManaged(paths);
  await mkdir(paths.scopeDir, { recursive: true });
  await writeFile(
    paths.scopeFile,
    formatLanScope(buildLanScope({ port, bindHost })),
  );
}

/** Port and bind for the scope file: validated owner config, else safe defaults. */
async function resolveScopeTarget(paths) {
  if (!(await exists(paths.configFile))) {
    return { port: 8787, bindHost: "127.0.0.1" };
  }
  const config = validateHubEnv(await readFile(paths.configFile, "utf8"));
  return { port: config.port, bindHost: config.host };
}

const CONFIG_TEMPLATE = [
  "# Dawkins Family Hub reference service configuration (WS6).",
  "# Runtime only. The installer never writes credentials here.",
  "HUB_ADAPTER=mock",
  "HUB_HOST=127.0.0.1",
  "HUB_PORT=8787",
  "# To serve family devices on the private LAN, use a private literal address",
  "# and opt in explicitly. Never use 0.0.0.0, :: or a public address.",
  "# HUB_HOST=192.168.8.1",
  "# HUB_ALLOW_LAN_BIND=true",
  "# Administrator credentials are supplied at runtime. Set both or neither:",
  "# HUB_ADMIN_USER=<runtime only>",
  "# HUB_ADMIN_PASSWORD=<runtime only>",
  "",
].join("\n");

async function ensureConfigTemplate(paths) {
  if (await exists(paths.configTemplate)) return;
  await privateDir(paths.configDir);
  await writeFile(paths.configTemplate, CONFIG_TEMPLATE);
}

async function hashTree(dir) {
  const files = await listFiles(dir);
  return Promise.all(
    files
      .filter((file) => file !== "backup.json")
      .map(async (file) => {
        const contents = await readFile(join(dir, file));
        return { path: file, sha256: sha256(contents), bytes: contents.length };
      }),
  );
}

async function snapshot(paths, { reason, now }) {
  await privateDir(paths.backups);
  const dir = join(
    paths.backups,
    `${stamp(now)}-${reason}-${randomBytes(2).toString("hex")}`,
  );
  await privateDir(dir);

  const record = {
    reason,
    createdAt: new Date(now()).toISOString(),
    previousRelease: null,
    bundle: false,
    config: false,
    scope: false,
    files: [],
  };

  if (await exists(paths.current)) {
    record.previousRelease = await readlink(paths.current);
    const resolved = await realpath(paths.current);
    await cp(resolved, join(dir, "bundle"), { recursive: true });
    record.bundle = true;
  }
  if (await exists(paths.configFile)) {
    await copySecret(paths.configFile, join(dir, "config", "hub.env"));
    record.config = true;
  }
  if (await exists(paths.scopeFile)) {
    await mkdir(join(dir, "firewall"), { recursive: true });
    await cp(paths.scopeFile, join(dir, "firewall", "lan-scope.txt"));
    record.scope = true;
  }

  record.files = await hashTree(dir);
  await writeFile(join(dir, "backup.json"), `${JSON.stringify(record, null, 2)}\n`);
  return { dir, record };
}

export async function verifyBackup(dir) {
  const record = JSON.parse(await readFile(join(dir, "backup.json"), "utf8"));
  for (const file of record.files) {
    const actual = sha256(await readFile(join(dir, file.path)));
    if (actual !== file.sha256) {
      throw new Error(`Backup integrity check failed for ${file.path}`);
    }
  }
  return record;
}

async function restoreScopeFromBackup(paths, snapshotDir) {
  const saved = join(snapshotDir, "firewall", "lan-scope.txt");
  if (await exists(saved)) {
    await mkdir(paths.scopeDir, { recursive: true });
    await cp(saved, paths.scopeFile);
    return;
  }
  if (await exists(paths.scopeFile)) {
    await assertScopeManaged(paths);
    await rm(paths.scopeFile, { force: true });
  }
}

async function restoreFromBackup(paths, { dir, record }, { now }) {
  let target = record.previousRelease;
  if (target && (await exists(join(paths.appDir, target)))) {
    await pointCurrent(paths, target);
  } else if (record.bundle) {
    const restoredId = `restored-${stamp(now)}-${randomBytes(3).toString("hex")}`;
    await cp(join(dir, "bundle"), join(paths.releases, restoredId), {
      recursive: true,
    });
    target = `releases/${restoredId}`;
    await pointCurrent(paths, target);
  } else {
    throw new Error("Backup contains no restorable release");
  }

  if (record.config) {
    await copySecret(join(dir, "config", "hub.env"), paths.configFile);
  }
  await restoreScopeFromBackup(paths, dir);

  await writeState(paths, {
    releaseId: target.slice("releases/".length),
    current: target,
    installedAt: new Date(now()).toISOString(),
    restoredFrom: dir,
  });
  return target;
}

async function checkHealth(url, timeoutMs) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Health check URL is invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Health check URL must be http or https");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!isLoopbackBind(host) && !isLanCidr(`${host}/128`) && !isLanCidr(`${host}/32`)) {
    throw new Error("Refusing health check to a non-loopback, non-LAN URL");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "error",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`health check returned HTTP ${response.status}`);
    }
    return true;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`health check timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readBackups(paths) {
  if (!(await exists(paths.backups))) return [];
  const entries = (await readdir(paths.backups)).sort().reverse();
  const backups = [];
  for (const entry of entries) {
    const dir = join(paths.backups, entry);
    const info = await lstat(dir);
    if (!info.isDirectory()) continue;
    try {
      const record = await verifyBackup(dir);
      backups.push({ dir, record });
    } catch {
      backups.push({ dir, record: null, corrupt: true });
    }
  }
  return backups;
}

async function findRollbackTarget(paths) {
  const backups = await readBackups(paths);
  const current = await readCurrentTarget(paths);
  return (
    backups.find(
      (backup) =>
        backup.record &&
        backup.record.reason !== "rollback" &&
        backup.record.previousRelease &&
        backup.record.previousRelease !== current,
    ) ?? null
  );
}

async function assertManagedCurrent(path) {
  if (!(await exists(path))) return;
  const info = await lstat(path);
  if (!info.isSymbolicLink() && info.isDirectory()) {
    throw new Error(
      `Refusing to remove ${path}: it is a real directory, not the managed symlink`,
    );
  }
}

async function assertManagedReleases(path) {
  if (!(await exists(path))) return;
  const info = await lstat(path);
  if (info.isSymbolicLink()) {
    throw new Error(`Refusing to remove ${path}: it is a symlink`);
  }
}

async function install({ paths, apply, plan, healthUrl, healthTimeoutMs, now, repoRoot }) {
  if (await exists(paths.current)) {
    throw new Error("already installed; use update");
  }
  if (await exists(paths.configFile)) {
    validateHubEnv(await readFile(paths.configFile, "utf8"));
  }

  const bundle = await collectBundle({ repoRoot, now });
  const scopeTarget = await resolveScopeTarget(paths);
  plan.push(`create release releases/${bundle.releaseId}`);
  plan.push("snapshot any prior state under backups/");
  plan.push("write config/hub.env.example (credential-free)");
  plan.push("write firewall/lan-scope.txt (LAN-only, not applied)");
  plan.push("point current at the new release");
  if (healthUrl) plan.push(`health check ${healthUrl}`);

  if (!apply) {
    return { action: "install", applied: false, plan, releaseId: bundle.releaseId };
  }

  const templateExisted = await exists(paths.configTemplate);
  const scopeExisted = await exists(paths.scopeFile);
  await writeRelease(paths, bundle);
  const backup = await snapshot(paths, { reason: "install", now });
  await pointCurrent(paths, `releases/${bundle.releaseId}`);
  await ensureConfigTemplate(paths);
  await writeScope(paths, scopeTarget);
  await writeState(paths, {
    releaseId: bundle.releaseId,
    current: `releases/${bundle.releaseId}`,
    installedAt: new Date(now()).toISOString(),
    previousRelease: backup.record.previousRelease,
  });

  if (healthUrl) {
    try {
      await checkHealth(healthUrl, healthTimeoutMs);
    } catch (error) {
      await rm(paths.current, { force: true });
      await rm(paths.stateDir, { recursive: true, force: true });
      if (scopeExisted) {
        await restoreScopeFromBackup(paths, backup.dir);
      } else {
        await rm(paths.scopeFile, { force: true });
      }
      if (!templateExisted) await rm(paths.configTemplate, { force: true });
      await rm(join(paths.releases, bundle.releaseId), {
        recursive: true,
        force: true,
      });
      throw new Error(
        `health check failed; install rolled back: ${error.message}`,
      );
    }
  }

  return {
    action: "install",
    applied: true,
    plan,
    releaseId: bundle.releaseId,
    backup: backup.dir,
  };
}

async function update({ paths, apply, plan, healthUrl, healthTimeoutMs, now, repoRoot }) {
  const previousRelease = await readCurrentTarget(paths);
  if (!previousRelease) {
    throw new Error("not installed; run install first");
  }
  if (await exists(paths.configFile)) {
    validateHubEnv(await readFile(paths.configFile, "utf8"));
  }

  const bundle = await collectBundle({ repoRoot, now });
  const scopeTarget = await resolveScopeTarget(paths);
  plan.push(`create release releases/${bundle.releaseId}`);
  plan.push(`snapshot current (${previousRelease}) under backups/`);
  plan.push("refresh firewall/lan-scope.txt (LAN-only, not applied)");
  plan.push(`point current from ${previousRelease} to releases/${bundle.releaseId}`);
  if (healthUrl) plan.push(`health check ${healthUrl}; roll back on failure`);

  if (!apply) {
    return {
      action: "update",
      applied: false,
      plan,
      releaseId: bundle.releaseId,
      previousRelease,
    };
  }

  await writeRelease(paths, bundle);
  const backup = await snapshot(paths, { reason: "update", now });
  await writeScope(paths, scopeTarget);
  await pointCurrent(paths, `releases/${bundle.releaseId}`);
  await writeState(paths, {
    releaseId: bundle.releaseId,
    current: `releases/${bundle.releaseId}`,
    installedAt: new Date(now()).toISOString(),
    previousRelease,
  });

  if (healthUrl) {
    try {
      await checkHealth(healthUrl, healthTimeoutMs);
    } catch (error) {
      await restoreFromBackup(paths, backup, { now });
      throw new Error(
        `health check failed; update rolled back to ${previousRelease}: ${error.message}`,
      );
    }
  }

  return {
    action: "update",
    applied: true,
    plan,
    releaseId: bundle.releaseId,
    previousRelease,
    backup: backup.dir,
  };
}

async function rollback({ paths, apply, plan, healthUrl, healthTimeoutMs, now }) {
  const target = await findRollbackTarget(paths);
  if (!target) {
    throw new Error("no backup with a previous release to roll back to");
  }
  const current = await readCurrentTarget(paths);
  plan.push(`restore ${target.dir}`);
  plan.push(`point current from ${current} to the snapshot's previous release`);
  plan.push("snapshot the pre-rollback release so the rollback is reversible");
  if (healthUrl) plan.push(`health check ${healthUrl}`);

  if (!apply) {
    return { action: "rollback", applied: false, plan, backup: target.dir };
  }

  const safety = await snapshot(paths, { reason: "rollback", now });
  await restoreFromBackup(paths, target, { now });

  if (healthUrl) {
    try {
      await checkHealth(healthUrl, healthTimeoutMs);
    } catch (error) {
      await restoreFromBackup(paths, safety, { now });
      throw new Error(
        `health check failed; rollback reverted: ${error.message}`,
      );
    }
  }

  return {
    action: "rollback",
    applied: true,
    plan,
    backup: target.dir,
    restoredFrom: target.dir,
    safety: safety.dir,
  };
}

async function uninstall({ paths, apply, plan, purge, now }) {
  if (await exists(paths.scopeFile)) await assertScopeManaged(paths);
  await assertManagedCurrent(paths.current);
  await assertManagedReleases(paths.releases);

  plan.push("snapshot the current release under backups/");
  plan.push("remove current, releases and state");
  plan.push("remove the managed LAN scope and config template");
  plan.push("keep config/hub.env and backups/ for the owner");
  if (purge) plan.push("purge backups as requested");

  if (!apply) {
    return { action: "uninstall", applied: false, plan };
  }

  const backup = await snapshot(paths, { reason: "uninstall", now });
  await rm(paths.current, { force: true });
  await rm(paths.releases, { recursive: true, force: true });
  await rm(paths.stateDir, { recursive: true, force: true });
  if (await exists(paths.scopeFile)) await rm(paths.scopeFile, { force: true });
  if (await exists(paths.configTemplate)) {
    await rm(paths.configTemplate, { force: true });
  }
  if (purge) {
    await rm(paths.backups, { recursive: true, force: true });
  }

  return {
    action: "uninstall",
    applied: true,
    plan,
    backup: backup.dir,
    backupsRetained: !purge,
  };
}

async function status({ paths, now }) {
  const current = await readCurrentTarget(paths);
  const state = await readState(paths);
  const backups = await readBackups(paths);
  return {
    action: "status",
    applied: false,
    current,
    state,
    installedAt: state?.installedAt ?? null,
    backups: backups.map((backup) => ({
      dir: backup.dir,
      reason: backup.record?.reason ?? "unreadable",
      previousRelease: backup.record?.previousRelease ?? null,
      corrupt: Boolean(backup.corrupt),
    })),
    checkedAt: new Date(now()).toISOString(),
    paths,
  };
}

export async function runDeploy({
  action,
  root,
  repoRoot = REPO_ROOT,
  apply = false,
  healthUrl = null,
  healthTimeoutMs = 2000,
  purge = false,
  now = Date.now,
} = {}) {
  if (!ACTIONS.includes(action)) {
    throw new Error(`Unknown action "${action}"; expected ${ACTIONS.join(", ")}`);
  }
  const paths = resolvePaths(root);
  if (healthUrl && (!Number.isInteger(healthTimeoutMs) || healthTimeoutMs < 1)) {
    throw new Error("health timeout must be a positive integer");
  }
  const options = {
    paths,
    apply: Boolean(apply),
    plan: [],
    healthUrl,
    healthTimeoutMs,
    purge: Boolean(purge),
    now,
    repoRoot,
  };
  switch (action) {
    case "install":
      return install(options);
    case "update":
      return update(options);
    case "rollback":
      return rollback(options);
    case "uninstall":
      return uninstall(options);
    case "status":
      return status(options);
    default:
      throw new Error(`Unsupported action "${action}"`);
  }
}

function usage() {
  return [
    "Usage: node web/deploy.mjs <install|update|rollback|uninstall|status> --root <dir> [options]",
    "",
    "Options:",
    "  --apply                     write changes (default is a dry run)",
    "  --health-url <url>          loopback/LAN /healthz URL checked after switch",
    "  --health-timeout-ms <n>     health check timeout (default 2000)",
    "  --purge                     uninstall also removes backups",
    "  --json                      print the result as JSON",
    "  --help                      show this help",
    "",
    "The tool never applies firewall rules. Backups of hub.env are owner-only (0600).",
  ].join("\n");
}

function parseCli(argv) {
  const [action, ...rest] = argv;
  const options = {
    action,
    root: null,
    apply: false,
    healthUrl: null,
    healthTimeoutMs: 2000,
    purge: false,
    json: false,
    help: false,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const inline = equals === -1 ? null : argument.slice(equals + 1);
    const next = () => {
      if (inline !== null) return inline;
      index += 1;
      return rest[index];
    };
    switch (flag) {
      case "--apply":
        options.apply = true;
        break;
      case "--root":
        options.root = next();
        break;
      case "--health-url":
        options.healthUrl = next();
        break;
      case "--health-timeout-ms":
        options.healthTimeoutMs = Number(next());
        break;
      case "--purge":
        options.purge = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function printResult(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.action === "status") {
    console.log(`current: ${result.current ?? "not installed"}`);
    console.log(`release: ${result.state?.releaseId ?? "none"}`);
    console.log(`backups: ${result.backups.length}`);
    for (const backup of result.backups) {
      console.log(
        `  - ${backup.reason} ${backup.corrupt ? "(corrupt)" : ""} ${
          backup.previousRelease ?? ""
        }`.trimEnd(),
      );
    }
    return;
  }
  if (!result.applied) {
    console.log(`dry-run: ${result.action} (no changes written)`);
    for (const line of result.plan) console.log(`  - ${line}`);
    return;
  }
  console.log(`${result.action}: ok`);
  if (result.releaseId) console.log(`release: ${result.releaseId}`);
  if (result.previousRelease) console.log(`previous: ${result.previousRelease}`);
  if (result.backup) console.log(`backup: ${result.backup}`);
  if (result.backupsRetained) console.log("backups retained");
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  let options;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exit(2);
  }
  if (options.help || !options.action) {
    console.log(usage());
    process.exit(options.help ? 0 : 2);
  }
  if (!options.root) {
    console.error("--root is required");
    console.error(usage());
    process.exit(2);
  }
  runDeploy(options)
    .then((result) => printResult(result, options.json))
    .catch((error) => {
      console.error(`deploy ${options.action} failed: ${error.message}`);
      process.exitCode = 1;
    });
}

// WS6 static safety checks. The connection sheet rides the existing served
// shell (no new asset or service-worker precache entry), renders inert text,
// probes only the service's own /health route, and adds no storage key and no
// Starlink credential/provider URL.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRECACHE_URLS, SW_VERSION } from "../../web/travel/sw.js";
import { CONNECTIVITY_DEPENDENCIES, STARLINK_PROVIDER_STATUS } from "../../web/travel/lib/core.js";
import { STORAGE_KEY_ALLOWLIST } from "../../web/travel/lib/store.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_TRAVEL = join(REPO_ROOT, "web/travel");

test("the connection sheet adds no served asset or precache entry", async () => {
  const top = (await readdir(WEB_TRAVEL, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(top, ["app.js", "icon.svg", "index.html", "manifest.webmanifest", "styles.css", "sw.js"]);

  const lib = (await readdir(join(WEB_TRAVEL, "lib")))
    .filter((name) => name.endsWith(".js"))
    .sort();
  assert.deepEqual(lib, ["core.js", "store.js", "sync-client.js"]);

  assert.match(SW_VERSION, /^dfh-travel-precache-\d+$/);
  assert.equal(Number(SW_VERSION.split("-").pop()) >= 13, true, "the shell version was bumped");
  assert.deepEqual(PRECACHE_URLS, [
    "./",
    "./index.html",
    "./app.js",
    "./sw.js",
    "./styles.css",
    "./manifest.webmanifest",
    "./icon.svg",
    "./lib/core.js",
    "./lib/store.js",
    "./lib/sync-client.js",
  ]);
});

test("app.js imports only the served modules and probes only the local health route", async () => {
  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  const specifiers = [...app.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(specifiers.sort(), ["./lib/core.js", "./lib/store.js", "./lib/sync-client.js"]);

  assert.match(app, /function connectivityHealthUrl\(\)/, "one health URL builder");
  assert.match(app, /new URL\("\/health", location\.origin\)/);
  assert.match(app, /fetch\(connectivityHealthUrl\(\)/, "the probe uses that builder");
  assert.doesNotMatch(app, /fetch\(["'`]https?:/i, "no absolute network fetch in the app");
  assert.doesNotMatch(app, /starlink\.com|192\.168\.100\.1|dishy|terminalId|dishId/i, "no invented provider interface");
  assert.doesNotMatch(app, /accountEmail|STARLINK_TOKEN|providerToken/i, "no Starlink credential field");
});

test("the shell has the connection sheet and the planned-uplink control", async () => {
  const CINEMA_LINK = '<a class="big b-card b-cinema" href="http://192.168.8.1/cinema/index.html">';
  const raw = await readFile(join(WEB_TRAVEL, "index.html"), "utf-8");
  assert.equal(raw.split(CINEMA_LINK).length, 2, "exactly one Cinema link");
  const html = raw.replace(CINEMA_LINK, "");

  for (const id of [
    "connection-sheet",
    "connection-title",
    "connection-summary",
    "connection-hint",
    "connection-lan",
    "connection-wan",
    "connection-internet",
    "connection-uplink",
    "connection-provider",
    "connection-local",
    "connection-deps",
    "connection-checked",
    "connection-refresh",
    "trip-uplink",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `shell has #${id}`);
  }
  assert.match(html, /Connection/);
  assert.match(html, /LAN, uplink and internet/);
  assert.match(html, /Planned internet uplink/);
  assert.doesNotMatch(html, /href="tel:/i, "tel links are generated in JS, not hard-coded");

  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);
  assert.ok(scripts.length >= 1);
  for (const tag of scripts) assert.match(tag, /\bsrc="\.\/[^"]+"/, `script must use a relative src: ${tag}`);
  assert.doesNotMatch(html, /<script\b[^>]*>(?!\s*<\/script>)/i, "no inline script body");
  assert.doesNotMatch(html, /<[^>]+\son\w+\s*=/i, "no inline event handler");
  for (const [, value] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    assert.ok(value.startsWith("./"), `asset must be same-origin relative: ${value}`);
  }
  assert.doesNotMatch(html, /https?:\/\//i, "no remote asset or URL in the shell");
  assert.doesNotMatch(html, /Starlink (password|token|account)/i, "no credential prompt in the shell");
});

test("the unsupported Starlink status and dependency copy are plain data", () => {
  const serialized = JSON.stringify([STARLINK_PROVIDER_STATUS, CONNECTIVITY_DEPENDENCIES]);
  assert.doesNotMatch(serialized, /https?:\/\/|javascript:|<script|<img/i, "plain data only");
  assert.ok(Object.isFrozen(STARLINK_PROVIDER_STATUS));
  for (const entry of CONNECTIVITY_DEPENDENCIES) assert.ok(Object.isFrozen(entry));
  assert.match(JSON.stringify(CONNECTIVITY_DEPENDENCIES), /Tailscale and external services/);
});

test("the connection sheet adds no storage key: probe results stay in memory", async () => {
  assert.deepEqual(
    [...STORAGE_KEY_ALLOWLIST].sort(),
    [
      "dfh.travel.cursor.v1",
      "dfh.travel.device-name.v1",
      "dfh.travel.device.v1",
      "dfh.travel.lastsync.v1",
      "dfh.travel.outbox.v1",
      "dfh.travel.quarantine.v1",
      "dfh.travel.records.v1",
    ].sort()
  );
  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  assert.match(app, /Memory only: a probe result is a convenience/);
  assert.doesNotMatch(app, /localStorage\.setItem|storage\.setItem\([^)]*connectivity/i, "no connectivity persistence");
});

test("all travel sources render inert text and never log or execute code", async () => {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(mjs|js)$/.test(entry.name)) files.push(path);
    }
  };
  await walk(WEB_TRAVEL);
  assert.ok(files.length >= 5);
  for (const file of files) {
    const source = await readFile(file, "utf-8");
    assert.doesNotMatch(source, /(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\s*[=(]/, `${file} raw HTML`);
    assert.doesNotMatch(source, /[^a-zA-Z]eval\(|new Function|child_process|spawnSync|execSync/, `${file} execution`);
    assert.doesNotMatch(source, /console\.(log|info|warn|error|debug)/, `${file} logging`);
  }
});

// WS4 static safety checks: the safety center lives in the existing served
// shell (no new asset the WS1 allowlist or the service-worker precache would
// miss), renders with textContent only, builds call links only through the
// validated `toTelHref()` helper, keeps the country reference offline-only,
// and adds no storage key or remote URL.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRECACHE_URLS, SW_VERSION } from "../../web/travel/sw.js";
import { COUNTRY_REFERENCE } from "../../web/travel/lib/core.js";
import { STORAGE_KEYS, STORAGE_KEY_ALLOWLIST } from "../../web/travel/lib/store.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_TRAVEL = join(REPO_ROOT, "web/travel");

test("the safety center adds no served asset or precache entry", async () => {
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
  assert.equal(Number(SW_VERSION.split("-").pop()) >= 12, true, "the shell version was bumped");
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

test("app.js imports only the existing served modules and core stays dependency-free", async () => {
  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  const specifiers = [...app.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(specifiers.sort(), ["./lib/core.js", "./lib/store.js", "./lib/sync-client.js"]);

  const core = await readFile(join(WEB_TRAVEL, "lib/core.js"), "utf-8");
  assert.equal([...core.matchAll(/from\s+"([^"]+)"/g)].length, 0, "core stays dependency-free");
  assert.doesNotMatch(core, /https?:\/\//i, "no remote URL in the shared model");
});

test("the country reference is a static offline snapshot, not fetched data", () => {
  const serialized = JSON.stringify(COUNTRY_REFERENCE);
  assert.ok(COUNTRY_REFERENCE.length >= 15);
  assert.doesNotMatch(serialized, /https?:\/\/|javascript:|<script|<img/i, "reference is plain data");
  assert.ok(Object.isFrozen(COUNTRY_REFERENCE));
  for (const entry of COUNTRY_REFERENCE) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.emergency), true);
  }
});

test("call links are built only from the validated helper, never from raw markup", async () => {
  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  assert.doesNotMatch(app, /["'`]tel:/, "app.js never concatenates a raw tel: href");
  assert.match(app, /toTelHref\(/, "the validated helper creates the href");
  assert.equal([...app.matchAll(/setAttribute\("href",/g)].length, 1, "one href writer");
  assert.match(app, /setAttribute\("href", href\)/);
  assert.match(app, /if \(!href\) return null/, "an undialable number yields no link");

  const core = await readFile(join(WEB_TRAVEL, "lib/core.js"), "utf-8");
  assert.match(core, /replace\(\/\[\^0-9\]\/g, ""\)/, "the href is rebuilt from digits");
  assert.match(core, /EMERGENCY_PHONE_RE/);
});

test("the shell stays strict: no inline script/handler, no remote asset, no static tel link", async () => {
  const CINEMA_LINK = '<a class="big b-card b-cinema" href="http://192.168.8.1/cinema/index.html">';
  const raw = await readFile(join(WEB_TRAVEL, "index.html"), "utf-8");
  assert.equal(raw.split(CINEMA_LINK).length, 2, "exactly one Cinema link");
  const html = raw.replace(CINEMA_LINK, "");

  for (const id of [
    "safety-sheet",
    "safety-emergency",
    "safety-contacts",
    "safety-meeting",
    "safety-reference",
    "safety-pick",
    "trip-country",
    "emergency-form",
    "emergency-contacts",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `shell has #${id}`);
  }
  assert.match(html, /Safety &amp; help/);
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

test("the safety center adds no storage key: contacts ride the existing record cache", () => {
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
  assert.deepEqual(STORAGE_KEY_ALLOWLIST.sort(), Object.values(STORAGE_KEYS).sort());
  for (const key of STORAGE_KEY_ALLOWLIST) {
    assert.doesNotMatch(key, /safety|emergency|contact/i, `no safety-specific key: ${key}`);
  }
});

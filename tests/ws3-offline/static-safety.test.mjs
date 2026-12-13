// WS3 static safety: the wallet lives in the existing travel shell (no new
// served asset that the WS1 allowlist/precache would miss), renders with
// textContent only, keeps reveal state out of storage, never stores scannable
// codes, and logs nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRECACHE_URLS, SW_VERSION } from "../../web/travel/sw.js";
import { STORAGE_KEYS, STORAGE_KEY_ALLOWLIST } from "../../web/travel/lib/store.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_TRAVEL = join(REPO_ROOT, "web/travel");

async function sourceFiles() {
  const out = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(mjs|js)$/.test(entry.name)) out.push(path);
    }
  };
  await walk(WEB_TRAVEL);
  return out;
}

test("wallet UI renders with textContent only and never logs or executes code", async () => {
  const files = await sourceFiles();
  assert.ok(files.length >= 5);
  for (const file of files) {
    const source = await readFile(file, "utf-8");
    assert.doesNotMatch(source, /(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\s*[=(]/, `${file} raw HTML`);
    assert.doesNotMatch(source, /[^a-zA-Z]eval\(|new Function|child_process|spawnSync|execSync/, `${file} execution`);
    assert.doesNotMatch(source, /console\.(log|info|warn|error|debug)/, `${file} logging`);
  }
});

test("the wallet is part of the precached shell and adds no served asset", async () => {
  assert.match(SW_VERSION, /^dfh-travel-precache-\d+$/);
  for (const url of ["./", "./index.html", "./app.js", "./styles.css", "./lib/core.js", "./lib/store.js", "./lib/sync-client.js"]) {
    assert.ok(PRECACHE_URLS.includes(url), `wallet shell must be precached: ${url}`);
  }

  const html = await readFile(join(WEB_TRAVEL, "index.html"), "utf-8");
  assert.match(html, /Travel documents/);
  assert.match(html, /id="ticket-form"/);
  assert.match(html, /id="reservation-form"/);
  assert.match(html, /id="document-form"/);

  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  assert.match(app, /travel-document/);
  assert.match(app, /renderWallet/);

  const styles = await readFile(join(WEB_TRAVEL, "styles.css"), "utf-8");
  assert.match(styles, /\.ticket/);
  assert.match(styles, /\.document/);
});

test("the shell has no inline script/handler or remote asset, so the CSP stays strict", async () => {
  // The one allowed absolute URL is a plain navigation link to the router's LAN Cinema page, not a loaded asset.
  const CINEMA_LINK = '<a class="big b-card b-cinema" href="http://192.168.8.1/cinema/index.html">';
  const raw = await readFile(join(WEB_TRAVEL, "index.html"), "utf-8");
  assert.equal(raw.split(CINEMA_LINK).length, 2, "exactly one Cinema link");
  const html = raw.replace(CINEMA_LINK, "");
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

test("reveal state and scannable codes are never added to persistent storage", async () => {
  assert.deepEqual(STORAGE_KEY_ALLOWLIST.sort(), Object.values(STORAGE_KEYS).sort());
  for (const key of STORAGE_KEY_ALLOWLIST) {
    assert.match(key, /^dfh\.travel\./);
    assert.doesNotMatch(key, /passcode|token|session|enroll|secret|credential|reveal/i, `secret-ish key: ${key}`);
  }

  const core = await readFile(join(WEB_TRAVEL, "lib/core.js"), "utf-8");
  assert.equal([...core.matchAll(/from\s+"([^"]+)"/g)].length, 0, "core stays dependency-free");
  // We store readable ticket details, never a scannable boarding barcode/QR.
  assert.doesNotMatch(core, /barcode|qrcode|qr-code|aztec/i, "wallet must not store scannable codes");
});

test("app imports only the existing served shell modules", async () => {
  const app = await readFile(join(WEB_TRAVEL, "app.js"), "utf-8");
  const specifiers = [...app.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(specifiers.sort(), ["./lib/core.js", "./lib/store.js", "./lib/sync-client.js"]);
});

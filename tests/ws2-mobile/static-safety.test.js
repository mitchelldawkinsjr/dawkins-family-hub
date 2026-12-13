import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_DIR = fileURLToPath(new URL("../../web/", import.meta.url));
const APP_FILES = ["app.js", "api.js", "dashboard.js", "wifi-qr.js"];

async function read(name) {
  return readFile(join(WEB_DIR, name), "utf8");
}

test("browser app code has no persistence, logging, or dynamic execution", async () => {
  for (const name of APP_FILES) {
    const source = await read(name);
    const forbidden = [
      ["localStorage", /\blocalStorage\b/],
      ["sessionStorage", /\bsessionStorage\b/],
      ["indexedDB", /\bindexedDB\b/],
      ["document.cookie", /\bdocument\.cookie\b/],
      ["console", /\bconsole\s*\./],
      ["eval", /\beval\s*\(/],
      ["new Function", /\bnew\s+Function\b/],
      ["importScripts", /\bimportScripts\b/],
    ];
    for (const [label, pattern] of forbidden) {
      assert.doesNotMatch(source, pattern, `${name} must not use ${label}`);
    }
  }
});

test("browser app code has no remote origins or non-local imports", async () => {
  for (const name of APP_FILES) {
    const source = await read(name);
    const urls = source.match(/https?:\/\/[^\s"'`)]+/g) ?? [];
    for (const url of urls) {
      assert.equal(url, "http://www.w3.org/2000/svg", `${name}: ${url}`);
    }
    const imports = source.match(/from\s+"([^"]+)"/g) ?? [];
    for (const statement of imports) {
      assert.match(statement, /from\s+"\.\//, `${name}: ${statement}`);
    }
  }
});

test("the only innerHTML assignment renders locally built QR geometry", async () => {
  for (const name of APP_FILES) {
    const source = await read(name);
    const assignments = source.match(/\.innerHTML\s*=\s*[^\n;]+/g) ?? [];
    for (const assignment of assignments) {
      assert.match(assignment, /^\.innerHTML\s*=\s*`?qrToSvg\(/);
    }
  }
});

test("secrets are rendered with textContent, never attributes", async () => {
  const source = await read("app.js");
  assert.match(source, /secretValue\.textContent\s*=\s*credential\.password/);
  assert.match(source, /secretSsid\.textContent\s*=\s*state\.wifi\?\.ssid/);
  assert.doesNotMatch(source, /setAttribute\(\s*["']value["']/);
  assert.doesNotMatch(source, /secretValue\.(innerHTML|outerHTML)/);
});

test("index.html is mobile-first, script-free except the module entry", async () => {
  const html = await read("index.html");
  assert.match(html, /<meta\s+name="viewport"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /<meta name="referrer" content="no-referrer"/);
  assert.match(html, /<link rel="stylesheet" href="\/styles\.css"/);
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);

  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.equal(scripts.length, 1, "expected exactly one script tag");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html.replace('<a class="button" href="http://192.168.8.1/cinema/index.html">', ""), /https?:\/\//i); // allows only the LAN Cinema link
  assert.doesNotMatch(html, /<input\b[^>]*\svalue=/i, "no pre-filled inputs");
});

test("styles are responsive and printable without remote assets", async () => {
  const css = await read("styles.css");
  assert.match(css, /@media \(min-width: 700px\)/);
  assert.match(css, /@media print/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /prefers-color-scheme: dark/);
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /url\(\s*["']?https?:/i);
  assert.doesNotMatch(css, /url\(\s*["']?\/\//);
});

test("served bundle stays lightweight and contains no credentials", async () => {
  const served = [
    "index.html",
    "styles.css",
    "app.js",
    "api.js",
    "dashboard.js",
    "wifi-qr.js",
  ];
  let total = 0;
  for (const name of served) {
    const info = await stat(join(WEB_DIR, name));
    total += info.size;
    const source = await read(name);
    assert.ok(!source.includes("correct-horse-battery"), `${name} leaks test secret`);
    assert.ok(!source.includes("HUB_ADMIN_PASSWORD="), `${name} embeds a credential`);
    assert.ok(!source.includes("PREVIEW_WIFI_PASSWORD="), `${name} embeds a credential`);
  }
  assert.ok(total < 120 * 1024, `bundle is ${total} bytes`);

  const entries = await readdir(WEB_DIR);
  for (const entry of entries) {
    assert.ok(!entry.endsWith(".env"), "no env file in the served directory");
    assert.ok(!entry.endsWith(".json"), "no data files in the served directory");
  }
});

test("the preview server never serves itself or generates a QR", async () => {
  const server = await read("serve.mjs");
  assert.doesNotMatch(server, /["']\/serve\.mjs["']/);
  assert.doesNotMatch(server, /createQrMatrix|qrToSvg/);
  assert.match(server, /loopback only/);
  assert.match(server, /frame-ancestors 'none'/);
  assert.doesNotMatch(server, /console\.(log|error)\([^)]*req/);
});

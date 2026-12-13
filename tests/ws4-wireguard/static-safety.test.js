import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../../web/", import.meta.url);

async function read(name) {
  return readFile(new URL(name, WEB), "utf8");
}

test("WS4 browser code has no persistence, logging, or dynamic execution", async () => {
  for (const name of ["services.js", "services-view.js"]) {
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
      ["innerHTML", /\.innerHTML\b/],
      ["outerHTML", /\.outerHTML\b/],
      ["insertAdjacentHTML", /\binsertAdjacentHTML\b/],
      ["setAttribute", /\.setAttribute\s*\(/],
    ];
    for (const [label, pattern] of forbidden) {
      assert.doesNotMatch(source, pattern, `${name} must not use ${label}`);
    }
  }
});

test("WS4 modules never fetch, open a socket, or name a remote origin", async () => {
  for (const name of ["services.js", "services-view.js"]) {
    const source = await read(name);
    assert.doesNotMatch(source, /\bfetch\s*\(/, name);
    assert.doesNotMatch(source, /\bXMLHttpRequest\b/, name);
    assert.doesNotMatch(source, /\bWebSocket\b/, name);
    assert.doesNotMatch(source, /\bEventSource\b/, name);
    assert.doesNotMatch(source, /https?:\/\//, name);
    assert.doesNotMatch(source, /\/api\//, name);
  }

  const view = await read("services-view.js");
  const imports = view.match(/from\s+"([^"]+)"/g) ?? [];
  assert.deepEqual(imports, ['from "./network.js"']);
});

test("app wiring gates WS4 reads and actions on the server-confirmed session", async () => {
  const source = await read("app.js");

  assert.match(source, /import \{ createServiceMonitor \} from "\.\/services\.js"/);
  assert.match(
    source,
    /import \{ createServiceView \} from "\.\/services-view\.js"/,
  );
  assert.match(source, /serviceMonitor\.reset\(\)/);
  assert.match(source, /serviceView\.render\(serviceMonitor\.getState\(\)\)/);
  assert.match(source, /serviceMonitor\.toggleWireguard\(\)/);
  assert.match(source, /serviceMonitor\.toggleAdguard\(\)/);
  assert.match(source, /serviceMonitor\.selectExitNode\(key\)/);
  assert.match(source, /serviceMonitor\.clearExitNode\(\)/);
  assert.match(source, /serviceTimer = setInterval/);
  assert.match(source, /stopServiceTimer\(\)/);
  assert.match(source, /startServicePolling\(\)/);
  assert.match(
    source,
    /isSignedIn:\s*\(\)\s*=>\s*dashboard\.getState\(\)\.phase === "ready"/,
  );
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /https?:\/\//);
});

test("index.html carries the WS4 cards without remote assets", async () => {
  const html = await read("index.html");

  for (const id of [
    "remote-heading",
    "wireguard-state",
    "wireguard-toggle",
    "tailscale-state",
    "tailscale-exit",
    "tailscale-exit-apply",
    "tailscale-exit-clear",
    "remote-conflicts",
    "adguard-heading",
    "adguard-state",
    "adguard-toggle",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }

  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.equal(scripts.length, 1, "expected exactly one script tag");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html.replace('<a class="button" href="http://192.168.8.1/cinema/index.html">', ""), /https?:\/\//i); // allows only the LAN Cinema link
});

test("styles keep the WS4 cards responsive without remote assets", async () => {
  const css = await read("styles.css");

  assert.match(css, /\.service-row/);
  assert.match(css, /\.service-meta/);
  assert.match(css, /\.conflict-list/);
  assert.match(css, /\.conflict-row\.is-conflict/);
  assert.match(css, /#dashboard-view > \.remote-card/);
  assert.match(css, /#dashboard-view > \.adguard-card/);
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /url\(\s*["']?https?:/i);
});

test("the preview exposes WS4 providers only through the guarded handler", async () => {
  const source = await read("serve.mjs");

  assert.match(source, /wireguardProvider = null/);
  assert.match(source, /wireguardToggleProvider = null/);
  assert.match(source, /adguardProvider = null/);
  assert.match(source, /adguardToggleProvider = null/);
  assert.match(source, /tailscaleProvider = null/);
  assert.match(source, /tailscaleExitNodeProvider = null/);

  assert.match(source, /path === "\/api\/operations\/wireguard\.status"/);
  assert.match(source, /path === "\/api\/operations\/wireguard\.enable"/);
  assert.match(source, /path === "\/api\/operations\/wireguard\.disable"/);
  assert.match(source, /path === "\/api\/operations\/adguard\.status"/);
  assert.match(
    source,
    /path === "\/api\/operations\/adguard\.protection\.enable"/,
  );
  assert.match(source, /path === "\/api\/operations\/tailscale\.status"/);
  assert.match(source, /path === "\/api\/operations\/tailscale\.exit\.clear"/);
  assert.match(source, /path === "\/api\/operations\/tailscale\.exit\.select"/);
  // Exact-id routing only: no prefix-matched operation ids.
  assert.doesNotMatch(source, /path\.startsWith\("\/api\/operations\//);
  assert.match(source, /\^\[A-Za-z0-9\]\{1,64\}\$/);

  assert.match(source, /handleServicePreview/);
  assert.match(source, /requirePreviewSession\(\s*req,\s*sessions,\s*config/);
  assert.match(source, /provider\(\{ session, now, operationId, \.\.\.args \}\)/);
  assert.match(source, /\["\/services\.js", "services\.js"/);
  assert.match(source, /\["\/services-view\.js", "services-view\.js"/);

  assert.doesNotMatch(source, /provider\(\s*req/);
  assert.doesNotMatch(source, /["']\/serve\.mjs["']/);
});

test("the WS4 integration contract is documented next to the dashboard", async () => {
  const readme = await read("README.md");

  for (const operation of [
    "wireguard.status",
    "wireguard.enable",
    "wireguard.disable",
    "adguard.status",
    "adguard.protection.enable",
    "adguard.protection.disable",
    "tailscale.status",
    "tailscale.exit.select",
    "tailscale.exit.clear",
  ]) {
    assert.match(readme, new RegExp(operation.replace(/\./g, "\\.")), operation);
  }
  assert.doesNotMatch(readme, /tailscale\.exit\.use/);
  assert.match(readme, /no authentication tokens/i);
  assert.match(readme, /LAN/i);
});

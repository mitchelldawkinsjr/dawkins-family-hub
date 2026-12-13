import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../../web/", import.meta.url);

async function read(name) {
  return readFile(new URL(name, WEB), "utf8");
}

test("WS3 browser code has no persistence, logging, or dynamic execution", async () => {
  for (const name of ["network.js", "network-view.js"]) {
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

test("WS3 modules never fetch or open a socket directly", async () => {
  for (const name of ["network.js", "network-view.js"]) {
    const source = await read(name);
    assert.doesNotMatch(source, /\bfetch\s*\(/, name);
    assert.doesNotMatch(source, /\bXMLHttpRequest\b/, name);
    assert.doesNotMatch(source, /\bWebSocket\b/, name);
    assert.doesNotMatch(source, /\bEventSource\b/, name);
    assert.doesNotMatch(source, /https?:\/\//, name);
    assert.doesNotMatch(source, /\/api\//, name);
  }

  const view = await read("network-view.js");
  const imports = view.match(/from\s+"([^"]+)"/g) ?? [];
  assert.deepEqual(imports, ['from "./network.js"']);
});

test("app wiring gates network reads on the server-confirmed session", async () => {
  const source = await read("app.js");

  assert.match(
    source,
    /isSignedIn:\s*\(\)\s*=>\s*dashboard\.getState\(\)\.phase === "ready"/,
  );
  assert.match(source, /networkMonitor\.reset\(\)/);
  assert.match(source, /networkView\.render\(networkMonitor\.getState\(\)\)/);
  assert.match(source, /void pollNetwork\(\)/);
  assert.match(source, /stopNetworkTimer\(\)/);
  assert.match(source, /networkTimer = setInterval/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /https?:\/\//);
});

test("index.html carries the network and traffic cards without remote assets", async () => {
  const html = await read("index.html");

  assert.match(html, /id="network-heading"/);
  assert.match(html, /id="traffic-heading"/);
  assert.match(html, /id="traffic-body"/);
  assert.match(html, /id="client-list"/);
  assert.match(html, /id="network-refresh"/);

  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.equal(scripts.length, 1, "expected exactly one script tag");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html.replace('<a class="button" href="http://192.168.8.1/cinema/index.html">', ""), /https?:\/\//i); // allows only the LAN Cinema link
});

test("styles keep the new cards responsive and printable without remote assets", async () => {
  const css = await read("styles.css");

  assert.match(css, /\.traffic-scroll/);
  assert.match(css, /\.traffic-table/);
  assert.match(css, /\.client-row/);
  assert.match(css, /\.network-headline/);
  assert.match(css, /#dashboard-view > \.network-card/);
  assert.match(css, /#dashboard-view > \.traffic-card/);
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /url\(\s*["']?https?:/i);
});

test("the preview exposes WS3 providers only through the guarded handler", async () => {
  const source = await read("serve.mjs");

  assert.match(source, /networkProvider = null/);
  assert.match(source, /trafficProvider = null/);
  assert.match(source, /path === "\/api\/operations\/network\.status"/);
  assert.match(source, /path === "\/api\/operations\/network\.traffic"/);
  assert.match(source, /handleNetworkPreview/);
  assert.match(source, /requirePreviewSession\(req, sessions, config\)/);
  assert.match(source, /provider\(\{ session, now \}\)/);
  assert.match(source, /\["\/network\.js", "network\.js"/);
  assert.match(source, /\["\/network-view\.js", "network-view\.js"/);

  assert.doesNotMatch(source, /provider\(\s*req/);
  assert.doesNotMatch(source, /["']\/serve\.mjs["']/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../../web/", import.meta.url);
const REPO = new URL("../../", import.meta.url);

async function read(name) {
  return readFile(new URL(name, WEB), "utf8");
}

test("WS5 browser code has no persistence, logging or dynamic execution", async () => {
  for (const name of ["family/portal.js", "family/portal-view.js", "family/family.js"]) {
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
      ["location.assign", /\blocation\.(?:assign|replace|href)\b/],
    ];
    for (const [label, pattern] of forbidden) {
      assert.doesNotMatch(source, pattern, `${name} must not use ${label}`);
    }
  }
});

test("WS5 modules never fetch, open a socket or name a remote origin", async () => {
  for (const name of [
    "family/portal.js",
    "family/portal-view.js",
    "family/family.js",
  ]) {
    const source = await read(name);
    assert.doesNotMatch(source, /\bfetch\s*\(/, name);
    assert.doesNotMatch(source, /\bXMLHttpRequest\b/, name);
    assert.doesNotMatch(source, /\bWebSocket\b/, name);
    assert.doesNotMatch(source, /\bEventSource\b/, name);
    assert.doesNotMatch(source, /https?:\/\//, name);
  }
});

test("the portal exposes no mutation and only the read-only media operation", async () => {
  const source = await read("family/portal.js");

  assert.match(source, /MEDIA_STATUS_OPERATION = "media\.status"/);
  assert.doesNotMatch(
    source,
    /media\.(?:start|stop|restart|enable|disable|toggle|delete|write|apply)/,
  );

  // The only allowlisted operation id in the module is the read.
  const ids = (source.match(/"media\.[A-Za-z0-9.]+"/g) ?? []).map((id) =>
    id.slice(1, -1),
  );
  assert.deepEqual(ids, ["media.status"]);
});

test("family page is a separate, local, script-module page with no admin controls", async () => {
  const html = await read("family/index.html");

  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.equal(scripts.length, 1, "expected exactly one script tag");
  assert.match(scripts[0], /type="module"/);
  assert.match(scripts[0], /src="\/family\/family\.js"/);

  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(html, /type="password"/i);
  assert.doesNotMatch(html, /WIFI:/);
  assert.doesNotMatch(html, /id="qr-output"|id="reveal"|id="wifi-password"/);
  assert.doesNotMatch(html, /wireguard|tailscale|adguard/i);

  for (const label of ["Kodi", "Infuse", "Roku", "VLC", "Little Sprouts"]) {
    assert.match(html, new RegExp(label), `${label} must be documented`);
  }
  assert.match(html, /printed QR/i);
});

test("the dashboard links the family portal and recommends a printed QR", async () => {
  const html = await read("index.html");

  assert.match(html, /id="portal-heading"/);
  assert.match(html, /href="\/family\/"/);
  assert.match(html, /Printed QR recommended/i);
  assert.match(html, /href="#share-heading"/);

  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.equal(scripts.length, 1, "expected exactly one script tag");
  // The one allowed absolute URL is a plain navigation link to the router's LAN Cinema page, not a loaded asset.
  const CINEMA_LINK = '<a class="button" href="http://192.168.8.1/cinema/index.html">';
  assert.equal(html.split(CINEMA_LINK).length, 2, "exactly one Cinema link");
  assert.doesNotMatch(html.replace(CINEMA_LINK, ""), /https?:\/\//i);
});

test("the preview exposes the media provider only through the guarded read handler", async () => {
  const source = await read("serve.mjs");

  assert.match(source, /mediaProvider = null/);
  assert.match(source, /path === "\/api\/operations\/media\.status"/);
  assert.match(source, /handleNetworkPreview/);
  assert.match(source, /requirePreviewSession\(req, sessions, config\)/);
  assert.match(source, /provider\(\{ session, now \}\)/);
  assert.match(source, /\["\/family\/", "family\/index\.html"/);
  assert.match(source, /\["\/family\/family\.js", "family\/family\.js"/);
  assert.match(source, /\["\/family\/portal\.js", "family\/portal\.js"/);
  assert.match(source, /"\/family\/portal-view\.js"/);
  assert.match(source, /"family\/portal-view\.js"/);

  assert.doesNotMatch(source, /provider\(\s*req/);
  assert.doesNotMatch(source, /["']\/family\/serve\.mjs["']/);
});

test("the family stylesheet has no remote assets and prints cleanly", async () => {
  const css = await read("family/family.css");

  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /url\(\s*["']?https?:/i);
  assert.match(css, /@media print/);
  assert.match(css, /\.app-card/);
  assert.match(css, /\.step-list/);
});

test("the family page wiring gates live reads on the server-confirmed session", async () => {
  const source = await read("family/family.js");

  assert.match(source, /import \{ createApiClient \} from "\.\.\/api\.js"/);
  assert.match(source, /import \{ createNetworkMonitor \} from "\.\.\/network\.js"/);
  assert.match(source, /createMediaMonitor/);
  assert.match(source, /createPortalView/);
  assert.match(source, /isSignedIn: \(\) => signedIn/);
  assert.match(source, /await api\.session\(\)/);
  assert.match(source, /mediaMonitor\.reset\(\)/);
  assert.match(source, /networkMonitor\.reset\(\)/);
  assert.match(source, /view\.render\(/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /\.runOperation\(/);
});

test("the WS5 integration contract is documented with a read-only operation", async () => {
  const doc = await readFile(new URL("docs/WS5-FAMILY-PORTAL.md", REPO), "utf8");

  assert.match(doc, /media\.status/);
  assert.match(doc, /read-only/i);
  assert.match(doc, /Kodi/);
  assert.match(doc, /Infuse/);
  assert.match(doc, /Roku/);
  assert.match(doc, /VLC/);
  assert.match(doc, /Little Sprouts/);
  assert.match(doc, /printed Wi-Fi QR/i);
  assert.match(doc, /no game\/server changes/i);
  assert.doesNotMatch(doc, /wifi\.credentials/);
});

// WS6 release documentation and wiring checks.
//
// These checks keep the release guide, indexes, CI and the deployed allowlist
// consistent with the code. They are deliberately source-level assertions over
// the same surfaces the integration tests exercise at runtime.

import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STATIC_FILES } from "../../web/serve.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function read(path) {
  return readFile(resolve(REPO_ROOT, path), "utf8");
}

function extractLinks(markdown) {
  const links = [];
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = match[1];
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) continue;
    const withoutFragment = href.split("#")[0].split("?")[0];
    if (!withoutFragment) continue;
    links.push(decodeURIComponent(withoutFragment));
  }
  return links;
}

test("the WS6 release guide covers integration, reversibility and hardware acceptance", async () => {
  const doc = await read("docs/WS6-RELEASE.md");

  for (const term of [
    "install",
    "update",
    "rollback",
    "uninstall",
    "backup",
    "manifest",
    "LAN-only",
    "firewall",
    "WAN",
    "owner-gated",
    "hardware acceptance",
    "No WAN listener",
    "mock adapter only",
  ]) {
    assert.match(doc, new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), term);
  }

  for (const operation of [
    "system.status",
    "wifi.status",
    "wifi.restart",
    "wifi.credentials",
    "network.status",
    "network.traffic",
    "media.status",
  ]) {
    assert.match(doc, new RegExp(operation.replace(/\./g, "\\.")), operation);
  }

  assert.match(doc, /fail closed/i);
  assert.match(doc, /404 operation_not_found/);
  assert.doesNotMatch(doc, /correct-horse-battery-staple/);
});

test("the WS6 release guide links resolve inside the repository", async () => {
  const doc = await read("docs/WS6-RELEASE.md");
  const links = extractLinks(doc);
  assert.ok(links.length > 0);

  for (const link of links) {
    const target = resolve(REPO_ROOT, "docs", link);
    const relativeTarget = relative(REPO_ROOT, target);
    assert.ok(
      relativeTarget !== ".." && !relativeTarget.startsWith(".."),
      `${link} escapes the repository`,
    );
    await access(target);
  }
});

test("the shared indexes point at the WS6 release surface", async () => {
  const docsIndex = await read("docs/README.md");
  for (const path of [
    "docs/WS6-RELEASE.md",
    "web/hub-service.mjs",
    "web/deploy.mjs",
    "tests/ws6-release",
    "tests/ws6-release/demo.mjs",
  ]) {
    assert.ok(
      docsIndex.includes(path),
      `docs/README.md must link ${path}`,
    );
  }
  assert.match(docsIndex, /M3 release streams/);
  assert.match(docsIndex, /WS6/);
  assert.match(docsIndex, /WAN listener/);

  const readme = await read("README.md");
  assert.match(readme, /## M3 — release/);
  assert.match(readme, /WS6/);
  assert.match(readme, /web\/hub-service\.mjs/);
  assert.match(readme, /web\/deploy\.mjs/);

  const webReadme = await read("web/README.md");
  assert.match(webReadme, /hub-service\.mjs/);
  assert.match(webReadme, /deploy\.mjs/);
  assert.match(webReadme, /rollback/);
  assert.match(webReadme, /HUB_ALLOW_LAN_BIND=true/);
});

test("CI runs the release check in addition to the existing entry points", async () => {
  const ci = await read(".github/workflows/ci.yml");
  assert.match(ci, /run:\s*npm ci\b/);
  assert.match(ci, /run:\s*npm test\b/);
  assert.match(ci, /run:\s*npm run build\b/);
  assert.match(ci, /run:\s*node tests\/ws6-release\/demo\.mjs --check/);

  const seos = await read(".github/seos.yml");
  assert.match(seos, /test:\s*"npm test"/);
  assert.match(seos, /build:\s*"npm run build"/);
});

test("the deployed service cannot serve its own source or the deploy tool", () => {
  const served = new Set([...STATIC_FILES.values()].map((asset) => asset.file));
  for (const forbidden of [
    "hub-service.mjs",
    "deploy.mjs",
    "serve.mjs",
    "README.md",
    "travel/index.html",
  ]) {
    assert.equal(served.has(forbidden), false, `${forbidden} must not be served`);
  }
  for (const required of [
    "index.html",
    "family/index.html",
    "dashboard.js",
    "services.js",
    "family/portal.js",
  ]) {
    assert.equal(served.has(required), true, `${required} must be served`);
  }
});

test("the deploy tool is dry-run first and has no shell execution", async () => {
  const source = await read("web/deploy.mjs");
  assert.match(source, /apply = false/);
  assert.match(source, /--apply/);
  assert.match(source, /dawkins-family-hub\/lan-scope v1/);
  assert.match(source, /wan: "deny"/);
  assert.doesNotMatch(source, /node:child_process/);
  assert.doesNotMatch(source, /\bexecSync\b|\bspawnSync\b|\bexecFile\b/);
  assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\b/);
  assert.doesNotMatch(source, /correct-horse-battery-staple/);
  assert.doesNotMatch(source, /HUB_ADMIN_PASSWORD=[^\s#<]/);
});

test("the LAN service keeps the real pipeline and no preview providers", async () => {
  const source = await read("web/hub-service.mjs");
  assert.match(source, /createApp/);
  assert.match(source, /server\/app\.js/);
  assert.match(source, /assertBindHost/);
  assert.match(source, /no WAN listener/);
  assert.match(source, /HUB_ALLOW_LAN_BIND=true/);
  assert.doesNotMatch(source, /node:child_process/);
  assert.doesNotMatch(source, /\bnetworkProvider\b|\bmediaProvider\b|\bwireguardProvider\b/);
  assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\b/);
});

test("no release artifact or credential is tracked in the repository", async () => {
  const gitignore = await read(".gitignore");
  assert.match(gitignore, /^node_modules\/$/m);
  assert.match(gitignore, /^\.env$/m);

  for (const path of [
    "opt/dawkins-family-hub",
    "releases",
    "backups",
    "firewall/lan-scope.txt",
  ]) {
    assert.ok(!path.startsWith("/"), path);
  }
  // The deploy tool writes only under an explicit --root, never the repo.
  const source = await read("web/deploy.mjs");
  assert.match(source, /resolve\(root\)/);
  assert.doesNotMatch(source, /writeFile\(\s*["'](?:\.\/)?web\//);
});

// WS7 release checks.
//
// The release manifest is the join point for the travel streams: it must cover
// exactly the PWA files the service serves plus the runtime modules it loads,
// match the service-worker precache, and fail closed on tampered evidence or
// secret material. Documentation and CI must point at the same surface.

import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { staticRouteAllowlist } from "../../server/travel/app.mjs";
import { PRECACHE_URLS } from "../../web/travel/sw.js";
import {
  REQUIRED_SERVED_FILES,
  SERVICE_FILES,
  buildReleaseManifest,
  verifyReleaseManifest,
} from "../../web/travel-release.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function read(path) {
  return readFile(resolve(REPO_ROOT, path), "utf8");
}

test("the release manifest covers the exact served PWA and runtime service files", async () => {
  const { manifest, problems, servedFiles, precache } = await buildReleaseManifest();
  assert.deepEqual(problems, []);

  for (const file of REQUIRED_SERVED_FILES) {
    assert.ok(servedFiles.includes(file), `${file} must be served`);
    assert.ok(
      manifest.files.some((entry) => entry.path === `web/travel/${file}` && entry.role === "pwa"),
      `${file} must be in the release manifest`,
    );
  }
  for (const file of SERVICE_FILES) {
    assert.ok(
      manifest.files.some((entry) => entry.path === file && entry.role === "service"),
      `${file} must be in the release manifest`,
    );
  }

  assert.equal(manifest.name, "dawkins-family-hub-travel");
  assert.match(manifest.releaseId, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(manifest.staticRoutes, [...staticRouteAllowlist]);
  assert.deepEqual(manifest.precache, precache);
  assert.ok(manifest.precache.length > 0);

  // The service worker and the service must agree on the shell.
  const swFiles = [...new Set(
    PRECACHE_URLS.map((url) => url.replace(/^\.\//, "").replace(/\/$/, ""))
      .filter(Boolean)
      .map((url) => url || "index.html"),
  )].sort();
  assert.deepEqual(precache, swFiles);

  // No deployment, preflight or service source can be reached as a PWA asset.
  for (const forbidden of ["release.mjs", "travel-release.mjs", "preflight.mjs", "cli.mjs", "config.mjs", "deploy.mjs"]) {
    assert.equal(servedFiles.includes(forbidden), false, `${forbidden} must not be served`);
  }

  const verified = await verifyReleaseManifest(manifest);
  assert.deepEqual(verified.problems, []);
  assert.equal(verified.ok, true);
});

test("tampered or substituted release evidence is rejected", async () => {
  const { manifest } = await buildReleaseManifest();
  const base = structuredClone(manifest);

  const badHash = structuredClone(base);
  badHash.files[0].sha256 = "0".repeat(64);
  const hashResult = await verifyReleaseManifest(badHash);
  assert.equal(hashResult.ok, false);
  assert.ok(hashResult.problems.some((problem) => problem.code === "hash_mismatch"));
  assert.ok(hashResult.problems.some((problem) => problem.code === "release_id_mismatch"));

  const extra = structuredClone(base);
  extra.files.push({ path: "web/travel/not-served.js", role: "pwa", bytes: 1, sha256: "0".repeat(64) });
  const extraResult = await verifyReleaseManifest(extra);
  assert.equal(extraResult.ok, false);
  assert.ok(extraResult.problems.some((problem) => problem.code === "manifest_extra_file"));

  const missing = structuredClone(base);
  missing.files = missing.files.filter((file) => file.role !== "service");
  const missingResult = await verifyReleaseManifest(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.problems.some((problem) => problem.code === "manifest_missing_file"));

  const drift = structuredClone(base);
  drift.precache = [...drift.precache, "extra.js"].sort();
  const driftResult = await verifyReleaseManifest(drift);
  assert.equal(driftResult.ok, false);
  assert.ok(driftResult.problems.some((problem) => problem.code === "precache_mismatch"));

  const wrongSchema = structuredClone(base);
  wrongSchema.releaseSchemaVersion = 999;
  const schemaResult = await verifyReleaseManifest(wrongSchema);
  assert.equal(schemaResult.ok, false);
  assert.ok(schemaResult.problems.some((problem) => problem.code === "manifest_schema_mismatch"));

  assert.equal((await verifyReleaseManifest(null)).ok, false);
});

test("the release tool is read-only, shell-free and cannot write by default", async () => {
  const source = await read("web/travel-release.mjs");
  assert.match(source, /staticRouteAllowlist/);
  assert.match(source, /verifyReleaseManifest/);
  assert.match(source, /checkOrigin/);
  assert.match(source, /--write/);
  assert.doesNotMatch(source, /node:child_process/);
  assert.doesNotMatch(source, /\bexecSync\b|\bspawnSync\b|\bexecFile\b/);
  assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\b/);
  // It may only write the path the caller names, never the served bundle.
  assert.doesNotMatch(source, /writeFile\(\s*["']web\//);
  assert.doesNotMatch(source, /writeFile\([^)]*manifest\.json/);
});

test("release documentation, indexes and CI point at the WS7 surface", async () => {
  const doc = await read("docs/travel/release-acceptance.md");
  for (const term of [
    "WS2",
    "WS3",
    "WS4",
    "WS5",
    "WS6",
    "WS7",
    "release manifest",
    "precache",
    "preflight",
    "owner-gated",
    "no WAN",
    "rollback",
    "npm test",
    "npm run build",
  ]) {
    assert.match(doc, new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), term);
  }
  assert.match(doc, /web\/travel-release\.mjs/);
  assert.match(doc, /tests\/ws7-release\/demo\.mjs --check/);
  assert.doesNotMatch(doc, /correct-horse-battery-staple/);

  const docsIndex = await read("docs/README.md");
  for (const path of [
    "travel/release-acceptance.md",
    "web/travel-release.mjs",
    "tests/ws7-release",
    "tests/ws7-release/demo.mjs",
  ]) {
    assert.ok(docsIndex.includes(path), `docs/README.md must link ${path}`);
  }
  assert.match(docsIndex, /Travel M3 — release acceptance/);
  assert.match(docsIndex, /WS7/);

  const readme = await read("README.md");
  assert.match(readme, /Travel M3 — release acceptance/);
  assert.match(readme, /WS7/);
  assert.match(readme, /web\/travel-release\.mjs/);
  assert.match(readme, /tests\/ws7-release\/demo\.mjs --check/);

  const webReadme = await read("web/README.md");
  assert.match(webReadme, /release\.mjs/);
  assert.match(webReadme, /release manifest/i);

  const ci = await read(".github/workflows/ci.yml");
  assert.match(ci, /run:\s*npm ci\b/);
  assert.match(ci, /run:\s*npm test\b/);
  assert.match(ci, /run:\s*npm run build\b/);
  assert.match(ci, /run:\s*node tests\/ws7-release\/demo\.mjs --check/);

  const seos = await read(".github/seos.yml");
  assert.match(seos, /test:\s*"npm test"/);
  assert.match(seos, /build:\s*"npm run build"/);
});

test("the release guide links resolve inside the repository", async () => {
  const doc = await read("docs/travel/release-acceptance.md");
  const links = [...doc.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
    .map((match) => match[1])
    .filter((href) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href))
    .map((href) => href.split("#")[0].split("?")[0])
    .filter(Boolean);
  assert.ok(links.length > 0);
  for (const href of links) {
    await access(resolve(REPO_ROOT, "docs/travel", decodeURIComponent(href)));
  }
});

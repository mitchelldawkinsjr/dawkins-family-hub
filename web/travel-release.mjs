#!/usr/bin/env node
// Dawkins Family Hub — travel companion release acceptance and manifest.
//
// WS7 joins the travel M1/M2 work (itinerary, wallet, safety, connectivity,
// packing/notices) into one release surface. This module is read-only over the
// repository: it hashes the exact PWA static allowlist plus the runtime service
// modules, proves the service worker precache matches what the service serves,
// scans the shipped text for secret material, and can run the read-only
// preflight against a candidate origin.
//
//   node web/travel-release.mjs                       # print the manifest
//   node web/travel-release.mjs --check               # verify only
//   node web/travel-release.mjs --json                # machine output
//   node web/travel-release.mjs --write /tmp/travel.json
//   node web/travel-release.mjs --check --url https://travel.dawkins.lan:8443
//
// It never deploys, never starts a service, never applies firewall rules and
// never writes inside the repository unless `--write` names a path.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { staticRouteAllowlist } from "../server/travel/app.mjs";
import { checkOrigin } from "../server/travel/preflight.mjs";
import { PRECACHE_URLS } from "./travel/sw.js";

export const RELEASE_SCHEMA_VERSION = 1;
export const RELEASE_NAME = "dawkins-family-hub-travel";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(HERE, "..");

// Runtime modules the reference service loads. `cli.mjs` and `preflight.mjs`
// are development/owner tools, not part of the shipped service.
export const SERVICE_FILES = Object.freeze([
  "server/travel/app.mjs",
  "server/travel/auth.mjs",
  "server/travel/config.mjs",
  "server/travel/store.mjs",
  "server/rate-limit.js",
]);

// Files every travel release must serve. A newer stream may add more; the
// manifest then includes them, and the precache must include them too.
export const REQUIRED_SERVED_FILES = Object.freeze([
  "index.html",
  "app.js",
  "sw.js",
  "styles.css",
  "manifest.webmanifest",
  "icon.svg",
  "lib/core.js",
  "lib/store.js",
  "lib/sync-client.js",
]);

// Text-only secret material that must never ship. Placeholder copy such as
// "TRV-XXXX-XXXX" is deliberately not matched: only real high-entropy values
// (private keys, 64-hex session/OAuth material) and literal credential
// assignments are refused.
const SECRET_PATTERNS = Object.freeze([
  { name: "private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: "hex_session_token", re: /\b[0-9a-f]{64}\b/ },
  { name: "credential_assignment", re: /\b(?:passcode|password|token)\s*[:=]\s*["'][^"'\s]{8,}["']/i },
  { name: "bearer_token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/ },
]);

function servedFilesFromAllowlist() {
  // The service maps "/" to index.html and every other route to the file with
  // the same relative path. Deriving the list from the exported allowlist keeps
  // the release from drifting from the code that actually serves it.
  const files = staticRouteAllowlist.map((route) => {
    if (route === "/") return "index.html";
    if (!route.startsWith("/")) throw new Error(`unexpected static route ${route}`);
    return route.slice(1);
  });
  return [...new Set(files)].sort();
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function digestEntries(files) {
  const lines = [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => `${file.role}\0${file.path}\0${file.sha256}`)
    .join("\n");
  return `sha256:${sha256(Buffer.from(lines, "utf8"))}`;
}

function precacheFiles() {
  return [
    ...new Set(
      PRECACHE_URLS.map((url) => {
        const relative = url.replace(/^\.\//, "").replace(/\/$/, "");
        return relative === "" ? "index.html" : relative;
      }),
    ),
  ].sort();
}

async function readReleaseFile(repoRoot, relativePath, role, problems) {
  try {
    const content = await readFile(join(repoRoot, relativePath));
    return {
      path: relativePath,
      role,
      bytes: content.length,
      sha256: sha256(content),
      text: content.toString("utf8"),
    };
  } catch {
    problems.push({ code: "missing_file", path: relativePath, role });
    return null;
  }
}

export async function buildReleaseManifest({ repoRoot = DEFAULT_REPO_ROOT, now = () => new Date().toISOString() } = {}) {
  const problems = [];
  const servedFiles = servedFilesFromAllowlist();
  const precache = precacheFiles();

  for (const required of REQUIRED_SERVED_FILES) {
    if (!servedFiles.includes(required)) {
      problems.push({ code: "required_asset_not_served", path: required });
    }
  }
  for (const file of servedFiles) {
    // Served paths are relative to web/travel and may never escape it.
    if (file.startsWith("/") || file.split("/").includes("..") || file.startsWith("server/")) {
      problems.push({ code: "served_path_invalid", path: file });
    }
  }

  const servedSet = new Set(servedFiles);
  const precacheSet = new Set(precache);
  for (const file of servedFiles) {
    if (!precacheSet.has(file)) problems.push({ code: "precache_missing", path: file });
  }
  for (const file of precache) {
    if (!servedSet.has(file)) problems.push({ code: "precache_not_served", path: file });
  }

  const sources = [
    ...servedFiles.map((file) => ({ path: `web/travel/${file}`, role: "pwa" })),
    ...SERVICE_FILES.map((file) => ({ path: file, role: "service" })),
  ];
  const loaded = [];
  const seen = new Set();
  for (const source of sources) {
    if (seen.has(source.path)) {
      problems.push({ code: "duplicate_file", path: source.path });
      continue;
    }
    seen.add(source.path);
    const file = await readReleaseFile(repoRoot, source.path, source.role, problems);
    if (file) loaded.push(file);
  }

  for (const file of loaded) {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.re.test(file.text)) {
        problems.push({ code: `secret_in_bundle:${pattern.name}`, path: file.path });
      }
    }
  }

  const files = loaded.map(({ text, ...file }) => file);
  const manifest = {
    name: RELEASE_NAME,
    releaseSchemaVersion: RELEASE_SCHEMA_VERSION,
    generatedAt: now(),
    releaseId: digestEntries(files),
    staticRoutes: [...staticRouteAllowlist],
    precache,
    files,
  };
  return { manifest, problems, precache, servedFiles };
}

async function fileHashes(repoRoot, paths) {
  const out = new Map();
  for (const path of paths) {
    try {
      out.set(path, sha256(await readFile(join(repoRoot, path))));
    } catch {
      out.set(path, null);
    }
  }
  return out;
}

export async function verifyReleaseManifest(manifest, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const problems = [];
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, problems: [{ code: "manifest_invalid" }] };
  }
  if (manifest.name !== RELEASE_NAME) problems.push({ code: "manifest_name_mismatch" });
  if (manifest.releaseSchemaVersion !== RELEASE_SCHEMA_VERSION) {
    problems.push({ code: "manifest_schema_mismatch" });
  }

  const expected = [
    ...servedFilesFromAllowlist().map((file) => ({ path: `web/travel/${file}`, role: "pwa" })),
    ...SERVICE_FILES.map((file) => ({ path: file, role: "service" })),
  ];
  const expectedByPath = new Map(expected.map((entry) => [entry.path, entry]));
  const declared = Array.isArray(manifest.files) ? manifest.files : [];
  const declaredByPath = new Map();
  for (const file of declared) {
    if (!file || typeof file.path !== "string") {
      problems.push({ code: "manifest_file_invalid" });
      continue;
    }
    if (declaredByPath.has(file.path)) problems.push({ code: "manifest_duplicate_file", path: file.path });
    declaredByPath.set(file.path, file);
    if (!expectedByPath.has(file.path)) problems.push({ code: "manifest_extra_file", path: file.path });
  }
  for (const entry of expected) {
    if (!declaredByPath.has(entry.path)) problems.push({ code: "manifest_missing_file", path: entry.path });
  }

  const actual = await fileHashes(repoRoot, [...expectedByPath.keys()]);
  for (const [path, entry] of expectedByPath) {
    const file = declaredByPath.get(path);
    if (!file) continue;
    if (file.role !== entry.role) problems.push({ code: "manifest_role_mismatch", path });
    if (actual.get(path) === null) {
      problems.push({ code: "missing_file", path });
      continue;
    }
    if (file.sha256 !== actual.get(path)) problems.push({ code: "hash_mismatch", path });
    if (!Number.isInteger(file.bytes) || file.bytes < 0) problems.push({ code: "size_invalid", path });
  }

  const recomputed = digestEntries(
    [...declaredByPath.entries()].map(([path, file]) => ({
      path,
      role: file.role,
      sha256: String(file.sha256 ?? ""),
    })),
  );
  if (manifest.releaseId !== recomputed) problems.push({ code: "release_id_mismatch" });

  const precache = precacheFiles();
  if (JSON.stringify(manifest.precache) !== JSON.stringify(precache)) {
    problems.push({ code: "precache_mismatch" });
  }
  if (JSON.stringify(manifest.staticRoutes) !== JSON.stringify([...staticRouteAllowlist])) {
    problems.push({ code: "static_routes_mismatch" });
  }

  // Re-scan bytes from disk so a hand-edited manifest cannot hide a secret.
  for (const path of expectedByPath.keys()) {
    try {
      const text = (await readFile(join(repoRoot, path))).toString("utf8");
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.re.test(text)) problems.push({ code: `secret_in_bundle:${pattern.name}`, path });
      }
    } catch {
      /* reported above as missing_file */
    }
  }

  return { ok: problems.length === 0, problems };
}

function summarize(manifest, problems) {
  return {
    ok: problems.length === 0,
    releaseId: manifest.releaseId,
    files: manifest.files.length,
    pwaFiles: manifest.files.filter((file) => file.role === "pwa").length,
    serviceFiles: manifest.files.filter((file) => file.role === "service").length,
    precache: manifest.precache.length,
    problems,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      write: { type: "string" },
      url: { type: "string" },
      root: { type: "string" },
    },
  });

  const repoRoot = values.root ? resolve(values.root) : DEFAULT_REPO_ROOT;
  const { manifest, problems } = await buildReleaseManifest({ repoRoot });
  const verified = await verifyReleaseManifest(manifest, { repoRoot });
  const allProblems = [...problems, ...verified.problems];
  const summary = summarize(manifest, allProblems);

  let preflight = null;
  if (values.url) {
    preflight = await checkOrigin(values.url);
    if (!preflight.ok) summary.ok = false;
  }

  if (values.write) {
    if (!summary.ok) {
      console.error("Refusing to write a manifest that failed verification.");
      process.exitCode = 1;
      return;
    }
    await writeFile(values.write, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  if (values.json) {
    console.log(JSON.stringify({ ...summary, preflight }, null, 2));
  } else {
    console.log(`Travel release — ${manifest.name}`);
    console.log(`  release id: ${manifest.releaseId}`);
    console.log(`  files:      ${summary.files} (${summary.pwaFiles} PWA, ${summary.serviceFiles} service)`);
    console.log(`  precache:   ${summary.precache} shell assets`);
    for (const problem of allProblems) {
      console.log(`  FAIL  ${problem.code}${problem.path ? `  (${problem.path})` : ""}`);
    }
    if (preflight) {
      console.log(`  preflight:  ${preflight.ok ? "PASS" : "FAIL"} ${preflight.origin ?? values.url}`);
      for (const check of preflight.checks ?? []) {
        console.log(`    ${check.ok ? "PASS" : "FAIL"}  ${check.name}${check.detail ? `  (${check.detail})` : ""}`);
      }
    }
    console.log(summary.ok ? "  result:     PASS" : "  result:     FAIL");
  }

  if (values.check && !summary.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

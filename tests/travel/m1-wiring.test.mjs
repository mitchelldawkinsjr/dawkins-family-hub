// Index wiring checks for the travel M1 milestone (V2).
//
// docs/README.md is the shared map of travel M1 browser modules, service files,
// configuration and test suites. These checks keep that map honest: every
// relative link must resolve, every added or reused surface must be linked,
// each M1 suite must be discoverable by the existing `node --test` entry point,
// CI must keep running the same test and build commands, and the bind/config
// values must not drift.

import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateConfig } from "../../server/travel/config.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const INDEX_DOCS = [
  "README.md",
  "docs/README.md",
  "docs/travel/architecture.md",
  "web/README.md",
];

const TRAVEL_M1_SUITES = [
  { stream: "WS2", dir: "tests/ws2-shared" },
  { stream: "WS3", dir: "tests/ws3-offline" },
  { stream: "WS4", dir: "tests/ws4-safety" },
  { stream: "WS6", dir: "tests/ws6-starlink" },
];

// Added and reused surfaces the shared index must point at. Reused files are
// listed too: "reused without edits" is still part of the wiring.
const REQUIRED_INDEX_PATHS = [
  "README.md",
  "docs/README.md",
  "web/README.md",
  "docs/travel/architecture.md",
  "docs/travel/threat-model.md",
  "docs/travel/pwa-offline-deployment.md",
  "web/travel/index.html",
  "web/travel/app.js",
  "web/travel/styles.css",
  "web/travel/sw.js",
  "web/travel/manifest.webmanifest",
  "web/travel/icon.svg",
  "web/travel/lib/core.js",
  "web/travel/lib/store.js",
  "web/travel/lib/sync-client.js",
  "server/travel/app.mjs",
  "server/travel/auth.mjs",
  "server/travel/config.mjs",
  "server/travel/store.mjs",
  "server/travel/cli.mjs",
  "server/travel/preflight.mjs",
  "package.json",
  ".github/workflows/ci.yml",
  ".github/seos.yml",
  "tests/travel",
  "tests/ws2-shared",
  "tests/ws3-offline",
  "tests/ws4-safety",
  "tests/ws6-starlink",
];

// Node's default `node --test` discovery patterns.
const NODE_TEST_FILE = /^(?:test\.(?:c|m)?js|test-.*\.(?:c|m)?js|.*[.-]test\.(?:c|m)?js)$/;

function extractLinks(markdown) {
  const links = [];
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = match[1];
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) continue;
    const withoutFragment = href.split("#")[0].split("?")[0];
    if (!withoutFragment) continue;
    let path = withoutFragment;
    try {
      path = decodeURIComponent(withoutFragment);
    } catch {
      // Keep the raw path; the existence check will fail with a clear message.
    }
    links.push({ href, path });
  }
  return links;
}

function resolveFromDoc(doc, path) {
  return relative(REPO_ROOT, resolve(REPO_ROOT, dirname(doc), path));
}

async function linkedPathsByDoc() {
  const byDoc = new Map();
  for (const doc of INDEX_DOCS) {
    const body = await readFile(resolve(REPO_ROOT, doc), "utf8");
    const links = extractLinks(body);
    byDoc.set(doc, { body, links, paths: new Set(links.map((link) => resolveFromDoc(doc, link.path))) });
  }
  return byDoc;
}

test("travel M1 index links resolve to real files and directories", async () => {
  const byDoc = await linkedPathsByDoc();

  for (const doc of INDEX_DOCS) {
    const { links } = byDoc.get(doc);
    assert.ok(links.length > 0, `${doc} must link the shared travel M1 surfaces`);

    for (const link of links) {
      const repoPath = resolveFromDoc(doc, link.path);
      assert.ok(
        repoPath !== ".." && !repoPath.startsWith(".."),
        `${doc}: ${link.href} escapes the repository`,
      );
      try {
        await access(resolve(REPO_ROOT, repoPath));
      } catch {
        assert.fail(`${doc}: ${link.href} does not resolve (looked for ${repoPath})`);
      }
    }
  }
});

test("the shared index links every added and reused travel M1 surface", async () => {
  const byDoc = await linkedPathsByDoc();
  const { paths } = byDoc.get("docs/README.md");

  for (const path of REQUIRED_INDEX_PATHS) {
    assert.ok(paths.has(path), `docs/README.md must link ${path}`);
  }
});

test("each travel M1 suite is discoverable through the existing npm test entry point", async () => {
  const packageJson = JSON.parse(
    await readFile(resolve(REPO_ROOT, "package.json"), "utf8"),
  );
  assert.equal(
    packageJson.scripts?.test,
    "node --test",
    "the CI test entry point must stay `node --test`",
  );
  assert.equal(
    typeof packageJson.scripts?.build,
    "string",
    "the build entry point must stay defined",
  );

  const byDoc = await linkedPathsByDoc();
  const { paths } = byDoc.get("docs/README.md");

  for (const suite of TRAVEL_M1_SUITES) {
    assert.ok(
      paths.has(suite.dir),
      `docs/README.md must link the ${suite.stream} suite at ${suite.dir}`,
    );

    const entries = await readdir(resolve(REPO_ROOT, suite.dir), {
      withFileTypes: true,
    });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    const testFiles = files.filter((name) => NODE_TEST_FILE.test(name)).sort();

    assert.ok(
      testFiles.length > 0,
      `${suite.stream} must keep at least one *.test.js or *.test.mjs file under ${suite.dir}`,
    );

    for (const name of files) {
      if (!/\.(?:c|m)?js$/.test(name) || !/test/i.test(name)) continue;
      assert.match(
        name,
        NODE_TEST_FILE,
        `${suite.dir}/${name} is not discoverable by node --test`,
      );
      assert.ok(
        paths.has(`${suite.dir}/${name}`),
        `docs/README.md must link ${suite.dir}/${name}`,
      );
    }
  }
});

test("CI keeps the same test and build entry points", async () => {
  const ci = await readFile(
    resolve(REPO_ROOT, ".github/workflows/ci.yml"),
    "utf8",
  );
  assert.match(ci, /^on:\s*\[push, pull_request\]/m);
  assert.match(ci, /node-version:\s*['"]22['"]/);
  assert.match(ci, /run:\s*npm ci\b/);
  assert.match(ci, /run:\s*npm test\b/);
  assert.match(ci, /run:\s*npm run build\b/);

  const seos = await readFile(resolve(REPO_ROOT, ".github/seos.yml"), "utf8");
  assert.match(seos, /test:\s*"npm test"/);
  assert.match(seos, /build:\s*"npm run build"/);

  // The new suite enters through `npm test`, not a second CI entry point.
  assert.doesNotMatch(ci, /node --test tests\/ws(?:2-shared|3-offline|4-safety|6-starlink)/);
});

test("travel M1 keeps the existing bind and configuration values", async () => {
  const cli = await readFile(resolve(REPO_ROOT, "server/travel/cli.mjs"), "utf8");
  assert.match(cli, /port:\s*\{\s*type:\s*"string",\s*default:\s*"8788"\s*\}/);
  assert.match(cli, /bind:\s*\{\s*type:\s*"string",\s*default:\s*"127\.0\.0\.1"\s*\}/);

  const config = validateConfig({
    bind: "127.0.0.1",
    port: 8788,
    origin: "http://127.0.0.1:8788",
    familyId: "dawkins-test",
    dataDir: resolve(REPO_ROOT, "tests/travel"),
    webRoot: resolve(REPO_ROOT, "web/travel"),
    parentPasscode: "test-parent-pass-1234",
    kidPasscode: "test-kid-pass-5678",
    bootstrapEnrollCode: "TRV-TEST-CODE",
  });
  assert.equal(config.bind, "127.0.0.1");
  assert.equal(config.port, 8788);
  assert.equal(config.origin, "http://127.0.0.1:8788");
  assert.equal(config.schemaVersion, 1, "travel M1 must stay on schema v1");
  assert.equal(config.openRead, false, "openRead must stay off unless configured");
});

test("the shared index records the travel M1 surfaces that do not apply", async () => {
  const byDoc = await linkedPathsByDoc();
  const body = byDoc.get("docs/README.md").body;

  assert.match(body, /## Travel M1 — core travel tools/);
  assert.match(body, /### Travel M1 — surfaces that do not apply/);
  assert.match(body, /\*\*New router routes:\*\* none/);
  assert.match(body, /\*\*New bind or configuration values:\*\* none/);
  assert.match(body, /\*\*Database\/schema migration:\*\* not applicable/i);
  assert.match(body, /\*\*New CI entry point:\*\* none/);

  for (const stream of ["WS2", "WS3", "WS4", "WS6"]) {
    assert.match(body, new RegExp(`\\b${stream}\\b`), `${stream} must be listed`);
  }

  const architecture = byDoc.get("docs/travel/architecture.md").body;
  assert.match(architecture, /additive within\s+schema v1/i);
  assert.match(architecture, /no migration is\s+required/i);
});

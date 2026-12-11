// Index wiring checks for M1.
//
// docs/README.md is the shared map of M1 documents, browser modules, routes,
// configuration and test suites. These checks keep that map honest: every
// relative link must resolve, every added or reused surface must be linked,
// each M1 suite must be discoverable by the existing `node --test` entry point,
// and CI must keep running the same test and build commands.

import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_DOCS = ["README.md", "docs/README.md", "web/README.md"];

const M1_SUITES = [
  { stream: "WS2", dir: "tests/ws2-mobile" },
  { stream: "WS3", dir: "tests/ws3-network" },
  { stream: "WS4", dir: "tests/ws4-wireguard" },
];

// Added and reused surfaces the shared index must point at. Reused files are
// listed too: "no edits needed" is not the same as "not part of the wiring".
const REQUIRED_INDEX_PATHS = [
  "README.md",
  "docs/README.md",
  "web/README.md",
  "web/index.html",
  "web/styles.css",
  "web/app.js",
  "web/api.js",
  "web/dashboard.js",
  "web/wifi-qr.js",
  "web/network.js",
  "web/network-view.js",
  "web/services.js",
  "web/services-view.js",
  "web/serve.mjs",
  "server/app.js",
  "server/config.js",
  "server/operations.js",
  "server/adapters/contract.js",
  "server/adapters/mock.js",
  "package.json",
  ".github/workflows/ci.yml",
  ".github/seos.yml",
  "tests/ws2-mobile",
  "tests/ws3-network",
  "tests/ws4-wireguard",
];

// Node's default `node --test` discovery patterns, restricted to the file names
// the M1 suites use.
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
    byDoc.set(doc, { links, paths: new Set(links.map((link) => resolveFromDoc(doc, link.path))) });
  }
  return byDoc;
}

test("shared index links resolve to real files and directories", async () => {
  const byDoc = await linkedPathsByDoc();

  for (const doc of INDEX_DOCS) {
    const { links } = byDoc.get(doc);
    assert.ok(links.length > 0, `${doc} must link the shared M1 surfaces`);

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

test("the shared index links every added and reused M1 surface", async () => {
  const byDoc = await linkedPathsByDoc();
  const { paths } = byDoc.get("docs/README.md");

  for (const path of REQUIRED_INDEX_PATHS) {
    assert.ok(paths.has(path), `docs/README.md must link ${path}`);
  }
});

test("each M1 suite is discoverable through the existing npm test entry point", async () => {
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

  for (const suite of M1_SUITES) {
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
});

test("the top-level README exposes the shared index and M1 status", async () => {
  const body = await readFile(resolve(REPO_ROOT, "README.md"), "utf8");
  assert.match(body, /docs\/README\.md/);
  assert.match(body, /## M1 — dashboard and services/);
  for (const stream of ["WS2", "WS3", "WS4"]) {
    assert.match(body, new RegExp(`\\b${stream}\\b`), `${stream} must be listed`);
  }
});

test("the shared index records the surfaces that do not apply", async () => {
  const body = await readFile(resolve(REPO_ROOT, "docs/README.md"), "utf8");
  assert.match(body, /## Surfaces that do not apply/);
  assert.match(body, /migration/i);
  assert.match(body, /Not applicable/i);
  assert.match(body, /WS6/);
  assert.match(body, /WAN listener/);
});

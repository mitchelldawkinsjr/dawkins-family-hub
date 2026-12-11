// Wiring and acceptance-artifact checks: every shell asset served by the
// service must be precached by the service worker (otherwise offline cold
// start breaks), and the WS1 architecture/threat-model/deployment documents
// that code comments point at must exist and cover the acceptance criteria.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { staticRouteAllowlist } from "../../server/travel/app.mjs";
import { PRECACHE_URLS } from "../../web/travel/sw.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DOCS = "docs/travel";

test("service worker precache list matches the static route allowlist exactly", () => {
  const served = new Set(staticRouteAllowlist);
  const precached = new Set(PRECACHE_URLS.map((url) => new URL(url, "https://travel.test/").pathname));
  assert.deepEqual([...precached].sort(), [...served].sort());
});

test("architecture, threat model and deployment docs exist and cover WS1 acceptance", async () => {
  const architecture = await readFile(resolve(REPO_ROOT, DOCS, "architecture.md"), "utf-8");
  const threatModel = await readFile(resolve(REPO_ROOT, DOCS, "threat-model.md"), "utf-8");
  const deployment = await readFile(resolve(REPO_ROOT, DOCS, "pwa-offline-deployment.md"), "utf-8");

  for (const [name, body] of [
    ["architecture", architecture],
    ["threat model", threatModel],
    ["deployment", deployment],
  ]) {
    assert.ok(body.length > 1000, `${name} doc must be substantive`);
  }

  // Requirement checklist: local-first model, enrollment/roles, sync/limits,
  // schema/version, conflict policy, no WAN, no credentials in cache, cold
  // start, and the trusted-HTTPS-or-native-wrapper decision.
  for (const term of [
    "Local-first trip data model",
    "Device enrollment and parent/child access",
    "Sync protocol",
    "Storage limits",
    "Schema/version",
    "Conflict policy",
    "No WAN exposure",
    "Offline cold start",
    "trusted HTTPS",
    "native wrapper",
    "no credentials",
  ]) {
    assert.ok(
      architecture.toLowerCase().includes(term.toLowerCase()),
      `architecture.md must cover: ${term}`
    );
  }

  for (const term of ["Assets", "Trust boundaries", "Threats and mitigations", "Residual risks", "no WAN", "credential"]) {
    assert.ok(threatModel.toLowerCase().includes(term.toLowerCase()), `threat-model.md must cover: ${term}`);
  }

  for (const term of ["secure context", "trusted HTTPS", "native wrapper", "cold start", "No-WAN", "airplane mode"]) {
    assert.ok(
      deployment.toLowerCase().includes(term.toLowerCase()),
      `pwa-offline-deployment.md must cover: ${term}`
    );
  }

  const readme = await readFile(resolve(REPO_ROOT, "README.md"), "utf-8");
  for (const link of ["docs/travel/architecture.md", "docs/travel/threat-model.md", "docs/travel/pwa-offline-deployment.md"]) {
    assert.ok(readme.includes(link), `README must link ${link}`);
  }
});

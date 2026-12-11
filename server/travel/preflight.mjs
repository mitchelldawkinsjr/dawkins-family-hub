#!/usr/bin/env node
// Dawkins Family Hub — travel companion deployment preflight.
//
// Read-only checks an owner runs against the exact origin the family devices
// will use (the router's dedicated travel origin, never the router admin UI):
//
//   node server/travel/preflight.mjs --url https://travel.dawkins.lan:8443
//
// It verifies the secure-context/PWA assumptions and the unauthenticated
// refusal behavior. It does NOT deploy anything and it does NOT prove the
// browser trusts the certificate: install the certificate on the device and
// complete docs/travel/pwa-offline-deployment.md before claiming offline
// support. Public-IP origins are refused because that would be WAN exposure.

import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { isLoopback, isPrivateLan } from "./config.mjs";

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function isLoopbackHost(hostname) {
  return LOOPBACK_NAMES.has(hostname) || isLoopback(hostname.replace(/^\[|\]$/g, ""));
}

function isPublicLiteral(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (!IPV4_RE.test(host)) return false; // hostname: DNS decides; documented owner check
  return !isLoopback(host) && !isPrivateLan(host);
}

export function originPolicy(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "origin_invalid", detail: rawUrl };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "origin_protocol_invalid", detail: url.protocol };
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return { ok: false, reason: "origin_must_be_origin", detail: rawUrl };
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    // Plain LAN HTTP is not a secure context: service workers cannot run and
    // passcodes/tokens would be on the wire. Never report it as offline-ready.
    return { ok: false, reason: "lan_origin_must_be_https", detail: url.hostname };
  }
  if (isPublicLiteral(url.hostname)) {
    return { ok: false, reason: "origin_public_ip_forbidden", detail: url.hostname };
  }
  return { ok: true, url };
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function checkOrigin(rawUrl, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok, detail });

  const policy = originPolicy(rawUrl);
  if (!policy.ok) {
    add(policy.reason, false, String(policy.detail ?? ""));
    return { ok: false, origin: rawUrl, checks };
  }
  const base = policy.url.origin;
  add("origin_policy", true, base);

  const request = async (path, init) =>
    fetchImpl(base + path, { ...init, signal: AbortSignal.timeout(timeoutMs) });

  try {
    const health = await request("/health");
    const healthJson = await readJson(health);
    add(
      "health",
      health.status === 200 && healthJson?.service === "travel-companion" && healthJson?.schemaVersion === 1,
      `status=${health.status} service=${healthJson?.service ?? "?"} schema=${healthJson?.schemaVersion ?? "?"}`
    );

    const shell = await request("/");
    const shellBody = await shell.text();
    const csp = shell.headers.get("content-security-policy") ?? "";
    add("shell_html", shell.status === 200 && /Dawkins Travel Companion/.test(shellBody), `status=${shell.status}`);
    add(
      "security_headers",
      csp.includes("default-src 'self'") &&
        csp.includes("frame-ancestors 'none'") &&
        shell.headers.get("x-content-type-options") === "nosniff" &&
        shell.headers.get("x-frame-options") === "DENY",
      csp ? "CSP + nosniff + DENY present" : "missing CSP"
    );
    add(
      "no_cors_wildcard",
      shell.headers.get("access-control-allow-origin") !== "*",
      shell.headers.get("access-control-allow-origin") ?? "no CORS header"
    );

    const sw = await request("/sw.js");
    const swBody = await sw.text();
    add(
      "service_worker",
      sw.status === 200 && /dfh-travel-precache/.test(swBody) && !/importScripts\s*\(/.test(swBody),
      `status=${sw.status}`
    );

    const manifest = await request("/manifest.webmanifest");
    const manifestJson = await readJson(manifest);
    add(
      "manifest",
      manifest.status === 200 && manifestJson?.display === "standalone" && Boolean(manifestJson?.name),
      `status=${manifest.status} display=${manifestJson?.display ?? "?"}`
    );

    // Unauthenticated reads must be refused.
    const pull = await request("/api/travel/sync/pull?cursor=0");
    add("unauthenticated_pull_refused", pull.status === 401, `status=${pull.status}`);

    // Originless writes must be refused by the CSRF barrier before any
    // mutation; an empty change list would be harmless if it got through.
    const push = await request("/api/travel/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes: [] }),
    });
    add("cross_origin_push_refused", push.status === 403, `status=${push.status}`);
  } catch (err) {
    add("reachable", false, err && err.message ? err.message : String(err));
  }

  return { ok: checks.every((check) => check.ok), origin: base, checks };
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  if (!values.url) {
    console.error("usage: node server/travel/preflight.mjs --url https://travel.example.lan:8443 [--json]");
    process.exitCode = 2;
    return;
  }

  const result = await checkOrigin(values.url);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Travel companion preflight — ${result.origin}`);
    for (const check of result.checks) {
      console.log(`  ${check.ok ? "PASS" : "FAIL"}  ${check.name}${check.detail ? `  (${check.detail})` : ""}`);
    }
    console.log(result.ok ? "\nPASS — origin satisfies the PWA/auth preflight." : "\nFAIL — do not claim offline support for this origin.");
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

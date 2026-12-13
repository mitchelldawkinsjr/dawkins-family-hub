// Dawkins Family Hub — travel companion service configuration.
// Fail-closed rules:
//   * the service may only bind to loopback or RFC1918 LAN addresses —
//     never 0.0.0.0/:: (WAN exposure) and never a public IP;
//   * a LAN bind (non-loopback) REQUIRES a trusted HTTPS origin — plain
//     LAN HTTP would make the offline PWA impossible (no secure context)
//     and would leak passcodes/tokens on the wire;
//   * loopback http is allowed for development/CI only (loopback is a
//     secure context, so the offline PWA still works there).
// See docs/travel/pwa-offline-deployment.md and docs/travel/threat-model.md.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ENROLL_CODE_RE, LIMITS, ROLES, SCHEMA_VERSION } from "../../web/travel/lib/core.js";

export { ENROLL_CODE_RE };

export class ConfigError extends Error {
  constructor(reason, details) {
    super(reason);
    this.name = "ConfigError";
    this.reason = reason;
    this.details = details ?? null;
  }
}

// Exact IPv4 octets (0-255). A loose \d{1,3} pattern would accept invalid
// addresses such as 192.168.999.999; rejecting those keeps the bind/origin
// policy honest.
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const LOOPBACK_V4 = new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);
const PRIVATE_10 = new RegExp(`^10\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);
const PRIVATE_192 = new RegExp(`^192\\.168\\.${OCTET}\\.${OCTET}$`);
const PRIVATE_172 = new RegExp(`^172\\.(${OCTET})\\.${OCTET}\\.${OCTET}$`);

export function isLoopback(host) {
  if (host === "localhost" || host === "::1") return true;
  return LOOPBACK_V4.test(host);
}

export function isPrivateLan(host) {
  if (host === "localhost" || host === "::1" || LOOPBACK_V4.test(host)) return false;
  if (PRIVATE_10.test(host) || PRIVATE_192.test(host)) return true;
  const m = PRIVATE_172.exec(host);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

// The only addresses this service may ever listen on.
export function validateBind(host) {
  if (typeof host !== "string" || host.length === 0) {
    throw new ConfigError("bind_required");
  }
  if (host === "0.0.0.0" || host === "::" || host === "*" || host === "") {
    throw new ConfigError("wan_bind_forbidden", host);
  }
  if (isLoopback(host) || isPrivateLan(host)) return host;
  throw new ConfigError("bind_not_allowed", host); // public IP or arbitrary hostname
}

export function validateOrigin(origin, { bind }) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new ConfigError("origin_invalid", origin);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError("origin_protocol_invalid", url.protocol);
  }
  // An origin is scheme + host + port only. Paths, queries, fragments and
  // embedded credentials would make the CSRF comparison ambiguous.
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new ConfigError("origin_must_be_origin", origin);
  }
  if (url.protocol === "http:") {
    if (!isLoopback(bind)) {
      throw new ConfigError("lan_origin_must_be_https"); // LAN HTTP cannot host the offline PWA
    }
    if (!isLoopback(url.hostname)) {
      throw new ConfigError("http_origin_requires_loopback", url.hostname);
    }
  }
  return `${url.protocol}//${url.host}`;
}

// Enforced floor; the lockout in app.mjs is the main brute-force defence.
export const MIN_PASSCODE_LENGTH = 12;

export function validatePasscode(name, passcode) {
  if (typeof passcode !== "string" || passcode.length < MIN_PASSCODE_LENGTH || passcode.length > 128) {
    throw new ConfigError("passcode_invalid", name);
  }
  return passcode;
}

function validateLimits(limits) {
  const merged = { ...LIMITS, ...(limits ?? {}) };
  for (const [key, value] of Object.entries(merged)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new ConfigError("limits_invalid", key);
    }
  }
  return merged;
}

const posInt = (v, d) => (Number.isInteger(v) && v > 0 ? v : d);

export function validateConfig(raw) {
  const cfg = raw ?? {};
  const bind = validateBind(cfg.bind);
  const port = cfg.port;
  // Port 0 is allowed (ephemeral, for tests); 0 would never be a real listen port.
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError("port_invalid", port);
  }
  const origin = validateOrigin(cfg.origin, { bind });
  const parentPasscode = validatePasscode("parentPasscode", cfg.parentPasscode);
  const kidPasscode = validatePasscode("kidPasscode", cfg.kidPasscode);
  if (typeof cfg.bootstrapEnrollCode !== "string" || !ENROLL_CODE_RE.test(cfg.bootstrapEnrollCode)) {
    throw new ConfigError("bootstrap_enroll_code_invalid");
  }
  if (typeof cfg.familyId !== "string" || cfg.familyId.length < 1 || cfg.familyId.length > 64) {
    throw new ConfigError("family_id_invalid");
  }
  if (typeof cfg.webRoot !== "string" || cfg.webRoot.length === 0) {
    throw new ConfigError("web_root_required");
  }
  const webRoot = resolve(cfg.webRoot);
  if (!existsSync(webRoot)) {
    throw new ConfigError("web_root_missing", webRoot);
  }
  if (typeof cfg.dataDir !== "string" || cfg.dataDir.length === 0) {
    throw new ConfigError("data_dir_invalid");
  }
  const dataDir = resolve(cfg.dataDir);
  if (!ROLES.includes("parent") || !ROLES.includes("child")) {
    throw new ConfigError("roles_invalid"); // defensive: shared module sanity
  }
  return {
    bind,
    port,
    origin,
    familyId: cfg.familyId,
    dataDir,
    webRoot,
    parentPasscode,
    kidPasscode,
    bootstrapEnrollCode: cfg.bootstrapEnrollCode,
    // Off by default. When true, anyone who can reach the service may READ the family feed without joining;
    // writes still need a joined device. Only safe where network access is itself the gate (the router's Wi-Fi).
    openRead: cfg.openRead === true,
    limits: validateLimits(cfg.limits),
    schemaVersion: SCHEMA_VERSION,
    sessionTtlMs: Number.isInteger(cfg.sessionTtlMs) && cfg.sessionTtlMs > 0 ? cfg.sessionTtlMs : 12 * 60 * 60 * 1000,
    enrollTtlMs: Number.isInteger(cfg.enrollTtlMs) && cfg.enrollTtlMs > 0 ? cfg.enrollTtlMs : 15 * 60 * 1000,
    bootstrapTtlMs: Number.isInteger(cfg.bootstrapTtlMs) && cfg.bootstrapTtlMs > 0 ? cfg.bootstrapTtlMs : 24 * 60 * 60 * 1000,
    now: typeof cfg.now === "function" ? cfg.now : Date.now,
    attempts: {
      perDevice: posInt(cfg.attempts?.perDevice, 5),
      perSource: posInt(cfg.attempts?.perSource, 20),
      windowMs: posInt(cfg.attempts?.windowMs, 15 * 60 * 1000),
    },
    persist: cfg.persist !== false,
  };
}

// Dawkins Family Hub — travel companion authentication.
// This service is COMPLETELY SEPARATE from router administration: it has its
// own sessions and never touches OEM admin credentials (AGENTS.md).
//  - Passcodes are provided at process start and stored only as salted
//    SHA-256 hashes; the plaintext never reaches disk.
//  - Enrollment codes are one-time, short-lived, and stored hashed.
//  - Sessions are memory-only bearer tokens; killing the process clears
//    them, and sessions expire (sessionTtlMs) or die with device revocation.
//  - Role comes from the enrolled device, and the passcode must match the
//    device's role: parent passcode on a child device is refused.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ENROLL_CODE_RE } from "./config.mjs";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no lookalikes
const DEVICE_PREFIX = "d_";

function randomCode() {
  const pick = (n) =>
    Array.from(randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `TRV-${pick(4)}-${pick(4)}`;
}

export function createAuth({
  familyId,
  parentPasscode,
  kidPasscode,
  salt: initialSalt,
  bootstrapEnrollCode,
  enrollTtlMs,
  sessionTtlMs,
  bootstrapTtlMs,
  now = Date.now,
}) {
  const hash = (value) => createHash("sha256").update(`${salt}:${value}`).digest("hex");
  // The salt is regenerated on a fresh process but restored from family.json
  // when state is hydrated, so persisted code hashes and passcode hashes stay
  // coherent across a restart.
  let salt = initialSalt;
  let passcodeHashes;
  function resetSalt(nextSalt) {
    salt = nextSalt;
    passcodeHashes = { parent: hash(parentPasscode), child: hash(kidPasscode) };
  }
  resetSalt(salt);

  const devices = new Map(); // deviceId -> { id, name, role, enrolledAt, revoked }
  const enrollCodes = new Map(); // codeHash -> { role, expiresAt, used }
  const sessions = new Map(); // token -> { token, deviceId, role, familyId, expiresAt }

  function constEqHex(a, b) {
    return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }

  function addEnrollCode({ role, ttlMs }) {
    pruneExpiredCodes();
    const code = randomCode();
    const expiresAt = now() + ttlMs;
    enrollCodes.set(hash(code), { role, expiresAt, used: false });
    return { code, role, expiresAt };
  }

  // Bounds the in-memory code map: expired entries can never be redeemed, so
  // keeping them only wastes memory. Used-but-unexpired codes are retained so
  // a replay is reported as "code_already_used" during the code's lifetime.
  function pruneExpiredCodes() {
    const current = now();
    for (const [codeHash, entry] of enrollCodes) {
      if (current >= entry.expiresAt) enrollCodes.delete(codeHash);
    }
  }

  // The bootstrap code comes from config so the FIRST parent device can
  // enroll without already having a session. It is one-time like any other.
  enrollCodes.set(hash(bootstrapEnrollCode), { role: "parent", expiresAt: now() + bootstrapTtlMs, used: false });

  function consumeEnrollCode(code, deviceName) {
    if (typeof code !== "string" || !ENROLL_CODE_RE.test(code)) return { ok: false, reason: "invalid_enroll_code" };
    if (typeof deviceName !== "string" || deviceName.trim().length < 1 || deviceName.trim().length > 60) {
      return { ok: false, reason: "invalid_device_name" };
    }
    const codeHash = hash(code);
    const entry = enrollCodes.get(codeHash);
    if (!entry) return { ok: false, reason: "invalid_enroll_code" };
    if (entry.used) return { ok: false, reason: "code_already_used" };
    if (now() >= entry.expiresAt) {
      enrollCodes.delete(codeHash); // expired codes can never be redeemed
      return { ok: false, reason: "expired_enroll_code" };
    }
    entry.used = true;
    const device = {
      id: `${DEVICE_PREFIX}${randomBytes(12).toString("hex")}`,
      name: deviceName.trim(),
      role: entry.role,
      enrolledAt: now(),
      revoked: false,
    };
    devices.set(device.id, device);
    return { ok: true, device };
  }

  function createSession(device) {
    const token = randomBytes(32).toString("hex");
    const session = { token, deviceId: device.id, role: device.role, familyId, expiresAt: now() + sessionTtlMs };
    sessions.set(token, session);
    return session;
  }

  function authenticate({ deviceId, passcode }) {
    const device = devices.get(deviceId);
    if (!device || device.revoked) return { ok: false, reason: "invalid_passcode" };
    if (typeof passcode !== "string") return { ok: false, reason: "invalid_passcode" };
    // Generic refusal: wrong passcode, wrong-role passcode and unknown device
    // are indistinguishable to a LAN attacker.
    if (!constEqHex(passcodeHashes[device.role] ?? "", hash(passcode))) {
      return { ok: false, reason: "invalid_passcode" };
    }
    return { ok: true, device, session: createSession(device) };
  }

  function resolveSession(token) {
    if (typeof token !== "string" || token.length === 0) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (now() >= session.expiresAt) {
      sessions.delete(token);
      return null;
    }
    const device = devices.get(session.deviceId);
    if (!device || device.revoked) {
      sessions.delete(token);
      return null;
    }
    return session;
  }

  function revokeDevice(deviceId) {
    const device = devices.get(deviceId);
    if (!device || device.revoked) return { ok: false, reason: "unknown_device" };
    device.revoked = true;
    for (const [token, session] of sessions) {
      if (session.deviceId === deviceId) sessions.delete(token);
    }
    return { ok: true };
  }

  function exportState() {
    return {
      salt,
      devices: [...devices.values()],
      enrollCodes: [...enrollCodes.entries()].map(([codeHash, entry]) => ({ codeHash, ...entry })),
    };
  }

  function restoreState(state) {
    if (!state || typeof state !== "object") return;
    if (typeof state.salt === "string" && /^[0-9a-f]{32}$/.test(state.salt)) {
      // Recompute passcode hashes with the persisted salt before restoring
      // code hashes, otherwise previously minted codes would stop matching.
      resetSalt(state.salt);
    }
    for (const device of state.devices ?? []) {
      if (device && typeof device.id === "string") devices.set(device.id, { ...device, revoked: Boolean(device.revoked) });
    }
    // The persisted code map is authoritative: drop the fresh-process
    // bootstrap hash so only the saved (used/expired) entry survives.
    enrollCodes.clear();
    for (const entry of state.enrollCodes ?? []) {
      if (entry && typeof entry.codeHash === "string") {
        enrollCodes.set(entry.codeHash, { role: entry.role, expiresAt: entry.expiresAt, used: Boolean(entry.used) });
      }
    }
  }

  return {
    addEnrollCode,
    consumeEnrollCode,
    authenticate,
    resolveSession,
    revokeDevice,
    exportState,
    restoreState,
    // Names and roles only — never hashes, codes or enrollment timestamps.
    listDevices: () =>
      [...devices.values()].filter((d) => !d.revoked).map((d) => ({ deviceId: d.id, name: d.name, role: d.role })),
    deviceCount: () => devices.size,
    hasDevice: (id) => devices.has(id),
  };
}

export function authInternalsForTest(auth) {
  // Test-only access to generated enrollment codes without adding a route
  // to the production surface. Never exposed over HTTP.
  return {
    enrollCodesSnapshot: () => [...auth.exportState().enrollCodes],
  };
}

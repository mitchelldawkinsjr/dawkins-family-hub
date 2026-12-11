// Shared helpers for travel service tests: a free-port reservation helper
// and a real HTTP server fixture with synthetic test passcodes (never real
// credentials — these exist only inside test files).

import net from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTravelServer } from "../../../server/travel/app.mjs";

export const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../web/travel");

export const TEST_PARENT_PASSCODE = "test-parent-pass-1234";
export const TEST_KID_PASSCODE = "test-kid-pass-5678";
export const TEST_BOOTSTRAP_CODE = "TRV-TEST-CODE";

export function reservePort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = net.createServer();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

export async function startTravelServer(overrides = {}) {
  const port = await reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const dataDir = await mkdtemp(join(tmpdir(), "dfh-travel-test-"));
  const service = createTravelServer({
    bind: "127.0.0.1",
    port,
    origin,
    familyId: "dawkins-test",
    dataDir,
    parentPasscode: TEST_PARENT_PASSCODE,
    kidPasscode: TEST_KID_PASSCODE,
    bootstrapEnrollCode: TEST_BOOTSTRAP_CODE,
    webRoot: WEB_ROOT,
    ...overrides,
  });
  await service.hydrate();
  await service.listen();
  return { service, port, origin, dataDir };
}

export async function apiFetch(origin, path, { method = "GET", body, token, originHeader } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  if (originHeader !== undefined) headers.Origin = originHeader;
  else if (method !== "GET") headers.Origin = origin;
  const res = await fetch(origin + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, ok: res.ok, json };
}

// Enrolls the bootstrap parent device and returns { deviceId, token, role }.
export async function enrollParent(origin) {
  const enroll = await apiFetch(origin, "/api/travel/enroll", {
    method: "POST",
    body: { code: TEST_BOOTSTRAP_CODE, deviceName: "Test Parent Phone" },
  });
  if (!enroll.ok) throw new Error(`parent enrollment failed: ${JSON.stringify(enroll)}`);
  const session = await apiFetch(origin, "/api/travel/session", {
    method: "POST",
    body: { deviceId: enroll.json.deviceId, passcode: TEST_PARENT_PASSCODE },
  });
  if (!session.ok) throw new Error(`parent session failed: ${JSON.stringify(session)}`);
  return { deviceId: enroll.json.deviceId, token: session.json.sessionToken, role: session.json.role };
}

export async function stopTravelServer(service) {
  await service.close();
}

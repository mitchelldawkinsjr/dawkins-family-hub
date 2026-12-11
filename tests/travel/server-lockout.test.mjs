// Passcode brute-force lockout on /session and /enroll, over REAL HTTP.
// Refusals assert the protected operation (passcode compare, enrollment)
// never ran.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "./helpers/server-util.mjs";

const session = (origin, deviceId, passcode) =>
  apiFetch(origin, "/api/travel/session", { method: "POST", body: { deviceId, passcode } });

test("lockout: wrong passcodes hit 429 and the right passcode never reaches the compare", async () => {
  const { service, origin } = await startTravelServer({ attempts: { perDevice: 3, perSource: 50 } });
  try {
    const parent = await enrollParent(origin);
    for (let i = 0; i < 3; i += 1) assert.equal((await session(origin, parent.deviceId, `wrong-guess-${i}-xxxx`)).status, 403);
    let authCalls = 0;
    const real = service.auth.authenticate;
    service.auth.authenticate = (...args) => {
      authCalls += 1;
      return real(...args);
    };
    const locked = await session(origin, parent.deviceId, TEST_PARENT_PASSCODE);
    assert.equal(locked.status, 429);
    assert.equal(locked.json.error, "too_many_attempts");
    assert.equal(authCalls, 0, "passcode compare must not run while locked");
    assert.equal(locked.json.sessionToken, undefined);
  } finally {
    await stopTravelServer(service);
  }
});

test("lockout: per-source limit throttles enroll guessing and session spray", async () => {
  const { service, origin } = await startTravelServer({ attempts: { perDevice: 50, perSource: 3 } });
  try {
    const before = service.auth.deviceCount();
    for (let i = 0; i < 3; i += 1) {
      const r = await apiFetch(origin, "/api/travel/enroll", { method: "POST", body: { code: "TRV-NOPE-9999", deviceName: "x" } });
      assert.equal(r.status, 403);
    }
    const blocked = await apiFetch(origin, "/api/travel/enroll", { method: "POST", body: { code: "TRV-TEST-CODE", deviceName: "Real Phone" } });
    assert.equal(blocked.status, 429);
    assert.equal(service.auth.deviceCount(), before, "valid code must not enroll while throttled");
    assert.equal((await session(origin, "d_unknown", TEST_PARENT_PASSCODE)).status, 429);
  } finally {
    await stopTravelServer(service);
  }
});

test("lockout: success resets the counter and the window expiry unlocks", async () => {
  let t = 1_000_000;
  const { service, origin } = await startTravelServer({ now: () => t, attempts: { perDevice: 2, perSource: 50, windowMs: 60_000 } });
  try {
    const parent = await enrollParent(origin);
    assert.equal((await session(origin, parent.deviceId, "wrong-one-xxxxxx")).status, 403);
    assert.equal((await session(origin, parent.deviceId, TEST_PARENT_PASSCODE)).status, 200);
    assert.equal((await session(origin, parent.deviceId, "wrong-two-xxxxxx")).status, 403);
    assert.equal((await session(origin, parent.deviceId, "wrong-three-xxxxx")).status, 403);
    assert.equal((await session(origin, parent.deviceId, TEST_PARENT_PASSCODE)).status, 429);
    t += 61_000;
    assert.equal((await session(origin, parent.deviceId, TEST_PARENT_PASSCODE)).status, 200);
  } finally {
    await stopTravelServer(service);
  }
});

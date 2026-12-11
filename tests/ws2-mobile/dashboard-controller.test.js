import test from "node:test";
import assert from "node:assert/strict";
import {
  CREDENTIAL_OPERATION,
  createDashboard,
} from "../../web/dashboard.js";

function createFakeApi(overrides = {}) {
  const calls = [];
  let sessionValid = true;
  let credentialResult = {
    ssid: "Mock-Family",
    security: "WPA",
    password: "correct-horse-battery",
  };
  let wifiStatus = { enabled: true, ssid: "Mock-Family", clients: 2 };

  const api = {
    calls,
    async signIn(username, password) {
      calls.push({ method: "signIn", username });
      if (password !== "test-password") {
        throw Object.assign(new Error("denied"), { code: "invalid_credentials" });
      }
      sessionValid = true;
      return { user: "admin" };
    },
    async session() {
      calls.push({ method: "session" });
      if (!sessionValid) {
        throw Object.assign(new Error("no session"), {
          code: "authentication_required",
        });
      }
      return { user: "admin" };
    },
    async signOut() {
      calls.push({ method: "signOut" });
      sessionValid = false;
    },
    async capabilities() {
      calls.push({ method: "capabilities" });
      return {
        reachable: true,
        source: "mock",
        firmware: { model: "GL-MT3600BE", version: "mock-1.0.0", source: "mock" },
      };
    },
    async runOperation(id) {
      calls.push({ method: "runOperation", id });
      if (id === "system.status") {
        return { hostname: "family-hub-mock", uptimeSeconds: 3600 };
      }
      if (id === "wifi.status") return wifiStatus;
      if (id === CREDENTIAL_OPERATION) {
        if (credentialResult instanceof Error) throw credentialResult;
        return credentialResult;
      }
      throw Object.assign(new Error("unknown"), { code: "operation_not_found" });
    },
    clearSession() {
      calls.push({ method: "clearSession" });
    },
    setSessionValid(value) {
      sessionValid = value;
    },
    setCredentialResult(value) {
      credentialResult = value;
    },
    setWifiStatus(value) {
      wifiStatus = value;
    },
    operationCalls(id) {
      return calls.filter((call) => call.method === "runOperation" && call.id === id)
        .length;
    },
  };

  return Object.assign(api, overrides);
}

async function signedInDashboard(overrides = {}) {
  const api = createFakeApi(overrides.api);
  const qrCalls = [];
  const qrEncoder = (payload) => {
    qrCalls.push(payload);
    return { size: 2, modules: [[1, 0], [0, 1]], version: 1, mask: 0 };
  };
  const dashboard = createDashboard({ api, qrEncoder, now: () => 1000 });
  const login = await dashboard.signIn("admin", "test-password");
  assert.equal(login.ok, true);
  const refreshed = await dashboard.refresh();
  assert.equal(refreshed.ok, true);
  return { api, dashboard, qrCalls };
}

test("unauthenticated sessions cannot reveal a credential or build a QR", async () => {
  const api = createFakeApi();
  const qrCalls = [];
  const dashboard = createDashboard({
    api,
    qrEncoder: (payload) => {
      qrCalls.push(payload);
      return { size: 1, modules: [[1]] };
    },
  });

  assert.deepEqual(await dashboard.revealStoredCredential(), {
    ok: false,
    code: "authentication_required",
  });
  assert.equal(api.operationCalls(CREDENTIAL_OPERATION), 0);
  assert.equal(api.calls.length, 0);

  assert.deepEqual(await dashboard.generateQr(), {
    ok: false,
    code: "authentication_required",
  });
  assert.equal(api.calls.length, 0);
  assert.equal(qrCalls.length, 0);

  assert.deepEqual(dashboard.useManualCredential("correct-horse-battery"), {
    ok: false,
    code: "authentication_required",
  });
  assert.equal(dashboard.getState().credential, null);
});

test("sign-in failure returns to signed out without a provider call", async () => {
  const api = createFakeApi();
  const dashboard = createDashboard({ api });
  const result = await dashboard.signIn("admin", "wrong-password");
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_credentials");
  assert.equal(dashboard.getState().phase, "signed_out");
  assert.equal(api.operationCalls(CREDENTIAL_OPERATION), 0);
});

test("signed-in refresh loads router and Wi-Fi status", async () => {
  const { dashboard } = await signedInDashboard();
  const state = dashboard.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.user, "admin");
  assert.equal(state.firmware.model, "GL-MT3600BE");
  assert.equal(state.firmware.source, "mock");
  assert.equal(state.wifi.ssid, "Mock-Family");
  assert.equal(state.wifi.clients, 2);
  assert.equal(state.credential, null);
});

test("authenticated reveal accepts a matching firmware credential", async () => {
  const { api, dashboard } = await signedInDashboard();
  const result = await dashboard.revealStoredCredential();
  assert.equal(result.ok, true);
  assert.equal(api.operationCalls(CREDENTIAL_OPERATION), 1);
  const state = dashboard.getState();
  assert.equal(state.credential.password, "correct-horse-battery");
  assert.equal(state.credential.source, "firmware");
  assert.equal(state.qr, null);
});

test("QR generation re-checks the session before encoding", async () => {
  const { api, dashboard, qrCalls } = await signedInDashboard();
  await dashboard.revealStoredCredential();
  const callsBefore = api.calls.length;

  const result = await dashboard.generateQr();
  assert.equal(result.ok, true);
  const sessionCalls = api.calls
    .slice(callsBefore)
    .filter((call) => call.method === "session");
  assert.equal(sessionCalls.length, 1, "expected a fresh session check");
  assert.equal(qrCalls.length, 1);
  assert.equal(
    qrCalls[0],
    "WIFI:T:WPA;S:Mock-Family;P:correct-horse-battery;;",
  );
  assert.ok(dashboard.getState().qr);
});

test("a revoked session never produces a QR and clears the secret", async () => {
  const { api, dashboard, qrCalls } = await signedInDashboard();
  await dashboard.revealStoredCredential();
  api.setSessionValid(false);

  const result = await dashboard.generateQr();
  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(qrCalls.length, 0, "QR encoder must not be called");
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().qr, null);
  assert.equal(dashboard.getState().phase, "signed_out");
});

test("substituted credential evidence is rejected without rendering", async () => {
  for (const substituted of [
    { ssid: "Neighbour", security: "WPA", password: "correct-horse-battery" },
    { ssid: "Mock-Family", security: "WPA", password: "" },
    { ssid: "Mock-Family", security: "WPA", password: "short" },
    { ssid: "Mock-Family", security: "WPA4", password: "correct-horse-battery" },
    { ssid: "Mock-Family", security: "WPA" },
    null,
  ]) {
    const { api, dashboard, qrCalls } = await signedInDashboard();
    api.setCredentialResult(substituted);
    const result = await dashboard.revealStoredCredential();
    assert.equal(result.ok, false, JSON.stringify(substituted));
    assert.equal(result.code, "invalid_credential");
    assert.equal(dashboard.getState().credential, null);
    assert.deepEqual(await dashboard.generateQr(), {
      ok: false,
      code: "credential_required",
    });
    assert.equal(qrCalls.length, 0);
  }
});

test("unsupported firmware fails closed with no secret", async () => {
  for (const code of [
    "operation_not_found",
    "capability_unsupported",
    "firmware_unreachable",
  ]) {
    const { api, dashboard, qrCalls } = await signedInDashboard();
    api.setCredentialResult(Object.assign(new Error("missing"), { code }));
    const result = await dashboard.revealStoredCredential();
    assert.deepEqual(result, { ok: false, code: "credential_unavailable" }, code);
    assert.equal(dashboard.getState().credential, null);
    assert.equal(dashboard.getState().error, "credential_unavailable");
    assert.equal(qrCalls.length, 0);
  }
});

test("open networks reveal without a passphrase", async () => {
  const { api, dashboard, qrCalls } = await signedInDashboard();
  api.setCredentialResult({ ssid: "Mock-Family", security: "nopass" });
  const result = await dashboard.revealStoredCredential();
  assert.equal(result.ok, true);
  assert.equal(dashboard.getState().credential.password, "");
  assert.equal(dashboard.getState().security, "nopass");

  const qr = await dashboard.generateQr();
  assert.equal(qr.ok, true);
  assert.equal(
    qrCalls[0],
    "WIFI:T:nopass;S:Mock-Family;;",
  );
});

test("a stale CSRF token does not reveal a credential", async () => {
  const { api, dashboard } = await signedInDashboard();
  api.setCredentialResult(
    Object.assign(new Error("csrf"), { code: "csrf_invalid" }),
  );
  const result = await dashboard.revealStoredCredential();
  assert.deepEqual(result, { ok: false, code: "session_stale" });
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().error, "session_stale");
});

test("manual credentials are validated and never persisted", async () => {
  const { api, dashboard, qrCalls } = await signedInDashboard();
  const invalid = dashboard.useManualCredential("short");
  assert.equal(invalid.ok, false);
  assert.equal(dashboard.getState().credential, null);

  const valid = dashboard.useManualCredential("manual-passphrase");
  assert.equal(valid.ok, true);
  assert.equal(dashboard.getState().credential.source, "manual");
  assert.equal(api.operationCalls(CREDENTIAL_OPERATION), 0);

  const generated = await dashboard.generateQr();
  assert.equal(generated.ok, true);
  assert.match(qrCalls[0], /P:manual-passphrase/);
});

test("sign-out and explicit hide remove the secret and QR", async () => {
  const { dashboard } = await signedInDashboard();
  await dashboard.revealStoredCredential();
  await dashboard.generateQr();
  assert.ok(dashboard.getState().credential);

  dashboard.clearSecret();
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().qr, null);

  await dashboard.revealStoredCredential();
  await dashboard.generateQr();
  await dashboard.signOut();
  assert.equal(dashboard.getState().phase, "signed_out");
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().qr, null);
  assert.equal(dashboard.getState().user, null);
});

test("changing the SSID invalidates a previously revealed secret", async () => {
  const { api, dashboard } = await signedInDashboard();
  await dashboard.revealStoredCredential();
  api.setWifiStatus({ enabled: true, ssid: "Mock-Family-Guest", clients: 1 });
  await dashboard.refresh();
  assert.equal(dashboard.getState().wifi.ssid, "Mock-Family-Guest");
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().qr, null);
});

test("changing security or visibility clears the secret", async () => {
  const { dashboard } = await signedInDashboard();
  await dashboard.revealStoredCredential();
  dashboard.setSecurity("WEP");
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().security, "WEP");

  dashboard.useManualCredential("manual-wep-key");
  dashboard.setHidden(true);
  assert.equal(dashboard.getState().credential, null);
  assert.equal(dashboard.getState().hidden, true);
});

test("refresh failure keeps the session unless the server says otherwise", async () => {
  const api = createFakeApi();
  const dashboard = createDashboard({ api });
  await dashboard.signIn("admin", "test-password");

  const original = api.runOperation;
  api.runOperation = async (id) => {
    if (id === "wifi.status") {
      throw Object.assign(new Error("boom"), { code: "firmware_error" });
    }
    return original.call(api, id);
  };

  const result = await dashboard.refresh();
  assert.equal(result.ok, false);
  assert.equal(dashboard.getState().phase, "ready");
  assert.equal(dashboard.getState().error, "status_unavailable");
});

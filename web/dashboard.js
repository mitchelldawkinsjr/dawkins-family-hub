/**
 * Dashboard controller (WS2).
 *
 * The controller owns the authenticated state, the (memory-only) Wi-Fi secret,
 * and the rules that decide when a QR code may be rendered. It has no DOM
 * dependency so the security behaviour can be tested directly.
 *
 * Trust boundaries enforced here:
 * 1. No credential fetch and no QR without a server-confirmed session.
 * 2. A firmware-supplied credential is accepted only when its SSID matches the
 *    SSID reported by the authenticated `wifi.status` operation. Anything else
 *    is treated as substituted evidence and is never rendered.
 * 3. The QR is re-authorized with a fresh `GET /api/session` immediately before
 *    generation; a stale or revoked session cannot produce a public QR.
 * 4. Secrets are memory-only and are cleared on sign-out, refresh mismatch,
 *    explicit hide, and session failure.
 */

import {
  WIFI_SECURITY,
  buildWifiPayload,
  createQrMatrix,
} from "./wifi-qr.js";

export const CREDENTIAL_OPERATION = "wifi.credentials";

const SECURITY_TYPES = new Set(Object.values(WIFI_SECURITY));
const SESSION_ERRORS = new Set([
  "authentication_required",
  "invalid_credentials",
  "session_expired",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorCode(error) {
  return isObject(error) && typeof error.code === "string"
    ? error.code
    : "request_failed";
}

function initialState() {
  return {
    phase: "signed_out",
    user: null,
    firmware: null,
    wifi: null,
    security: WIFI_SECURITY.WPA,
    hidden: false,
    credential: null,
    qr: null,
    error: null,
    busy: false,
  };
}

export function createDashboard({
  api,
  qrEncoder = createQrMatrix,
  now = () => Date.now(),
} = {}) {
  if (!api || typeof api.signIn !== "function") {
    throw new TypeError("A hub API client is required");
  }

  const state = initialState();

  function reset(code) {
    Object.assign(state, initialState(), { error: code ?? null });
    api.clearSession?.();
  }

  function clearSecret() {
    state.credential = null;
    state.qr = null;
  }

  function snapshot() {
    return {
      phase: state.phase,
      user: state.user,
      firmware: state.firmware,
      wifi: state.wifi,
      security: state.security,
      hidden: state.hidden,
      credential: state.credential
        ? {
            password: state.credential.password,
            source: state.credential.source,
            ssid: state.credential.ssid,
            security: state.credential.security,
            revealedAt: state.credential.revealedAt,
          }
        : null,
      qr: state.qr
        ? { matrix: state.qr.matrix, createdAt: state.qr.createdAt }
        : null,
      error: state.error,
      busy: state.busy,
    };
  }

  function setCredential({ password, source, ssid, security, hidden }) {
    state.credential = {
      password: security === WIFI_SECURITY.NOPASS ? "" : password,
      source,
      ssid,
      security,
      hidden,
      revealedAt: now(),
    };
    state.qr = null;
  }

  async function signIn(username, password) {
    if (state.busy) return { ok: false, code: "busy" };
    state.busy = true;
    state.error = null;
    state.phase = "signing_in";
    try {
      const session = await api.signIn(username, password);
      if (!isObject(session) || typeof session.user !== "string") {
        throw Object.assign(new Error("invalid session"), {
          code: "invalid_response",
        });
      }
      state.phase = "ready";
      state.user = session.user;
      clearSecret();
      return { ok: true };
    } catch (error) {
      const code = errorCode(error);
      reset(SESSION_ERRORS.has(code) ? code : "sign_in_failed");
      return { ok: false, code };
    } finally {
      state.busy = false;
    }
  }

  async function resume() {
    try {
      const session = await api.session();
      if (!isObject(session) || typeof session.user !== "string") {
        throw Object.assign(new Error("invalid session"), {
          code: "invalid_response",
        });
      }
      state.phase = "ready";
      state.user = session.user;
      const refreshed = await refresh();
      if (!refreshed.ok && refreshed.code === "session_expired") {
        return { ok: false, code: "session_expired" };
      }
      return { ok: true };
    } catch (error) {
      const code = errorCode(error);
      if (code === "authentication_required") {
        reset(null);
      } else {
        reset(code === "network_error" ? "network_error" : "session_expired");
      }
      return { ok: false, code };
    }
  }

  async function refresh() {
    if (state.phase !== "ready") {
      return { ok: false, code: "authentication_required" };
    }
    try {
      const [capabilities, system, wifi] = await Promise.all([
        api.capabilities(),
        api.runOperation("system.status"),
        api.runOperation("wifi.status"),
      ]);

      const firmware = isObject(capabilities) ? capabilities.firmware : null;
      state.firmware = {
        model: firmware && typeof firmware.model === "string" ? firmware.model : "unknown",
        version:
          firmware && typeof firmware.version === "string"
            ? firmware.version
            : "unknown",
        source:
          firmware && typeof firmware.source === "string" ? firmware.source : "unknown",
        reachable: Boolean(capabilities && capabilities.reachable === true),
        hostname:
          isObject(system) && typeof system.hostname === "string"
            ? system.hostname
            : null,
        uptimeSeconds:
          isObject(system) && Number.isFinite(system.uptimeSeconds)
            ? system.uptimeSeconds
            : null,
      };

      const ssid = isObject(wifi) && typeof wifi.ssid === "string" ? wifi.ssid : null;
      state.wifi = {
        enabled: Boolean(wifi && wifi.enabled === true),
        ssid,
        clients: isObject(wifi) && Number.isInteger(wifi.clients) ? wifi.clients : null,
      };
      if (isObject(wifi) && SECURITY_TYPES.has(wifi.security)) {
        state.security = wifi.security;
      }
      if (isObject(wifi) && typeof wifi.hidden === "boolean") {
        state.hidden = wifi.hidden;
      }
      if (state.credential && state.credential.ssid !== ssid) clearSecret();
      state.error = null;
      return { ok: true };
    } catch (error) {
      const code = errorCode(error);
      if (SESSION_ERRORS.has(code)) {
        reset("session_expired");
        return { ok: false, code: "session_expired" };
      }
      state.error = "status_unavailable";
      return { ok: false, code };
    }
  }

  function validateCredential(payload) {
    if (!isObject(payload)) return null;

    const ssid = state.wifi && state.wifi.ssid;
    if (typeof ssid !== "string" || ssid === "") return null;
    if (payload.ssid !== ssid) return null;

    const security =
      payload.security === undefined ? state.security : payload.security;
    if (!SECURITY_TYPES.has(security)) return null;

    const hidden =
      typeof payload.hidden === "boolean" ? payload.hidden : state.hidden;

    const password =
      security === WIFI_SECURITY.NOPASS
        ? typeof payload.password === "string"
          ? payload.password
          : ""
        : payload.password;
    if (typeof password !== "string") return null;
    if (security !== WIFI_SECURITY.NOPASS && password.length === 0) return null;

    try {
      buildWifiPayload({
        ssid,
        password,
        security,
        hidden,
      });
    } catch {
      return null;
    }
    return {
      password: security === WIFI_SECURITY.NOPASS ? "" : password,
      security,
      hidden,
    };
  }

  async function revealStoredCredential() {
    if (state.phase !== "ready") {
      // No authenticated session: never call the credential provider.
      return { ok: false, code: "authentication_required" };
    }
    if (!state.wifi || typeof state.wifi.ssid !== "string") {
      return { ok: false, code: "wifi_unavailable" };
    }

    let result;
    try {
      result = await api.runOperation(CREDENTIAL_OPERATION);
    } catch (error) {
      const code = errorCode(error);
      clearSecret();
      if (SESSION_ERRORS.has(code)) {
        reset("session_expired");
        return { ok: false, code: "session_expired" };
      }
      if (code === "csrf_invalid" || code === "csrf_missing") {
        state.error = "session_stale";
        return { ok: false, code: "session_stale" };
      }
      if (
        code === "operation_not_found" ||
        code === "capability_unsupported" ||
        code === "firmware_unreachable"
      ) {
        state.error = "credential_unavailable";
        return { ok: false, code: "credential_unavailable" };
      }
      state.error = "credential_unavailable";
      return { ok: false, code };
    }

    const validated = validateCredential(result);
    if (!validated) {
      // Mismatched SSID, wrong shape, or an unusable passphrase: fail closed.
      clearSecret();
      state.error = "invalid_credential";
      return { ok: false, code: "invalid_credential" };
    }

    state.security = validated.security;
    state.hidden = validated.hidden;
    setCredential({
      password: validated.password,
      source: "firmware",
      ssid: state.wifi.ssid,
      security: validated.security,
      hidden: validated.hidden,
    });
    state.error = null;
    return { ok: true };
  }

  function useManualCredential(password) {
    if (state.phase !== "ready") {
      return { ok: false, code: "authentication_required" };
    }
    if (!state.wifi || typeof state.wifi.ssid !== "string") {
      return { ok: false, code: "wifi_unavailable" };
    }
    const candidate =
      state.security === WIFI_SECURITY.NOPASS ? "" : password;
    try {
      buildWifiPayload({
        ssid: state.wifi.ssid,
        password: candidate,
        security: state.security,
        hidden: state.hidden,
      });
    } catch {
      clearSecret();
      state.error = "invalid_password";
      return { ok: false, code: "invalid_password" };
    }
    setCredential({
      password: candidate,
      source: "manual",
      ssid: state.wifi.ssid,
      security: state.security,
      hidden: state.hidden,
    });
    state.error = null;
    return { ok: true };
  }

  async function generateQr() {
    if (state.phase !== "ready") {
      return { ok: false, code: "authentication_required" };
    }
    if (!state.credential) {
      return { ok: false, code: "credential_required" };
    }
    if (!state.wifi || state.credential.ssid !== state.wifi.ssid) {
      clearSecret();
      return { ok: false, code: "credential_stale" };
    }

    // Fresh evidence: re-check the session on the server before rendering a
    // scannable secret. A revoked session must not yield a QR code.
    try {
      await api.session();
    } catch (error) {
      reset("session_expired");
      return { ok: false, code: "authentication_required" };
    }

    let matrix;
    try {
      const payload = buildWifiPayload({
        ssid: state.wifi.ssid,
        password: state.credential.password,
        security: state.credential.security,
        hidden: state.credential.hidden,
      });
      matrix = qrEncoder(payload);
    } catch {
      clearSecret();
      state.error = "qr_failed";
      return { ok: false, code: "qr_failed" };
    }

    state.qr = { matrix, createdAt: now() };
    state.error = null;
    return { ok: true, matrix };
  }

  function setSecurity(security) {
    if (!SECURITY_TYPES.has(security)) return { ok: false, code: "invalid_security" };
    if (security === state.security) return { ok: true };
    state.security = security;
    clearSecret();
    return { ok: true };
  }

  function setHidden(hidden) {
    if (typeof hidden !== "boolean") {
      return { ok: false, code: "invalid_hidden" };
    }
    if (hidden === state.hidden) return { ok: true };
    state.hidden = hidden;
    clearSecret();
    return { ok: true };
  }

  async function signOut() {
    try {
      await api.signOut();
    } catch {
      // The local session is cleared regardless; the server session expires.
    } finally {
      reset(null);
    }
    return { ok: true };
  }

  return {
    signIn,
    resume,
    refresh,
    revealStoredCredential,
    useManualCredential,
    generateQr,
    clearSecret,
    setSecurity,
    setHidden,
    signOut,
    getState: snapshot,
  };
}

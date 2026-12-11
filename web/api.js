/**
 * Same-origin client for the WS1 hub API (WS2).
 *
 * Invariants:
 * - the session cookie is `HttpOnly`; JavaScript never reads or writes cookies;
 * - the CSRF token lives only in this closure (never storage, never the URL);
 * - no request or response body is logged;
 * - every failure is normalized to an `ApiError` with a code, so the UI can
 *   render a generic message without echoing server internals.
 */

export class ApiError extends Error {
  constructor(status, code) {
    super(`Hub request failed: ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const OPERATION_ID = /^[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*$/;

async function readJson(response) {
  const text = await response.text();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function createApiClient({
  fetchImpl = globalThis.fetch,
  baseUrl = "",
  timeoutMs = 10_000,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required");
  }

  let csrfToken = null;

  async function request(path, { method = "GET", body, withCsrf = false } = {}) {
    const headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (withCsrf) {
      if (typeof csrfToken !== "string" || csrfToken === "") {
        throw new ApiError(0, "csrf_missing");
      }
      headers["x-csrf-token"] = csrfToken;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw new ApiError(0, "network_error");
    } finally {
      clearTimeout(timeout);
    }

    const payload = await readJson(response);
    if (!response.ok) {
      const code =
        payload && payload.error && typeof payload.error.code === "string"
          ? payload.error.code
          : "request_failed";
      throw new ApiError(response.status, code);
    }
    return payload;
  }

  return {
    async signIn(username, password) {
      const payload = await request("/api/session", {
        method: "POST",
        body: { username, password },
      });
      if (!payload || typeof payload.csrfToken !== "string") {
        throw new ApiError(0, "invalid_response");
      }
      csrfToken = payload.csrfToken;
      return { user: payload.user, expiresAt: payload.expiresAt };
    },

    async session() {
      const payload = await request("/api/session");
      if (!payload || typeof payload.csrfToken !== "string") {
        throw new ApiError(0, "invalid_response");
      }
      csrfToken = payload.csrfToken;
      return { user: payload.user, expiresAt: payload.expiresAt };
    },

    async signOut() {
      try {
        await request("/api/session", { method: "DELETE", withCsrf: true });
      } finally {
        csrfToken = null;
      }
    },

    async capabilities() {
      return request("/api/capabilities");
    },

    // `body` is only for operations with a server-side schema (exit-node select).
    async runOperation(id, body = {}) {
      if (typeof id !== "string" || !OPERATION_ID.test(id)) {
        throw new ApiError(0, "invalid_operation");
      }
      const payload = await request(
        `/api/operations/${encodeURIComponent(id)}`,
        { method: "POST", body, withCsrf: true },
      );
      if (!payload || payload.operation !== id) {
        throw new ApiError(0, "invalid_response");
      }
      return payload.result;
    },

    clearSession() {
      csrfToken = null;
    },
  };
}

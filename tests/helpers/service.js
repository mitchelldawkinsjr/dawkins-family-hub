import http from "node:http";
import { createApp } from "../../server/app.js";
import { createMockAdapter } from "../../server/adapters/mock.js";
import {
  createPasswordAuthenticator,
  createSessionStore,
} from "../../server/auth.js";

export const TEST_USER = "admin";
export const TEST_PASSWORD = "correct-horse-battery-staple";

export function baseConfig(overrides = {}) {
  return {
    adapter: "mock",
    host: "127.0.0.1",
    port: 0,
    sessionTtlMs: 30 * 60 * 1000,
    maxBodyBytes: 16 * 1024,
    secureCookie: false,
    cookieName: "hub_session",
    adminUser: TEST_USER,
    adminPassword: TEST_PASSWORD,
    loginMaxAttempts: 5,
    loginWindowMs: 60_000,
    ...overrides,
  };
}

export async function startTestService({
  adapter,
  authenticator,
  sessions,
  config,
  now,
} = {}) {
  const resolvedConfig = baseConfig(config);
  const auth =
    authenticator ??
    createPasswordAuthenticator({
      username: resolvedConfig.adminUser,
      password: resolvedConfig.adminPassword,
    });
  const store =
    sessions ??
    createSessionStore({ ttlMs: resolvedConfig.sessionTtlMs, now });
  const activeAdapter = adapter ?? createMockAdapter({ now });
  const app = createApp({
    adapter: activeAdapter,
    authenticator: auth,
    sessions: store,
    config: resolvedConfig,
    now,
  });

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    server,
    adapter: activeAdapter,
    authenticator: auth,
    sessions: store,
    config: resolvedConfig,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function firstSetCookie(response) {
  if (typeof response.headers.getSetCookie === "function") {
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) return cookies[0];
  }
  return response.headers.get("set-cookie");
}

export async function request(
  baseUrl,
  path,
  { method = "GET", cookie, csrf, body, headers = {}, rawBody } = {},
) {
  const resolvedHeaders = { ...headers };
  if (cookie) resolvedHeaders.cookie = cookie;
  if (csrf) resolvedHeaders["x-csrf-token"] = csrf;

  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    if (!resolvedHeaders["content-type"]) {
      resolvedHeaders["content-type"] = "application/json";
    }
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: resolvedHeaders,
    body: payload,
  });
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return {
    status: response.status,
    headers: response.headers,
    json,
    text,
    cookie: firstSetCookie(response),
  };
}

export async function signIn(baseUrl, overrides = {}) {
  const response = await request(baseUrl, "/api/session", {
    method: "POST",
    body: {
      username: overrides.username ?? TEST_USER,
      password: overrides.password ?? TEST_PASSWORD,
    },
  });
  return {
    ...response,
    sessionCookie: response.cookie ? response.cookie.split(";")[0] : null,
    csrf: response.json?.csrfToken ?? null,
  };
}

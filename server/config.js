/**
 * Environment-driven configuration. Never commit credentials; admin
 * credentials are supplied only at runtime.
 */
import { isLanAddress } from "./net.js";

export const SUPPORTED_ADAPTERS = Object.freeze(["mock"]);

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function parseBoolean(value, fallback) {
  if (value === undefined) return fallback;
  return value === "true";
}

function parseInteger(value, fallback, { min, max, name }) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

export function loadConfig(env = process.env) {
  const adapter = env.HUB_ADAPTER ?? "mock";
  if (!SUPPORTED_ADAPTERS.includes(adapter)) {
    throw new Error(
      `Unsupported HUB_ADAPTER "${adapter}". WS1 ships only the mock adapter; live firmware adapters are not available.`,
    );
  }

  const host = env.HUB_HOST ?? "127.0.0.1";
  if (!isLoopbackHost(host)) {
    if (!isLanAddress(host)) {
      throw new Error(
        `Refusing to bind HUB_HOST "${host}": only loopback or private LAN addresses are allowed (no WAN listener).`,
      );
    }
    if (env.HUB_ALLOW_LAN_BIND !== "true") {
      throw new Error(
        `Refusing to bind HUB_HOST "${host}": set HUB_ALLOW_LAN_BIND=true to opt into a private LAN listener.`,
      );
    }
  }

  const cookieName = env.HUB_COOKIE_NAME ?? "hub_session";
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) {
    throw new Error("HUB_COOKIE_NAME may contain only letters, digits, _ and -");
  }

  const adminUser = env.HUB_ADMIN_USER ?? null;
  const adminPassword = env.HUB_ADMIN_PASSWORD ?? null;
  if (Boolean(adminUser) !== Boolean(adminPassword)) {
    throw new Error(
      "HUB_ADMIN_USER and HUB_ADMIN_PASSWORD must be set together",
    );
  }

  return {
    adapter,
    host,
    port: parseInteger(env.HUB_PORT, 8787, {
      min: 0,
      max: 65535,
      name: "HUB_PORT",
    }),
    sessionTtlMs: parseInteger(env.HUB_SESSION_TTL_MS, 30 * 60 * 1000, {
      min: 60_000,
      max: 24 * 60 * 60 * 1000,
      name: "HUB_SESSION_TTL_MS",
    }),
    maxBodyBytes: parseInteger(env.HUB_MAX_BODY_BYTES, 16 * 1024, {
      min: 1024,
      max: 1024 * 1024,
      name: "HUB_MAX_BODY_BYTES",
    }),
    secureCookie: parseBoolean(env.HUB_SECURE_COOKIE, false),
    cookieName,
    loginMaxAttempts: parseInteger(env.HUB_LOGIN_MAX_ATTEMPTS, 5, {
      min: 1,
      max: 100,
      name: "HUB_LOGIN_MAX_ATTEMPTS",
    }),
    loginWindowMs: parseInteger(env.HUB_LOGIN_WINDOW_MS, 60_000, {
      min: 1000,
      max: 3_600_000,
      name: "HUB_LOGIN_WINDOW_MS",
    }),
    adminUser,
    adminPassword,
  };
}

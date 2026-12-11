#!/usr/bin/env node
/**
 * WS6 integrated LAN service.
 *
 * This is the deployment-grade sibling of the WS2 preview harness. It mounts
 * the audited browser bundle and the real WS1 API on one origin:
 *
 *   static allowlist  ->  web/serve.mjs
 *   /healthz, /api/*  ->  server/app.js (LAN guard, session, CSRF, allowlist,
 *                         fresh capability probe, adapter)
 *
 * Safety:
 * - loopback by default; a private LAN literal requires an explicit opt-in;
 *   public, unspecified and hostname binds are refused before `listen()`;
 * - only the mock adapter is accepted, so this process can never write to a
 *   router;
 * - the static allowlist is the same exact map used by the preview server: no
 *   directory listing, no path joins, and no preview-only operation providers;
 * - every response is `no-store` with the strict static CSP and security
 *   headers;
 * - the server does not log request bodies, credentials or peer addresses.
 *
 * Unsupported firmware operations fail closed with the real pipeline's
 * `404 operation_not_found` / `409 capability_unsupported` answers. The
 * firmware-side adapter remains owner-gated hardware work.
 */
import http from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, SUPPORTED_ADAPTERS } from "../server/config.js";
import { createApp } from "../server/app.js";
import { createMockAdapter } from "../server/adapters/mock.js";
import {
  createPasswordAuthenticator,
  createSessionStore,
} from "../server/auth.js";
import { HttpError, sendJson } from "../server/http.js";
import { isLanAddress } from "../server/net.js";
import {
  CONTENT_SECURITY_POLICY,
  STATIC_FILES,
  applyStaticHeaders,
  serveStatic,
} from "./serve.mjs";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/** True when the bind address can only be reached from the local machine. */
export function isLoopbackBind(host) {
  return typeof host === "string" && LOOPBACK_HOSTS.has(host);
}

/**
 * Fail closed on any bind that could expose the service to WAN. Loopback is
 * always allowed. A loopback or private LAN literal is required; `0.0.0.0`,
 * `::`, hostnames and public addresses are refused. A private LAN literal also
 * requires the caller (or `HUB_ALLOW_LAN_BIND=true`) to opt in explicitly.
 */
export function assertBindHost(host, { allowLanBind = false } = {}) {
  if (typeof host !== "string" || host.trim() === "") {
    throw new Error(
      'Refusing to bind hub host "": only loopback or private LAN addresses are allowed (no WAN listener)',
    );
  }
  const value = host.trim();
  if (isLoopbackBind(value)) return value;
  if (!isLanAddress(value)) {
    throw new Error(
      `Refusing to bind hub host "${value}": only loopback or private LAN addresses are allowed (no WAN listener)`,
    );
  }
  if (!allowLanBind) {
    throw new Error(
      `Refusing to bind hub host "${value}": set HUB_ALLOW_LAN_BIND=true to opt into a private LAN listener`,
    );
  }
  return value;
}

/**
 * Start the integrated LAN service. Returns the live server plus the adapter
 * and session store so tests and the release demo can inspect them without
 * reaching into module internals.
 */
export async function startHubService({
  config = loadConfig(),
  host = config.host,
  port = config.port,
  allowLanBind = false,
  now = () => Date.now(),
  logger = null,
} = {}) {
  if (!SUPPORTED_ADAPTERS.includes(config.adapter)) {
    throw new Error(
      `Refusing to start adapter "${config.adapter}"; the hub service ships only the mock adapter`,
    );
  }
  const bindHost = assertBindHost(host, { allowLanBind });

  const authenticator = createPasswordAuthenticator({
    username: config.adminUser,
    password: config.adminPassword,
  });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const adapter = createMockAdapter({ now });
  const app = createApp({
    adapter,
    authenticator,
    sessions,
    config: { ...config, host: bindHost, port },
    now,
    logger: logger ?? undefined,
  });

  const server = http.createServer((req, res) => {
    applyStaticHeaders(res);
    (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://hub.invalid");
        const path = url.pathname;
        if (path === "/healthz" || path.startsWith("/api/")) {
          return await app(req, res);
        }
        return await serveStatic(req, res, path);
      } catch (error) {
        if (error instanceof HttpError) {
          return sendJson(res, error.status, {
            error: { code: error.code, message: error.message },
          });
        }
        logger?.error?.(
          "hub service request error",
          error instanceof Error ? error.name : "Error",
        );
        return sendJson(res, 500, {
          error: { code: "internal_error", message: "Internal server error" },
        });
      }
    })();
  });

  // Bound slow clients without changing the WS1 request pipeline.
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  server.keepAliveTimeout = 5_000;

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, bindHost, () => {
      server.off("error", reject);
      resolvePromise();
    });
  });

  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    host: bindHost,
    port: boundPort,
    url: `http://${bindHost}:${boundPort}`,
    config,
    adapter,
    sessions,
    staticFiles: STATIC_FILES,
    contentSecurityPolicy: CONTENT_SECURITY_POLICY,
    close: () =>
      new Promise((closeResolve, closeReject) => {
        sessions.clear();
        server.close((error) => (error ? closeReject(error) : closeResolve()));
      }),
  };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`Invalid configuration: ${error.message}`);
    process.exit(1);
  }

  startHubService({
    config,
    allowLanBind: process.env.HUB_ALLOW_LAN_BIND === "true",
  })
    .then((hub) => {
      console.log(`Dawkins Family Hub listening on ${hub.url}`);
      console.log("adapter=mock; LAN-only; no router writes");
      if (!config.adminUser) {
        console.warn(
          "HUB_ADMIN_USER/HUB_ADMIN_PASSWORD are not set; sign-in fails closed.",
        );
      }
      if (isLoopbackBind(hub.host)) {
        console.log(
          "Bind is loopback only. Set a private HUB_HOST and HUB_ALLOW_LAN_BIND=true for family devices.",
        );
      }
      const shutdown = () => {
        hub
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(`Failed to start hub service: ${error.message}`);
      process.exitCode = 1;
    });
}

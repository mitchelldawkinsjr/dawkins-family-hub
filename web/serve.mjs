#!/usr/bin/env node
/**
 * WS2 local preview server.
 *
 * Purpose: serve the static dashboard and the WS1 API from one origin so the
 * mobile UI can be exercised end to end on a development machine. This is a
 * preview harness, not the router entry point: the integration stream (WS6)
 * owns mounting `web/` behind the installed service.
 *
 * Safety:
 * - binds loopback only; a public/unspecified host is refused;
 * - serves an explicit file allowlist (no directory listing, no path joins);
 * - `/api/*` and `/healthz` are handled by the real WS1 app, untouched;
 * - responses are `no-store` with a strict Content-Security-Policy;
 * - nothing is logged except the startup line (no credentials, no bodies).
 *
 * The optional `credentialProvider`, `networkProvider`, `trafficProvider`,
 * `wireguardProvider`, `wireguardToggleProvider`, `adguardProvider`,
 * `adguardToggleProvider`, `tailscaleProvider`, `tailscaleExitNodeProvider`,
 * and `mediaProvider` exist only for contract tests/demos of the future
 * authenticated allowlisted operations. They are never enabled by the CLI and
 * never read a real router.
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, SUPPORTED_ADAPTERS } from "../server/config.js";
import { createApp } from "../server/app.js";
import { createMockAdapter } from "../server/adapters/mock.js";
import {
  createPasswordAuthenticator,
  createSessionStore,
  tokenEquals,
} from "../server/auth.js";
import {
  HttpError,
  parseCookies,
  readJsonBody,
  sendJson,
  setSecurityHeaders,
} from "../server/http.js";
import { isLanAddress } from "../server/net.js";

const HERE = new URL("./", import.meta.url);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const STATIC_FILES = new Map(
  [
    ["/", "index.html", "text/html; charset=utf-8"],
    ["/index.html", "index.html", "text/html; charset=utf-8"],
    ["/styles.css", "styles.css", "text/css; charset=utf-8"],
    ["/app.js", "app.js", "text/javascript; charset=utf-8"],
    ["/api.js", "api.js", "text/javascript; charset=utf-8"],
    ["/dashboard.js", "dashboard.js", "text/javascript; charset=utf-8"],
    ["/network.js", "network.js", "text/javascript; charset=utf-8"],
    ["/network-view.js", "network-view.js", "text/javascript; charset=utf-8"],
    ["/services.js", "services.js", "text/javascript; charset=utf-8"],
    ["/services-view.js", "services-view.js", "text/javascript; charset=utf-8"],
    ["/wifi-qr.js", "wifi-qr.js", "text/javascript; charset=utf-8"],
    // WS5 family portal: a separate read-only page, no admin controls.
    ["/family", "family/index.html", "text/html; charset=utf-8"],
    ["/family/", "family/index.html", "text/html; charset=utf-8"],
    ["/family/index.html", "family/index.html", "text/html; charset=utf-8"],
    ["/family/family.css", "family/family.css", "text/css; charset=utf-8"],
    ["/family/family.js", "family/family.js", "text/javascript; charset=utf-8"],
    ["/family/portal.js", "family/portal.js", "text/javascript; charset=utf-8"],
    [
      "/family/portal-view.js",
      "family/portal-view.js",
      "text/javascript; charset=utf-8",
    ],
  ].map(([route, file, type]) => [route, { file, type }]),
);

export function applyStaticHeaders(res) {
  setSecurityHeaders(res);
  res.setHeader("content-security-policy", CONTENT_SECURITY_POLICY);
  res.setHeader("cross-origin-opener-policy", "same-origin");
  res.setHeader("cross-origin-resource-policy", "same-origin");
  res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
}

export async function serveStatic(req, res, path) {
  const asset = STATIC_FILES.get(path);
  if (!asset) {
    res.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end("Not found");
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, {
      "content-type": "text/plain; charset=utf-8",
      allow: "GET, HEAD",
      "cache-control": "no-store",
    });
    res.end("Method not allowed");
    return;
  }

  const body = await readFile(new URL(asset.file, HERE));
  res.writeHead(200, {
    "content-type": asset.type,
    "content-length": body.length,
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

function requireSession(req, sessions, config) {
  const cookies = parseCookies(req.headers.cookie);
  const session = sessions.resolve(cookies.get(config.cookieName));
  if (!session) {
    throw new HttpError(
      401,
      "authentication_required",
      "A valid session is required",
    );
  }
  return session;
}

function requireCsrf(req, session) {
  const provided = req.headers["x-csrf-token"];
  const header = Array.isArray(provided) ? provided[0] : provided;
  if (!tokenEquals(header, session.csrfToken)) {
    throw new HttpError(
      403,
      "csrf_invalid",
      "A valid CSRF token is required",
    );
  }
}

/**
 * Shared guard for preview-only operation stand-ins. Enforces the same LAN
 * guard, session, CSRF, method, and body limits as WS1. Request content is
 * drained and ignored: no value from the body reaches a provider.
 */
async function requirePreviewSession(req, sessions, config, onBody) {
  if (req.method !== "POST") {
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }
  if (!isLanAddress(req.socket.remoteAddress)) {
    throw new HttpError(
      403,
      "lan_only",
      "Requests are accepted only from loopback or private LAN addresses",
    );
  }
  const session = requireSession(req, sessions, config);
  requireCsrf(req, session);
  const body = await readJsonBody(req, { maxBodyBytes: config.maxBodyBytes });
  if (onBody) onBody(body);
  return session;
}

/** Body schema for `tailscale.exit.select`: exactly `{ nodeKey }`, bounded. */
function parseExitSelectBody(body) {
  const keys =
    body && typeof body === "object" && !Array.isArray(body)
      ? Object.keys(body)
      : [];
  if (
    keys.length !== 1 ||
    keys[0] !== "nodeKey" ||
    typeof body.nodeKey !== "string" ||
    !/^[A-Za-z0-9]{1,64}$/.test(body.nodeKey)
  ) {
    throw new HttpError(400, "invalid_body", "Invalid request body");
  }
  return { nodeKey: body.nodeKey };
}

/**
 * Preview-only stand-in for an allowlisted `wifi.credentials` operation.
 */
async function handleCredentialPreview(
  req,
  res,
  { credentialProvider, sessions, config },
) {
  const session = await requirePreviewSession(req, sessions, config);

  let result;
  try {
    result = await credentialProvider(session);
  } catch {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  if (!result || typeof result !== "object") {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  return sendJson(res, 200, {
    operation: "wifi.credentials",
    result,
  });
}

/**
 * Preview-only stand-in for the WS3 `network.status` / `network.traffic` reads
 * and the WS5 `media.status` read. The provider receives only the authenticated
 * session and clock; request bodies are ignored, so there is no
 * argument-injection surface.
 */
async function handleNetworkPreview(
  req,
  res,
  { provider, operationId, sessions, config, now },
) {
  const session = await requirePreviewSession(req, sessions, config);

  let result;
  try {
    result = await provider({ session, now });
  } catch {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  if (!result || typeof result !== "object") {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  return sendJson(res, 200, { operation: operationId, result });
}

/**
 * Preview-only stand-in for the WS4 service status/toggle operations.
 *
 * The same LAN guard, session, CSRF, method, and body limits as WS1 apply.
 * The body is drained and ignored unless the operation declares a `bodySchema`
 * (only `tailscale.exit.select`), which must accept it before any provider
 * runs. A real adapter must re-verify the node key against a fresh probe.
 */
async function handleServicePreview(
  req,
  res,
  { provider, operationId, bodySchema, sessions, config, now },
) {
  let args = {};
  const session = await requirePreviewSession(
    req,
    sessions,
    config,
    bodySchema
      ? (body) => {
          args = bodySchema(body);
        }
      : undefined,
  );

  let result;
  try {
    result = await provider({ session, now, operationId, ...args });
  } catch {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  if (!result || typeof result !== "object") {
    throw new HttpError(502, "firmware_error", "Firmware operation failed");
  }
  return sendJson(res, 200, { operation: operationId, result });
}

export async function startPreviewServer({
  host = "127.0.0.1",
  port = 8788,
  config = loadConfig(),
  credentialProvider = null,
  networkProvider = null,
  trafficProvider = null,
  mediaProvider = null,
  wireguardProvider = null,
  wireguardToggleProvider = null,
  adguardProvider = null,
  adguardToggleProvider = null,
  tailscaleProvider = null,
  tailscaleExitNodeProvider = null,
  now = () => Date.now(),
} = {}) {
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `Refusing to bind preview host "${host}": loopback only (no WAN listener)`,
    );
  }
  if (!SUPPORTED_ADAPTERS.includes(config.adapter)) {
    throw new Error(
      `Refusing to start adapter "${config.adapter}"; the preview ships only the mock adapter`,
    );
  }

  const authenticator = createPasswordAuthenticator({
    username: config.adminUser,
    password: config.adminPassword,
  });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const adapter = createMockAdapter({ now });
  const app = createApp({ adapter, authenticator, sessions, config, now });

  const server = http.createServer((req, res) => {
    (async () => {
      applyStaticHeaders(res);
      try {
        const url = new URL(req.url ?? "/", "http://hub.invalid");
        const path = url.pathname;
        if (
          credentialProvider &&
          path === "/api/operations/wifi.credentials"
        ) {
          return await handleCredentialPreview(req, res, {
            credentialProvider,
            sessions,
            config,
          });
        }
        if (networkProvider && path === "/api/operations/network.status") {
          return await handleNetworkPreview(req, res, {
            provider: networkProvider,
            operationId: "network.status",
            sessions,
            config,
            now,
          });
        }
        if (trafficProvider && path === "/api/operations/network.traffic") {
          return await handleNetworkPreview(req, res, {
            provider: trafficProvider,
            operationId: "network.traffic",
            sessions,
            config,
            now,
          });
        }
        if (mediaProvider && path === "/api/operations/media.status") {
          return await handleNetworkPreview(req, res, {
            provider: mediaProvider,
            operationId: "media.status",
            sessions,
            config,
            now,
          });
        }
        if (wireguardProvider && path === "/api/operations/wireguard.status") {
          return await handleServicePreview(req, res, {
            provider: wireguardProvider,
            operationId: "wireguard.status",
            sessions,
            config,
            now,
          });
        }
        if (
          wireguardToggleProvider &&
          (path === "/api/operations/wireguard.enable" ||
            path === "/api/operations/wireguard.disable")
        ) {
          return await handleServicePreview(req, res, {
            provider: wireguardToggleProvider,
            operationId: path.slice("/api/operations/".length),
            sessions,
            config,
            now,
          });
        }
        if (adguardProvider && path === "/api/operations/adguard.status") {
          return await handleServicePreview(req, res, {
            provider: adguardProvider,
            operationId: "adguard.status",
            sessions,
            config,
            now,
          });
        }
        if (
          adguardToggleProvider &&
          (path === "/api/operations/adguard.protection.enable" ||
            path === "/api/operations/adguard.protection.disable")
        ) {
          return await handleServicePreview(req, res, {
            provider: adguardToggleProvider,
            operationId: path.slice("/api/operations/".length),
            sessions,
            config,
            now,
          });
        }
        if (tailscaleProvider && path === "/api/operations/tailscale.status") {
          return await handleServicePreview(req, res, {
            provider: tailscaleProvider,
            operationId: "tailscale.status",
            sessions,
            config,
            now,
          });
        }
        if (
          tailscaleExitNodeProvider &&
          path === "/api/operations/tailscale.exit.clear"
        ) {
          return await handleServicePreview(req, res, {
            provider: tailscaleExitNodeProvider,
            operationId: "tailscale.exit.clear",
            sessions,
            config,
            now,
          });
        }
        if (
          tailscaleExitNodeProvider &&
          path === "/api/operations/tailscale.exit.select"
        ) {
          return await handleServicePreview(req, res, {
            provider: tailscaleExitNodeProvider,
            operationId: "tailscale.exit.select",
            bodySchema: parseExitSelectBody,
            sessions,
            config,
            now,
          });
        }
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
        return sendJson(res, 500, {
          error: { code: "internal_error", message: "Internal server error" },
        });
      }
    })();
  });

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolvePromise();
    });
  });

  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    host,
    port: boundPort,
    url: `http://${host}:${boundPort}`,
    sessions,
    adapter,
    config,
    close: () =>
      new Promise((closeResolve, closeReject) =>
        server.close((error) => (error ? closeReject(error) : closeResolve())),
      ),
  };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env.PREVIEW_PORT ?? 8788);
  startPreviewServer({ port })
    .then((preview) => {
      console.log(`WS2 dashboard preview listening on ${preview.url}`);
      console.log("adapter=mock; loopback only; no router writes");
      if (!preview.config.adminUser) {
        console.warn(
          "HUB_ADMIN_USER/HUB_ADMIN_PASSWORD are not set; sign-in fails closed.",
        );
      }
      const shutdown = () => {
        preview
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(`Failed to start preview: ${error.message}`);
      process.exitCode = 1;
    });
}

/**
 * Isolated HTTP application for WS1.
 *
 * Request pipeline:
 *   LAN guard -> route -> session -> CSRF -> allowlist -> fresh capability
 *   probe -> adapter
 *
 * Any failure before the final adapter step returns a normalized JSON error
 * and never invokes the adapter mutation.
 */
import {
  HttpError,
  parseCookies,
  readJsonBody,
  requireJsonContentType,
  sendEmpty,
  sendJson,
  setSecurityHeaders,
} from "./http.js";
import { isLanAddress, normalizeRemoteAddress } from "./net.js";
import { assertAdapterContract } from "./adapters/contract.js";
import { findOperation } from "./operations.js";
import { probeFirmware } from "./firmware/discovery.js";
import { createAttemptLimiter } from "./rate-limit.js";
import { tokenEquals } from "./auth.js";

function buildSessionCookie(config, value, maxAgeSeconds) {
  const parts = [
    `${config.cookieName}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (config.secureCookie) parts.push("Secure");
  return parts.join("; ");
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

function handleLogin(req, res, { authenticator, sessions, config, limiter }) {
  if (!authenticator.configured) {
    throw new HttpError(
      503,
      "auth_not_configured",
      "Administrator credentials are not configured",
    );
  }
  requireJsonContentType(req);

  const key = normalizeRemoteAddress(req.socket.remoteAddress) ?? "unknown";
  if (limiter.isBlocked(key)) {
    throw new HttpError(
      429,
      "too_many_attempts",
      "Too many failed sign-in attempts",
    );
  }

  return readJsonBody(req, { maxBodyBytes: config.maxBodyBytes }).then(
    (body) => {
      const username = typeof body.username === "string" ? body.username : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!authenticator.verify(username, password)) {
        limiter.recordFailure(key);
        throw new HttpError(
          401,
          "invalid_credentials",
          "Invalid username or password",
        );
      }
      limiter.reset(key);
      const session = sessions.issue(username);
      const maxAgeSeconds = Math.max(
        1,
        Math.floor(config.sessionTtlMs / 1000),
      );
      return sendJson(
        res,
        200,
        {
          user: session.user,
          csrfToken: session.csrfToken,
          expiresAt: session.expiresAt,
        },
        {
          "set-cookie": buildSessionCookie(
            config,
            session.token,
            maxAgeSeconds,
          ),
        },
      );
    },
  );
}

export function createApp({
  adapter,
  authenticator,
  sessions,
  config,
  now = () => Date.now(),
  logger = console,
}) {
  assertAdapterContract(adapter);
  if (!authenticator || typeof authenticator.verify !== "function") {
    throw new TypeError("An authenticator with verify() is required");
  }
  if (
    !sessions ||
    typeof sessions.issue !== "function" ||
    typeof sessions.resolve !== "function" ||
    typeof sessions.destroy !== "function"
  ) {
    throw new TypeError("A session store is required");
  }

  const limiter = createAttemptLimiter({
    maxAttempts: config.loginMaxAttempts,
    windowMs: config.loginWindowMs,
    now,
  });

  return async function handle(req, res) {
    setSecurityHeaders(res);
    try {
      if (!isLanAddress(req.socket.remoteAddress)) {
        throw new HttpError(
          403,
          "lan_only",
          "Requests are accepted only from loopback or private LAN addresses",
        );
      }

      const url = new URL(req.url ?? "/", "http://hub.invalid");
      const path = url.pathname;
      const method = req.method ?? "GET";

      if (method === "GET" && path === "/healthz") {
        return sendJson(res, 200, { status: "ok" });
      }

      if (path === "/api/session") {
        if (method === "POST") {
          return await handleLogin(req, res, {
            authenticator,
            sessions,
            config,
            limiter,
          });
        }
        if (method === "GET") {
          const session = requireSession(req, sessions, config);
          return sendJson(res, 200, {
            user: session.user,
            csrfToken: session.csrfToken,
            expiresAt: session.expiresAt,
          });
        }
        if (method === "DELETE") {
          const session = requireSession(req, sessions, config);
          requireCsrf(req, session);
          sessions.destroy(session.token);
          return sendEmpty(res, 204, {
            "set-cookie": buildSessionCookie(config, "", 0),
          });
        }
        throw new HttpError(405, "method_not_allowed", "Method not allowed");
      }

      if (method === "GET" && path === "/api/capabilities") {
        requireSession(req, sessions, config);
        const probe = await probeFirmware(adapter, { now });
        return sendJson(res, 200, probe);
      }

      const operationMatch = /^\/api\/operations\/([^/]+)$/.exec(path);
      if (operationMatch) {
        if (method !== "POST") {
          throw new HttpError(405, "method_not_allowed", "Method not allowed");
        }
        const session = requireSession(req, sessions, config);
        requireCsrf(req, session);

        let operationId;
        try {
          operationId = decodeURIComponent(operationMatch[1]);
        } catch {
          throw new HttpError(
            404,
            "operation_not_found",
            "Unknown or non-allowlisted operation",
          );
        }

        // Drain and validate framing before gating. The body is deliberately
        // ignored: handlers take no request-supplied arguments.
        await readJsonBody(req, { maxBodyBytes: config.maxBodyBytes });

        const operation = findOperation(operationId);
        if (!operation) {
          throw new HttpError(
            404,
            "operation_not_found",
            "Unknown or non-allowlisted operation",
          );
        }

        const probe = await probeFirmware(adapter, { now });
        if (!probe.reachable) {
          throw new HttpError(
            503,
            "firmware_unreachable",
            "Firmware capability probe failed",
          );
        }
        if (probe.capabilities[operation.capability] !== "supported") {
          throw new HttpError(
            409,
            "capability_unsupported",
            "The firmware does not advertise this capability",
          );
        }

        let result;
        try {
          result = await operation.execute(adapter);
        } catch {
          throw new HttpError(
            502,
            "firmware_error",
            "Firmware operation failed",
          );
        }

        return sendJson(res, 200, { operation: operation.id, result });
      }

      throw new HttpError(404, "not_found", "Not found");
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(res, error.status, {
          error: { code: error.code, message: error.message },
        });
      }
      logger?.error?.(
        "unhandled request error",
        error instanceof Error ? error.name : "Error",
      );
      return sendJson(res, 500, {
        error: { code: "internal_error", message: "Internal server error" },
      });
    }
  };
}

#!/usr/bin/env node
/**
 * WS1 service entry point.
 *
 * This reference process runs on a development machine only. It is not
 * installed on the router and it never performs live firmware writes; the only
 * shipped adapter is the in-memory mock. See docs/WS1-SERVICE.md.
 */
import http from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { createMockAdapter } from "./adapters/mock.js";
import { createPasswordAuthenticator, createSessionStore } from "./auth.js";

export function buildService({
  config = loadConfig(),
  adapter,
  now = () => Date.now(),
} = {}) {
  if (config.adapter !== "mock") {
    throw new Error(
      `Refusing to start adapter "${config.adapter}"; WS1 ships only the mock adapter`,
    );
  }

  const authenticator = createPasswordAuthenticator({
    username: config.adminUser,
    password: config.adminPassword,
  });
  const sessions = createSessionStore({ ttlMs: config.sessionTtlMs, now });
  const activeAdapter = adapter ?? createMockAdapter({ now });
  const app = createApp({
    adapter: activeAdapter,
    authenticator,
    sessions,
    config,
    now,
  });

  return { config, adapter: activeAdapter, authenticator, sessions, app };
}

export async function startServer(options = {}) {
  const service = buildService(options);
  const server = http.createServer(service.app);

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(service.config.port, service.config.host, () => {
      server.off("error", reject);
      resolvePromise();
    });
  });

  const address = server.address();
  const port =
    typeof address === "object" && address
      ? address.port
      : service.config.port;

  return {
    ...service,
    server,
    port,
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
  startServer()
    .then((service) => {
      const { config, port } = service;
      console.log(
        `dawkins-family-hub WS1 service listening on http://${config.host}:${port}`,
      );
      console.log(`adapter=${config.adapter}`);
      if (!service.authenticator.configured) {
        console.warn(
          "HUB_ADMIN_USER/HUB_ADMIN_PASSWORD are not set; sign-in fails closed.",
        );
      }
      const shutdown = () => {
        service
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(`Failed to start service: ${error.message}`);
      process.exitCode = 1;
    });
}

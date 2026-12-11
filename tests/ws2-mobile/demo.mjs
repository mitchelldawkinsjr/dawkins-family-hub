/**
 * WS2 demo: run the dashboard preview with a contract fixture for the
 * authenticated `wifi.credentials` operation.
 *
 * This is a development harness, not the router path. The fixture enforces the
 * same loopback, session, and CSRF checks as WS1, but the credential comes from
 * the environment so the reveal + QR flow can be demonstrated before the
 * firmware adapter stream wires a real credential read.
 *
 * Usage:
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD=... \
 *   PREVIEW_WIFI_SSID='Mock-Family' PREVIEW_WIFI_PASSWORD='...' \
 *   node tests/ws2-mobile/demo.mjs
 *
 * Never point this at a real secret that matters; it is printed nowhere, but
 * it is still a local demo.
 */
import { startPreviewServer } from "../../web/serve.mjs";
import { loadConfig } from "../../server/config.js";

const config = loadConfig();
if (!config.adminUser) {
  console.error("Set HUB_ADMIN_USER and HUB_ADMIN_PASSWORD to sign in.");
  process.exit(1);
}

const ssid = process.env.PREVIEW_WIFI_SSID ?? "Mock-Family";
const password = process.env.PREVIEW_WIFI_PASSWORD;
if (typeof password !== "string" || password.length === 0) {
  console.error("Set PREVIEW_WIFI_PASSWORD for the demo credential fixture.");
  process.exit(1);
}

const port = Number(process.env.PREVIEW_PORT ?? 8788);
const preview = await startPreviewServer({
  port,
  config,
  credentialProvider: async () => ({ ssid, security: "WPA", password }),
});

console.log(`WS2 demo listening on ${preview.url}`);
console.log("adapter=mock; loopback only; fixture credential from the environment");
console.log("The production preview (node web/serve.mjs) has no credential fixture.");

const shutdown = () => {
  preview
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

#!/usr/bin/env node
/**
 * WS5 family portal demo harness (development only).
 *
 * Runs the real family page and the WS5 `media.status` read through the guarded
 * preview entry point, with in-memory providers. Also drives the real portal
 * model and renderer so the Cinema, USB and Little Sprouts cards can be
 * inspected without a router.
 *
 * Never point this at a real router; it is a loopback fixture.
 *
 * Usage:
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws5-family/demo.mjs
 *
 *   # Sign in, read, render, assert, print, then exit.
 *   HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
 *   node tests/ws5-family/demo.mjs --check
 */
import assert from "node:assert/strict";

import { loadConfig } from "../../server/config.js";
import { createApiClient } from "../../web/api.js";
import { createNetworkMonitor } from "../../web/network.js";
import {
  buildCinemaInstructions,
  buildServerDetails,
  buildSproutsGuidance,
  createMediaMonitor,
} from "../../web/family/portal.js";
import { createPortalView } from "../../web/family/portal-view.js";
import { startPreviewServer } from "../../web/serve.mjs";
import { request } from "../helpers/service.js";
import { createCookieFetch, mediaFixture, networkStatusFixture } from "./helpers.js";
import { createFakeDocument, textOf } from "./fake-dom.js";

const config = loadConfig();
if (!config.adminUser) {
  console.error("Set HUB_ADMIN_USER and HUB_ADMIN_PASSWORD to sign in.");
  process.exit(1);
}

const check = process.argv.includes("--check");
let mediaCalls = 0;
let networkCalls = 0;

const preview = await startPreviewServer({
  port: Number(process.env.PREVIEW_PORT ?? 8788),
  config,
  mediaProvider: () => {
    mediaCalls += 1;
    return mediaFixture();
  },
  networkProvider: () => {
    networkCalls += 1;
    return networkStatusFixture();
  },
});

console.log(`WS5 family portal demo listening on ${preview.url}`);
console.log("adapter=mock; loopback only; in-memory media fixture; no router writes");

const pageResponse = await fetch(`${preview.url}/family/`);
const pageHtml = await pageResponse.text();
console.log(
  `family page: ${pageResponse.status} ${pageResponse.headers.get("content-type")} ` +
    `(${pageHtml.length} bytes, CSP ${pageResponse.headers.get("content-security-policy")})`,
);

if (check) {
  assert.equal(pageResponse.status, 200);
  assert.match(pageHtml, /Cinema and Little Sprouts/);
  assert.match(pageHtml, /Kodi/);
  assert.match(pageHtml, /Infuse/);
  assert.match(pageHtml, /Roku/);
  assert.match(pageHtml, /VLC/);
  assert.match(pageHtml, /Little Sprouts/);
  assert.doesNotMatch(pageHtml, /WIFI:|type="password"/i);

  const unauth = await request(preview.url, "/api/operations/media.status", {
    method: "POST",
    body: {},
  });
  console.log(
    `unauthenticated media.status: ${unauth.status} ${unauth.json?.error?.code}`,
  );
  assert.equal(unauth.status, 401);
  assert.equal(mediaCalls, 0, "no provider before a session exists");

  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(config.adminUser, config.adminPassword);
  console.log(`signed in as ${session.user}`);

  const media = createMediaMonitor({ api, isSignedIn: () => true });
  const network = createNetworkMonitor({ api, isSignedIn: () => true });

  const mediaResult = await media.refresh();
  const networkResult = await network.refresh();
  assert.equal(mediaResult.ok, true);
  assert.equal(networkResult.ok, true);
  assert.equal(mediaCalls, 1);
  assert.equal(networkCalls, 1);

  const mediaState = media.getState();
  const networkState = network.getState();
  console.log(
    `media.status: ${mediaState.phase} | USB ${mediaState.media.usb.state} | ` +
      `SMB ${mediaState.media.cinema.smb.share ?? "not reported"} | ` +
      `DLNA ${mediaState.media.cinema.dlna.name ?? "not reported"}`,
  );
  console.log(
    `network: LAN ${networkState.connectivity.lan} | ` +
      `WAN ${networkState.connectivity.wan} | ` +
      `internet ${networkState.connectivity.internet}`,
  );

  const details = buildServerDetails({
    media: mediaState.media,
    host: "192.168.8.1",
  });
  console.log(`SMB address: ${details.smbUrl}`);

  const { document } = createFakeDocument();
  const view = createPortalView({ document, now: () => 1_000_000 });
  view.render({
    mediaState,
    networkState,
    host: "192.168.8.1",
  });

  console.log(`USB card: ${document.getElementById("portal-usb-state").textContent}`);
  for (const row of document.getElementById("portal-usb-list").children) {
    console.log(`  ${textOf(row)}`);
  }
  console.log(
    `SMB card: ${document.getElementById("portal-smb-state").textContent} ` +
      `${document.getElementById("portal-smb-url").textContent}`,
  );
  console.log(
    `DLNA card: ${document.getElementById("portal-dlna-state").textContent} ` +
      `${document.getElementById("portal-dlna-name").textContent}`,
  );

  const apps = buildCinemaInstructions(details);
  for (const app of apps) {
    console.log(`  ${app.label.padEnd(7)} ${app.steps[0]}`);
  }
  assert.equal(textOf(document.getElementById("portal-apps")).includes("Kodi"), true);

  const sprouts = buildSproutsGuidance(networkState.connectivity);
  console.log(`Little Sprouts: ${sprouts.headline} — ${sprouts.detail}`);
  assert.equal(sprouts.status, "offline_ready");
  assert.equal(
    document.getElementById("portal-sprouts-headline").textContent,
    "Offline play is ready",
  );
  console.log(
    `join card: ${textOf(document.getElementById("portal-join-steps"))}`,
  );
  console.log(
    `portal message: ${
      document.getElementById("portal-message").hidden
        ? "(none)"
        : document.getElementById("portal-message").textContent
    }`,
  );

  assert.deepEqual(preview.adapter.calls, []);
  console.log("checks passed; no adapter calls; no router writes");

  await preview.close();
  process.exit(0);
}

console.log("Open the family portal at " + preview.url + "/family/");
console.log("Press Ctrl+C to stop.");

const shutdown = () => {
  preview
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

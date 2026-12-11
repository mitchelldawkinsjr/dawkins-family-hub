import test from "node:test";
import assert from "node:assert/strict";

import { createApiClient } from "../../web/api.js";
import { createNetworkMonitor } from "../../web/network.js";
import { createMediaMonitor } from "../../web/family/portal.js";
import { createPortalView } from "../../web/family/portal-view.js";
import { startPreviewServer } from "../../web/serve.mjs";
import {
  baseConfig,
  request,
  signIn,
  TEST_PASSWORD,
  TEST_USER,
} from "../helpers/service.js";
import { createFakeDocument, textOf } from "./fake-dom.js";
import {
  createCookieFetch,
  mediaFixture,
  networkStatusFixture,
  unavailableMediaFixture,
} from "./helpers.js";

async function startPreview(overrides = {}) {
  return startPreviewServer({
    port: 0,
    config: baseConfig(),
    ...overrides,
  });
}

function operationPath(id) {
  return `/api/operations/${id}`;
}

async function signedInMonitor(preview, { clock = () => 1_000_000 } = {}) {
  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  const session = await api.signIn(TEST_USER, TEST_PASSWORD);
  assert.equal(session.user, TEST_USER, "sign-in must succeed for the fixture");
  const monitor = createMediaMonitor({
    api,
    isSignedIn: () => true,
    now: clock,
  });
  return { jar, api, monitor };
}

test("without an injected provider media.status is unknown, not a live read", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const response = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });

  assert.equal(response.status, 404);
  assert.equal(response.json.error.code, "operation_not_found");
  assert.deepEqual(preview.adapter.calls, []);
});

test("unauthenticated, stale-cookie, bad-CSRF and wrong-method requests never call the provider", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    mediaProvider: async () => {
      calls += 1;
      return mediaFixture();
    },
  });
  t.after(() => preview.close());

  const unauthenticated = await request(
    preview.url,
    operationPath("media.status"),
    { method: "POST", body: {} },
  );
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.json.error.code, "authentication_required");

  const stale = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: "hub_session=stale-token",
    body: {},
  });
  assert.equal(stale.status, 401);

  const login = await signIn(preview.url);
  for (const csrf of [undefined, "wrong-token"]) {
    const response = await request(
      preview.url,
      operationPath("media.status"),
      { method: "POST", cookie: login.sessionCookie, csrf, body: {} },
    );
    assert.equal(response.status, 403);
    assert.equal(response.json.error.code, "csrf_invalid");
  }

  const wrongMethod = await request(
    preview.url,
    operationPath("media.status"),
    { method: "GET", cookie: login.sessionCookie },
  );
  assert.equal(wrongMethod.status, 405);

  assert.equal(calls, 0, "no provider may run before the full guard passes");
});

test("an authenticated read returns only the provider result and ignores the body", async (t) => {
  const contexts = [];
  const preview = await startPreview({
    mediaProvider: async (context) => {
      contexts.push(context);
      return mediaFixture();
    },
  });
  t.after(() => preview.close());

  const login = await signIn(preview.url);
  const hostileBody = {
    command: "reboot",
    share: "$(rm -rf /)",
    shell: "; cat /etc/passwd",
    operation: "samba.restart",
  };
  const response = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: hostileBody,
  });

  assert.equal(response.status, 200);
  assert.equal(response.json.operation, "media.status");
  assert.equal(response.json.result.usb.volumes[0].label, "Cinema");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  assert.equal(contexts.length, 1);
  assert.deepEqual(Object.keys(contexts[0]).sort(), ["now", "session"]);
  assert.equal(contexts[0].session.user, TEST_USER);
  for (const value of Object.values(hostileBody)) {
    assert.ok(
      !JSON.stringify(contexts[0].session).includes(value),
      "request data must not reach the provider",
    );
  }
  assert.deepEqual(preview.adapter.calls, []);
});

test("malformed and oversized bodies are refused before the provider", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    mediaProvider: async () => {
      calls += 1;
      return mediaFixture();
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const invalidJson = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    rawBody: "{not json",
    headers: { "content-type": "application/json" },
  });
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.json.error.code, "invalid_json");

  const oversized = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    rawBody: JSON.stringify({ padding: "x".repeat(20_000) }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.error.code, "body_too_large");

  assert.equal(calls, 0);
});

test("a provider failure is normalized to 502 without leaking details", async (t) => {
  const preview = await startPreview({
    mediaProvider: async () => {
      throw new Error("internal router path /etc/secret");
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  const failed = await request(preview.url, operationPath("media.status"), {
    method: "POST",
    cookie: login.sessionCookie,
    csrf: login.csrf,
    body: {},
  });

  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.code, "firmware_error");
  assert.doesNotMatch(failed.text, /\/etc\/secret/);
});

test("a revoked session clears the monitor and stops provider calls", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    mediaProvider: async () => {
      calls += 1;
      return mediaFixture();
    },
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  assert.equal((await monitor.refresh()).ok, true);
  const callsBefore = calls;

  preview.sessions.clear();
  const result = await monitor.refresh();

  assert.deepEqual(result, { ok: false, code: "authentication_required" });
  assert.equal(monitor.getState().phase, "signed_out");
  assert.equal(monitor.getState().media, null);
  assert.equal(calls, callsBefore, "the provider must not run without a session");
});

test("substituted storage evidence is refused at the real HTTP entry point", async (t) => {
  const preview = await startPreview({
    mediaProvider: () =>
      mediaFixture({
        usb: {
          state: "ready",
          volumes: [
            {
              label: "Cinema",
              filesystem: "ext4",
              totalBytes: 100,
              freeBytes: 200,
              readOnly: false,
            },
          ],
        },
      }),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  const result = await monitor.refresh();

  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_response");
  assert.equal(monitor.getState().media, null);
  assert.equal(monitor.getState().phase, "unavailable");
});

test("no media mutation route exists, even with a media provider injected", async (t) => {
  let calls = 0;
  const preview = await startPreview({
    mediaProvider: async () => {
      calls += 1;
      return mediaFixture();
    },
  });
  t.after(() => preview.close());
  const login = await signIn(preview.url);

  for (const id of [
    "media.restart",
    "media.smb.enable",
    "media.dlna.stop",
    "media.usb.eject",
    "media.status.write",
  ]) {
    const response = await request(preview.url, operationPath(id), {
      method: "POST",
      cookie: login.sessionCookie,
      csrf: login.csrf,
      body: {},
    });
    assert.equal(response.status, 404, id);
    assert.equal(response.json.error.code, "operation_not_found", id);
  }

  assert.equal(calls, 0);
  assert.deepEqual(preview.adapter.calls, []);
});

test("the family page and its modules are served from the static allowlist", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const page = await fetch(`${preview.url}/family/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const csp = page.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);

  for (const path of [
    "/family",
    "/family/index.html",
    "/family/family.css",
    "/family/family.js",
    "/family/portal.js",
    "/family/portal-view.js",
  ]) {
    const response = await fetch(`${preview.url}${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
  }

  const post = await fetch(`${preview.url}/family/`, { method: "POST" });
  assert.equal(post.status, 405);

  for (const path of ["/serve.mjs", "/family/serve.mjs", "/family/../serve.mjs"]) {
    const response = await fetch(`${preview.url}${path}`);
    assert.equal(response.status, 404, path);
  }
});

test("the family page carries no password, QR payload or admin controls", async (t) => {
  const preview = await startPreview();
  t.after(() => preview.close());

  const html = await (await fetch(`${preview.url}/family/`)).text();

  assert.doesNotMatch(html, /WIFI:/);
  assert.doesNotMatch(html, /type="password"/i);
  assert.doesNotMatch(html, /id="qr-output"/);
  assert.doesNotMatch(html, /id="reveal"/);
  assert.doesNotMatch(html, /wireguard|tailscale|adguard/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(html, /Kodi/);
  assert.match(html, /Infuse/);
  assert.match(html, /Roku/);
  assert.match(html, /VLC/);
  assert.match(html, /Little Sprouts/);
  assert.match(html, /printed QR/i);
});

test("end-to-end offline play: USB status renders and Little Sprouts is offline-ready", async (t) => {
  const preview = await startPreview({
    mediaProvider: () => mediaFixture(),
    networkProvider: () =>
      networkStatusFixture({
        internet: {
          status: "offline",
          latencyMs: null,
          checkedAt: "2026-12-11T20:00:00.000Z",
        },
      }),
  });
  t.after(() => preview.close());

  const jar = createCookieFetch();
  const api = createApiClient({ fetchImpl: jar.fetchImpl, baseUrl: preview.url });
  await api.signIn(TEST_USER, TEST_PASSWORD);

  const media = createMediaMonitor({ api, isSignedIn: () => true });
  const network = createNetworkMonitor({ api, isSignedIn: () => true });
  await media.refresh();
  await network.refresh();

  const { document } = createFakeDocument();
  const view = createPortalView({ document, now: () => 1_000_000 });
  view.render({
    mediaState: media.getState(),
    networkState: network.getState(),
    host: "192.168.8.1",
  });

  assert.equal(document.getElementById("portal-usb-state").textContent, "Ready");
  assert.equal(
    document.getElementById("portal-smb-url").textContent,
    "smb://192.168.8.1/Cinema",
  );
  assert.equal(
    document.getElementById("portal-sprouts-headline").textContent,
    "Offline play is ready",
  );
  assert.equal(document.getElementById("portal-lan").textContent, "Up");
  assert.equal(document.getElementById("portal-internet").textContent, "Offline");
  assert.match(
    textOf(document.getElementById("portal-apps")),
    /smb:\/\/192\.168\.8\.1\/Cinema/,
  );

  assert.deepEqual(preview.adapter.calls, []);
});

test("end-to-end: available:false keeps the instructions and shows an honest notice", async (t) => {
  const preview = await startPreview({
    mediaProvider: () => unavailableMediaFixture(),
    networkProvider: () => networkStatusFixture(),
  });
  t.after(() => preview.close());

  const { monitor } = await signedInMonitor(preview);
  assert.equal((await monitor.refresh()).ok, true);

  const { document } = createFakeDocument();
  const view = createPortalView({ document });
  view.render({
    mediaState: monitor.getState(),
    networkState: { phase: "unavailable", connectivity: null },
    host: "192.168.8.1",
  });

  assert.equal(
    document.getElementById("portal-usb-state").textContent,
    "Unavailable",
  );
  assert.match(
    document.getElementById("portal-message").textContent,
    /not available on this firmware/i,
  );
  assert.ok(textOf(document.getElementById("portal-apps")).includes("Kodi"));
});

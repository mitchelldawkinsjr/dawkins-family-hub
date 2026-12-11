import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  PORTAL_ELEMENT_IDS,
  createPortalView,
} from "../../web/family/portal-view.js";
import { createMediaMonitor } from "../../web/family/portal.js";
import {
  USB_SECRET,
  createFakeApi,
  mediaFixture,
  unavailableMediaFixture,
} from "./helpers.js";
import { createFakeDocument, textOf, textsOf } from "./fake-dom.js";

const INDEX = new URL("../../web/family/index.html", import.meta.url);

async function stateFor(media, { network = null, signedIn = true } = {}) {
  const api = createFakeApi({ media });
  const monitor = createMediaMonitor({ api, isSignedIn: () => signedIn });
  await monitor.refresh();
  const networkState = network
    ? {
        phase: "ready",
        connectivity: network,
      }
    : { phase: signedIn ? "unavailable" : "signed_out" };
  return { mediaState: monitor.getState(), networkState };
}

test("the view refuses to mount without every declared element", () => {
  const { document } = createFakeDocument();
  document.getElementById = () => null;
  assert.throws(
    () => createPortalView({ document }),
    /Missing family portal element/,
  );
});

test("every view element id exists in the family page", async () => {
  const html = await readFile(INDEX, "utf8");
  for (const id of Object.values(PORTAL_ELEMENT_IDS)) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});

test("a signed-out portal renders all instructions and no live values", () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document, now: () => 1_000_000 });

  view.render({
    mediaState: {
      phase: "signed_out",
      media: null,
      error: null,
      lastUpdatedAt: null,
      stale: false,
      busy: false,
    },
    networkState: { phase: "signed_out", connectivity: null },
    host: "192.168.8.1",
  });

  assert.match(document.getElementById("portal-auth").textContent, /signed in/);
  assert.equal(document.getElementById("portal-usb-state").textContent, "Locked");
  assert.match(
    document.getElementById("portal-usb-summary").textContent,
    /Unlock the hub/,
  );
  assert.equal(document.getElementById("portal-smb-state").textContent, "—");
  assert.equal(document.getElementById("portal-dlna-state").textContent, "—");

  const apps = textOf(document.getElementById("portal-apps"));
  for (const label of ["Kodi", "Infuse", "Roku", "VLC"]) {
    assert.match(apps, new RegExp(`\\b${label}\\b`));
  }
  assert.match(apps, /DLNA/);
  assert.match(apps, /SMB/);

  const join = textOf(document.getElementById("portal-join-steps"));
  assert.match(join, /printed QR/i);
  assert.match(join, /family Wi-Fi/i);

  assert.match(
    document.getElementById("portal-sprouts-headline").textContent,
    /family Wi-Fi/i,
  );
  assert.match(
    textOf(document.getElementById("portal-sprouts-steps")),
    /never restarts|nothing here restarts/i,
  );
  assert.equal(document.getElementById("portal-message").hidden, true);
});

test("a ready reading renders USB storage, SMB and DLNA values", async () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document, now: () => 1_000_000 });
  const state = await stateFor(mediaFixture(), {
    network: { lan: "up", wan: "up", internet: "online" },
  });

  view.render({ ...state, host: "192.168.8.1" });

  assert.equal(document.getElementById("portal-usb-state").textContent, "Ready");
  assert.match(
    document.getElementById("portal-usb-summary").textContent,
    /1 volume/,
  );
  const usbRows = textsOf(document.getElementById("portal-usb-list").children);
  assert.equal(usbRows.length, 1);
  assert.match(usbRows[0], /Cinema/);
  assert.match(usbRows[0], /ext4/);
  assert.match(usbRows[0], /free of/);

  assert.equal(document.getElementById("portal-smb-state").textContent, "Available");
  assert.equal(
    document.getElementById("portal-smb-url").textContent,
    "smb://192.168.8.1/Cinema",
  );
  assert.equal(
    document.getElementById("portal-dlna-state").textContent,
    "Available",
  );
  assert.equal(
    document.getElementById("portal-dlna-name").textContent,
    "Beryl Cinema",
  );

  const apps = textOf(document.getElementById("portal-apps"));
  assert.match(apps, /smb:\/\/192\.168\.8\.1\/Cinema/);
  assert.match(apps, /Beryl Cinema/);
  assert.match(apps, /Roku Media Player/);

  assert.equal(document.getElementById("portal-lan").textContent, "Up");
  assert.equal(document.getElementById("portal-internet").textContent, "Online");
  assert.match(
    document.getElementById("portal-updated").textContent,
    /Live details updated/,
  );
});

test("unavailable media is explained without hiding the instructions", async () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document });
  const state = await stateFor(unavailableMediaFixture());

  view.render({ ...state, host: "192.168.8.1" });

  assert.equal(
    document.getElementById("portal-message").hidden,
    false,
  );
  assert.match(
    document.getElementById("portal-message").textContent,
    /not available on this firmware/i,
  );
  assert.equal(
    document.getElementById("portal-usb-state").textContent,
    "Unavailable",
  );
  assert.ok(textOf(document.getElementById("portal-apps")).includes("Kodi"));
});

test("a stale verification failure is surfaced without replacing the reading", async () => {
  const { document, elements } = createFakeDocument();
  const view = createPortalView({ document });

  view.render({
    mediaState: {
      phase: "ready",
      media: {
        available: true,
        observedAtMs: null,
        usb: {
          state: "ready",
          volumes: [
            {
              label: "Cinema",
              filesystem: "ext4",
              totalBytes: 10,
              freeBytes: 5,
              readOnly: false,
            },
          ],
        },
        cinema: {
          smb: { available: true, share: "Cinema" },
          dlna: { available: false, name: null },
        },
      },
      error: "invalid_response",
      lastUpdatedAt: 999_000,
      stale: true,
      busy: false,
    },
    networkState: { phase: "unavailable", connectivity: null },
    host: "192.168.8.1",
  });

  assert.match(
    elements.get("portal-message").textContent,
    /last verified reading/i,
  );
  assert.match(elements.get("portal-usb-summary").textContent, /last verified/i);
  assert.equal(elements.get("portal-usb-state").textContent, "Ready");
});

test("offline internet still reads as offline-ready for Little Sprouts", async () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document });
  const state = await stateFor(mediaFixture(), {
    network: { lan: "up", wan: "up", internet: "offline" },
  });

  view.render({ ...state, host: "192.168.8.1" });

  assert.equal(
    document.getElementById("portal-sprouts-headline").textContent,
    "Offline play is ready",
  );
  assert.match(
    document.getElementById("portal-sprouts-detail").textContent,
    /Internet is offline/,
  );
  assert.equal(document.getElementById("portal-internet").textContent, "Offline");
  assert.equal(document.getElementById("portal-lan").textContent, "Up");
});

test("a down LAN is not confused with an offline internet link", async () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document });
  const state = await stateFor(mediaFixture(), {
    network: { lan: "down", wan: "up", internet: "unknown" },
  });

  view.render({ ...state, host: "192.168.8.1" });

  assert.equal(
    document.getElementById("portal-sprouts-headline").textContent,
    "Family Wi-Fi is down",
  );
  assert.match(
    document.getElementById("portal-sprouts-detail").textContent,
    /LAN is down/,
  );
});

test("firmware fixtures never leak non-rendered fields into the DOM", async () => {
  const { document } = createFakeDocument();
  const view = createPortalView({ document });
  const state = await stateFor(mediaFixture(), {
    network: { lan: "up", wan: "up", internet: "online" },
  });

  view.render({ ...state, host: "192.168.8.1" });

  const snapshot = [
    ...Object.values(PORTAL_ELEMENT_IDS).map((id) =>
      textOf(document.getElementById(id)),
    ),
  ].join(" | ");
  assert.doesNotMatch(snapshot, new RegExp(USB_SECRET));
  assert.doesNotMatch(snapshot, /TOKEN-MUST-NOT-RENDER/);
  assert.doesNotMatch(snapshot, /mountPath/);
});

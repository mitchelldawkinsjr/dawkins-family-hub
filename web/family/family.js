/**
 * WS5 family portal wiring.
 *
 * This page is deliberately separate from the authenticated administrator
 * dashboard: it has no sign-in form, no credential reveal, no Wi-Fi QR payload,
 * no toggles and no mutations. It renders the Cinema (Kodi, Infuse, Roku, VLC)
 * and Little Sprouts instructions for everyone on the family Wi-Fi.
 *
 * Live USB storage and LAN/internet badges reuse the WS2 session/API client and
 * the WS3 network monitor. Both are session-gated: without a server-confirmed
 * session the page shows the instructions and a "locked" notice, and never
 * calls an operation.
 */

import { createApiClient } from "../api.js";
import { createNetworkMonitor } from "../network.js";
import { createMediaMonitor } from "./portal.js";
import { createPortalView } from "./portal-view.js";

const LIVE_POLL_MS = 15_000;

const api = createApiClient();
const mediaMonitor = createMediaMonitor({
  api,
  isSignedIn: () => signedIn,
});
const networkMonitor = createNetworkMonitor({
  api,
  isSignedIn: () => signedIn,
});
const view = createPortalView({ document });
const refreshButton = document.getElementById("portal-refresh");

let signedIn = false;
let pending = false;
let timer = null;

function pageHost() {
  try {
    return typeof location === "undefined" ? "" : location.hostname;
  } catch {
    return "";
  }
}

function render() {
  view.render({
    mediaState: mediaMonitor.getState(),
    networkState: networkMonitor.getState(),
    host: pageHost(),
  });
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function startTimer() {
  stopTimer();
  if (!signedIn) return;
  timer = setInterval(() => {
    if (document.hidden) return;
    void refreshLive();
  }, LIVE_POLL_MS);
}

function lock() {
  signedIn = false;
  stopTimer();
  mediaMonitor.reset();
  networkMonitor.reset();
  api.clearSession();
}

async function refreshLive() {
  if (!signedIn || pending) return;
  pending = true;
  try {
    const [media, network] = await Promise.all([
      mediaMonitor.refresh(),
      networkMonitor.refresh(),
    ]);
    if (
      (!media.ok && media.code === "authentication_required") ||
      (!network.ok && network.code === "authentication_required")
    ) {
      lock();
    }
  } catch {
    lock();
  } finally {
    pending = false;
  }
  render();
}

/** Re-check the server session, then read live details when it is confirmed. */
async function unlock() {
  if (pending) return;
  pending = true;
  try {
    await api.session();
    signedIn = true;
  } catch {
    lock();
  } finally {
    pending = false;
  }
  render();
  if (!signedIn) return;
  await refreshLive();
  if (signedIn) startTimer();
}

if (refreshButton) {
  refreshButton.addEventListener("click", () => {
    void unlock();
  });
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopTimer();
  } else {
    void unlock();
  }
});

window.addEventListener("pagehide", () => {
  stopTimer();
});

render();
void unlock();

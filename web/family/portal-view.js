/**
 * WS5 — DOM rendering for the family portal.
 *
 * DOM-only: it receives already-validated monitor states and writes text with
 * `textContent` / `createElement`. No firmware value is parsed as markup, no
 * network call happens here, and nothing is stored or logged. Element ids are
 * declared once so `web/family/index.html`, the tests, and the renderer stay in
 * sync.
 */

import {
  buildCinemaInstructions,
  buildJoinGuidance,
  buildServerDetails,
  buildSproutsGuidance,
} from "./portal.js";
import {
  formatBytes,
  formatRelative,
  statusLabel,
  statusTone,
} from "../network.js";

export const PORTAL_ELEMENT_IDS = Object.freeze({
  auth: "portal-auth",
  message: "portal-message",
  updated: "portal-updated",
  refresh: "portal-refresh",
  lanBadge: "portal-lan",
  wanBadge: "portal-wan",
  internetBadge: "portal-internet",
  usbState: "portal-usb-state",
  usbSummary: "portal-usb-summary",
  usbList: "portal-usb-list",
  smbState: "portal-smb-state",
  smbUrl: "portal-smb-url",
  dlnaState: "portal-dlna-state",
  dlnaName: "portal-dlna-name",
  apps: "portal-apps",
  sproutsHeadline: "portal-sprouts-headline",
  sproutsDetail: "portal-sprouts-detail",
  sproutsSteps: "portal-sprouts-steps",
  joinSteps: "portal-join-steps",
});

const EMPTY = "—";

function setBadge(node, label, tone) {
  node.textContent = label;
  node.className = `badge badge-${tone}`;
}

function setNetworkBadge(node, state) {
  if (state === null || state === undefined) {
    setBadge(node, EMPTY, "muted");
    return;
  }
  setBadge(node, statusLabel(state), statusTone(state));
}

function portalMessage(mediaState, networkState) {
  const mediaError = mediaState?.error ?? null;
  if (mediaError === "invalid_response") {
    return mediaState.stale
      ? "The latest storage reading could not be verified; showing the last verified reading."
      : "The hub returned storage details that could not be verified, so they were not shown.";
  }
  if (mediaError === "unavailable") {
    return mediaState.stale
      ? "Live storage details are unavailable right now; showing the last verified reading."
      : "Live storage details are not available on this firmware. The instructions below still work.";
  }
  if (mediaError === "network_error") {
    return mediaState.stale
      ? "Live storage details are temporarily unavailable; showing the last verified reading."
      : "Live storage details are temporarily unavailable. The instructions below still work.";
  }
  if (mediaState?.media && mediaState.media.available === false) {
    return "Live Cinema storage status is not available on this firmware. The Cinema and Little Sprouts instructions still work.";
  }
  if (networkState?.phase === "unavailable") {
    return "Network status is unavailable. Cinema and Little Sprouts instructions still work on the family Wi-Fi.";
  }
  return "";
}

function authLine(mediaState, networkState) {
  if (mediaState?.phase === "signed_out" || networkState?.phase === "signed_out") {
    return "Live USB storage and network badges are hidden until this device is signed in to the hub. The Cinema and Little Sprouts instructions below work now.";
  }
  if (mediaState?.phase === "loading") {
    return "Checking live Cinema storage…";
  }
  return "Live details come from this router over the family LAN. Nothing is uploaded.";
}

function volumeLine(volume) {
  const parts = [
    volume.label,
    volume.filesystem === "unknown"
      ? "filesystem not reported"
      : volume.filesystem,
    `${formatBytes(volume.freeBytes)} free of ${formatBytes(volume.totalBytes)}`,
  ];
  if (volume.readOnly) parts.push("read-only");
  return parts.join(" · ");
}

export function createPortalView({
  document,
  now = () => Date.now(),
} = {}) {
  if (
    !document ||
    typeof document.getElementById !== "function" ||
    typeof document.createElement !== "function"
  ) {
    throw new TypeError(
      "A document with getElementById/createElement is required",
    );
  }

  const el = {};
  for (const [key, id] of Object.entries(PORTAL_ELEMENT_IDS)) {
    const node = document.getElementById(id);
    if (!node) {
      throw new Error(`Missing family portal element: #${id}`);
    }
    el[key] = node;
  }

  function cell(tagName, text, className) {
    const node = document.createElement(tagName);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function renderJoin() {
    const guidance = buildJoinGuidance();
    el.joinSteps.replaceChildren(
      ...guidance.steps.map((step) => cell("li", step)),
    );
  }

  function renderUsb(mediaState) {
    const media = mediaState?.media ?? null;
    const locked = mediaState?.phase === "signed_out";

    if (locked) {
      setBadge(el.usbState, "Locked", "muted");
      el.usbSummary.textContent =
        "Unlock the hub on this device to see live USB storage.";
      el.usbList.replaceChildren();
      return;
    }

    if (!media) {
      setBadge(
        el.usbState,
        mediaState?.error === "invalid_response" ? "Unverified" : "Unavailable",
        "muted",
      );
      el.usbSummary.textContent =
        mediaState?.phase === "loading"
          ? "Checking USB storage…"
          : "USB storage is not reported by this firmware.";
      el.usbList.replaceChildren();
      return;
    }

    if (!media.available) {
      setBadge(el.usbState, "Unavailable", "muted");
      el.usbSummary.textContent =
        "Media status is not available on this firmware. The instructions below still work.";
      el.usbList.replaceChildren();
      return;
    }

    if (media.usb.state === "empty") {
      setBadge(el.usbState, "No drive", "muted");
      el.usbSummary.textContent = "No USB storage is attached right now.";
      el.usbList.replaceChildren();
      return;
    }

    if (media.usb.state !== "ready") {
      setBadge(el.usbState, "Unavailable", "muted");
      el.usbSummary.textContent = "USB storage is not available right now.";
      el.usbList.replaceChildren();
      return;
    }

    setBadge(el.usbState, "Ready", "good");
    const free = media.usb.volumes.reduce(
      (total, volume) => total + volume.freeBytes,
      0,
    );
    const size = media.usb.volumes.reduce(
      (total, volume) => total + volume.totalBytes,
      0,
    );
    const count = media.usb.volumes.length;
    el.usbSummary.textContent =
      mediaState.stale
        ? "Showing the last verified USB reading."
        : `${count} ${count === 1 ? "volume" : "volumes"} · ${formatBytes(
            free,
          )} free of ${formatBytes(size)}`;
    el.usbList.replaceChildren(
      ...media.usb.volumes.map((volume) =>
        cell("li", volumeLine(volume), "portal-row"),
      ),
    );
  }

  function renderCinema(mediaState) {
    const media = mediaState?.media ?? null;
    const locked = mediaState?.phase === "signed_out";

    if (locked) {
      setBadge(el.smbState, EMPTY, "muted");
      el.smbUrl.textContent = "Unlock the hub to view the share.";
      setBadge(el.dlnaState, EMPTY, "muted");
      el.dlnaName.textContent = "Unlock the hub to view the server.";
      return;
    }

    if (!media || !media.available) {
      setBadge(el.smbState, "Not reported", "muted");
      el.smbUrl.textContent =
        "Ask the owner for the Cinema share, or use the hub dashboard.";
      setBadge(el.dlnaState, "Not reported", "muted");
      el.dlnaName.textContent =
        "Ask the owner whether the DLNA server is enabled.";
      return;
    }

    const details = buildServerDetails({ media, host: el.host });
    if (details.smbAvailable) {
      setBadge(el.smbState, "Available", "good");
      el.smbUrl.textContent =
        details.smbUrl ?? details.share ?? "Ask the owner for the share name.";
    } else {
      setBadge(el.smbState, "Not reported", "muted");
      el.smbUrl.textContent = "Use DLNA below, or ask the owner.";
    }

    if (details.dlnaAvailable) {
      setBadge(el.dlnaState, "Available", "good");
      el.dlnaName.textContent = details.dlnaName;
    } else {
      setBadge(el.dlnaState, "Not reported", "muted");
      el.dlnaName.textContent = "Use SMB above, or ask the owner.";
    }
  }

  function renderApps(mediaState) {
    const media = mediaState?.media ?? null;
    const details = buildServerDetails({ media, host: el.host });
    const apps = buildCinemaInstructions(details);
    el.apps.replaceChildren(
      ...apps.map((app) => {
        const article = document.createElement("article");
        article.className = "app-card";
        article.append(
          cell("h3", app.label, "app-title"),
          cell("p", app.transport, "app-transport"),
        );
        const list = document.createElement("ol");
        list.className = "step-list";
        list.append(...app.steps.map((step) => cell("li", step)));
        article.append(list);
        if (app.note) article.append(cell("p", app.note, "hint"));
        return article;
      }),
    );
  }

  function renderSprouts(networkState) {
    const connectivity = networkState?.connectivity ?? null;
    const guidance = buildSproutsGuidance(connectivity);
    el.sproutsHeadline.textContent = guidance.headline;
    el.sproutsHeadline.className = `portal-headline tone-${guidance.tone}`;
    el.sproutsDetail.textContent = guidance.detail;
    el.sproutsSteps.replaceChildren(
      ...guidance.steps.map((step) => cell("li", step)),
    );
  }

  /**
   * @param {{mediaState?: object, networkState?: object, host?: string|null}} state
   */
  function render(state) {
    const safe = state ?? {};
    const mediaState = safe.mediaState ?? { phase: "signed_out" };
    const networkState = safe.networkState ?? { phase: "signed_out" };
    el.host = typeof safe.host === "string" ? safe.host : "";

    const connectivity = networkState.connectivity ?? null;
    setNetworkBadge(el.lanBadge, connectivity?.lan);
    setNetworkBadge(el.wanBadge, connectivity?.wan);
    setNetworkBadge(el.internetBadge, connectivity?.internet);

    el.auth.textContent = authLine(mediaState, networkState);

    renderJoin();
    renderUsb(mediaState);
    renderCinema(mediaState);
    renderApps(mediaState);
    renderSprouts(networkState);

    const message = portalMessage(mediaState, networkState);
    el.message.hidden = message === "";
    el.message.textContent = message;
    el.message.className = message ? "message is-error" : "message";

    el.updated.textContent = mediaState.lastUpdatedAt
      ? `Live details updated ${formatRelative(mediaState.lastUpdatedAt, now())}`
      : "";
    el.refresh.disabled = mediaState.busy === true;
  }

  return { render };
}

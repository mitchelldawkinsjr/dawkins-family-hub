/**
 * WS4 — DOM rendering for the remote-access and AdGuard Home cards.
 *
 * DOM-only: it receives an already-validated monitor state and writes text with
 * `textContent` / `createElement`. No firmware value is parsed as markup, no
 * network call happens here, and nothing is stored or logged. Element ids are
 * declared once so `web/index.html`, the tests, and the renderer stay in sync.
 */

import { formatRelative } from "./network.js";

export const SERVICE_ELEMENT_IDS = Object.freeze({
  wireguardState: "wireguard-state",
  wireguardInterface: "wireguard-interface",
  wireguardPeers: "wireguard-peers",
  wireguardDetail: "wireguard-detail",
  wireguardToggle: "wireguard-toggle",
  wireguardMessage: "wireguard-message",
  adguardState: "adguard-state",
  adguardQueries: "adguard-queries",
  adguardBlocked: "adguard-blocked",
  adguardDetail: "adguard-detail",
  adguardToggle: "adguard-toggle",
  adguardMessage: "adguard-message",
  tailscaleState: "tailscale-state",
  tailscaleIp: "tailscale-ip",
  tailscaleExit: "tailscale-exit",
  tailscaleExitApply: "tailscale-exit-apply",
  tailscaleExitClear: "tailscale-exit-clear",
  tailscaleDetail: "tailscale-detail",
  tailscaleMessage: "tailscale-message",
  conflicts: "remote-conflicts",
  conflictSummary: "remote-conflict-summary",
  servicesUpdated: "services-updated",
});

const EMPTY = "—";

const ACTION_MESSAGES = Object.freeze({
  conflict: "Turn off the other remote-access service first.",
  unknown_node:
    "That exit node is no longer available. Refresh and choose again.",
  not_authenticated: "Sign in to Tailscale on the router first.",
  not_running: "AdGuard Home is not running.",
  unavailable: "This feature is not available on this firmware.",
  confirmation_failed:
    "The hub could not confirm the change. Refresh before trying again.",
  session_stale: "Your session is out of date. Sign in again.",
  action_failed: "The change did not go through.",
  authentication_required: "Sign in to continue.",
});

function formatCount(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return EMPTY;
  }
  return String(Math.floor(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function setBadge(node, label, tone) {
  node.textContent = label;
  node.className = `badge badge-${tone}`;
}

function showMessage(node, text) {
  node.hidden = text === "";
  node.textContent = text;
  node.className = text ? "message is-error" : "message";
}

function serviceError(state, service) {
  if (state.actionError && state.actionTarget === service) {
    return ACTION_MESSAGES[state.actionError] ?? ACTION_MESSAGES.action_failed;
  }
  const error = state.errors ? state.errors[service] : null;
  const hasReading = Boolean(state[service]);
  if (error === "unavailable") {
    return "Not available on this firmware.";
  }
  if (error === "network_error") {
    return hasReading
      ? "Showing the last known reading; the latest refresh failed."
      : "Temporarily unavailable.";
  }
  if (error === "invalid_response") {
    return hasReading
      ? "The latest reading could not be verified; showing the last known reading."
      : "The hub returned data that could not be verified, so it was not shown.";
  }
  if (state.stale && hasReading) {
    return "Showing the last known reading; the latest refresh failed.";
  }
  return "";
}

export function createServiceView({ document, now = () => Date.now() } = {}) {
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
  for (const [key, id] of Object.entries(SERVICE_ELEMENT_IDS)) {
    const node = document.getElementById(id);
    if (!node) {
      throw new Error(`Missing service view element: #${id}`);
    }
    el[key] = node;
  }

  let renderedNodeSignature = null;
  let renderedExitKey = "";

  function renderWireguard(state) {
    const status = state.wireguard;
    const available = Boolean(status) && status.available === true;
    if (!available) {
      setBadge(el.wireguardState, "Unavailable", "muted");
    } else if (status.enabled) {
      setBadge(el.wireguardState, "On", "good");
    } else {
      setBadge(el.wireguardState, "Off", "muted");
    }

    el.wireguardInterface.textContent = available
      ? status.interface ?? EMPTY
      : EMPTY;
    el.wireguardPeers.textContent = available
      ? `${status.peerCount} ${status.peerCount === 1 ? "peer" : "peers"}`
      : EMPTY;
    el.wireguardDetail.textContent = !available
      ? ""
      : status.enabled
        ? "Remote access is on. Family LAN traffic stays local."
        : "Remote access is off.";

    el.wireguardToggle.textContent = status?.enabled ? "Turn off" : "Turn on";
    el.wireguardToggle.disabled =
      !available || status.manageable !== true || state.busy === true;
    showMessage(el.wireguardMessage, serviceError(state, "wireguard"));
  }

  function renderAdguard(state) {
    const status = state.adguard;
    const available = Boolean(status) && status.available === true;
    if (!available) {
      setBadge(el.adguardState, "Unavailable", "muted");
    } else if (!status.running) {
      setBadge(el.adguardState, "Stopped", "muted");
    } else if (status.protectionEnabled) {
      setBadge(el.adguardState, "Filtering", "good");
    } else {
      setBadge(el.adguardState, "Filtering off", "muted");
    }

    el.adguardQueries.textContent =
      available && status.totalQueries !== null
        ? `${formatCount(status.totalQueries)} queries`
        : EMPTY;
    if (
      available &&
      status.blockedQueries !== null &&
      status.totalQueries !== null &&
      status.totalQueries > 0
    ) {
      const percent = Math.round(
        (status.blockedQueries / status.totalQueries) * 100,
      );
      el.adguardBlocked.textContent = `${formatCount(status.blockedQueries)} (${percent}%)`;
    } else {
      el.adguardBlocked.textContent = EMPTY;
    }

    el.adguardDetail.textContent = !available
      ? ""
      : status.running
        ? "Only DNS filtering changes here. The DNS listener stays up so family devices keep resolving names."
        : "AdGuard Home is stopped; filtering cannot be toggled from this page.";

    el.adguardToggle.textContent = status?.protectionEnabled
      ? "Turn filtering off"
      : "Turn filtering on";
    el.adguardToggle.disabled =
      !available ||
      status.running !== true ||
      status.manageable !== true ||
      state.busy === true;
    showMessage(el.adguardMessage, serviceError(state, "adguard"));
  }

  function renderExitOptions(state) {
    const status = state.tailscale;
    const authenticated =
      Boolean(status) && status.available === true && status.authenticated;
    const nodes =
      Boolean(status) && status.available === true && status.authenticated
        ? status.exitNodes
        : [];

    const signature = nodes
      .map((node) => `${node.key}:${node.name}`)
      .join("|");
    if (signature !== renderedNodeSignature) {
      const options = [];
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "No exit node";
      options.push(none);
      for (const node of nodes) {
        const option = document.createElement("option");
        option.value = node.key;
        option.textContent = node.name;
        options.push(option);
      }
      el.tailscaleExit.replaceChildren(...options);
      renderedNodeSignature = signature;
      renderedExitKey = status?.exitNode?.key ?? "";
      el.tailscaleExit.value = renderedExitKey;
    } else {
      const currentKey = status?.exitNode?.key ?? "";
      if (currentKey !== renderedExitKey) {
        renderedExitKey = currentKey;
        el.tailscaleExit.value = currentKey;
      }
    }

    el.tailscaleExit.disabled =
      !authenticated || nodes.length === 0 || state.busy === true;
    el.tailscaleExitApply.disabled =
      !authenticated || nodes.length === 0 || state.busy === true;
    el.tailscaleExitClear.disabled =
      !authenticated || !status?.exitNode || state.busy === true;
  }

  function renderTailscale(state) {
    const status = state.tailscale;
    const available = Boolean(status) && status.available === true;
    if (!available) {
      setBadge(el.tailscaleState, "Unavailable", "muted");
    } else if (status.state === "authenticated") {
      setBadge(el.tailscaleState, "Signed in", "good");
    } else if (status.state === "needs_login") {
      setBadge(el.tailscaleState, "Needs sign-in", "muted");
    } else {
      setBadge(el.tailscaleState, "Off", "muted");
    }

    el.tailscaleIp.textContent =
      available && status.authenticated ? status.ipv4 : EMPTY;

    if (!available) {
      el.tailscaleDetail.textContent = "";
    } else if (status.state === "authenticated") {
      el.tailscaleDetail.textContent = status.exitNode
        ? `Internet traffic uses the exit node “${status.exitNode.name}”. Family LAN traffic stays local.`
        : "Connected to your tailnet. Remote access is not enabled by this page.";
    } else if (status.state === "needs_login") {
      el.tailscaleDetail.textContent =
        "Open Tailscale on the router to sign in. This page never shows auth links or tokens.";
    } else {
      el.tailscaleDetail.textContent = "Tailscale is stopped.";
    }

    renderExitOptions(state);
    showMessage(el.tailscaleMessage, serviceError(state, "tailscale"));
  }

  function renderConflicts(state) {
    const conflicts = Array.isArray(state.conflicts) ? state.conflicts : [];
    el.conflicts.replaceChildren();
    for (const conflict of conflicts) {
      const item = document.createElement("li");
      item.className = `conflict-row is-${conflict.severity}`;
      const title = document.createElement("strong");
      title.textContent = conflict.title;
      const detail = document.createElement("span");
      detail.textContent = conflict.detail;
      item.append(title, detail);
      el.conflicts.append(item);
    }
    el.conflictSummary.textContent =
      conflicts.length === 0
        ? "No remote-access conflicts detected."
        : `${conflicts.length} safety ${
            conflicts.length === 1 ? "notice" : "notices"
          }`;
  }

  function render(state) {
    const safe = state ?? {};
    renderWireguard(safe);
    renderAdguard(safe);
    renderTailscale(safe);
    renderConflicts(safe);
    el.servicesUpdated.textContent = safe.lastUpdatedAt
      ? `Updated ${formatRelative(safe.lastUpdatedAt, now())}`
      : "";
  }

  return { render };
}

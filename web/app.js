/**
 * Browser wiring for the dashboard (WS2 + WS3).
 *
 * This file touches the DOM only. Every security decision (session checks,
 * credential validation, QR authorization, secret clearing) lives in
 * `dashboard.js` and is covered by tests. Secrets are written with
 * `textContent`; the QR SVG is generated locally from numeric module data.
 * Network reads are delegated to `network.js` and rendered by `network-view.js`.
 */

import { createApiClient } from "./api.js";
import { createDashboard } from "./dashboard.js";
import { createNetworkMonitor } from "./network.js";
import { createNetworkView } from "./network-view.js";
import { createServiceMonitor } from "./services.js";
import { createServiceView } from "./services-view.js";
import { qrToSvg } from "./wifi-qr.js";

const SECRET_VISIBLE_MS = 60_000;
const NETWORK_POLL_MS = 5_000;
const SERVICE_POLL_MS = 15_000;

const MESSAGES = Object.freeze({
  authentication_required: {
    text: "Sign in to continue.",
    error: true,
  },
  invalid_credentials: {
    text: "That username or password is not correct.",
    error: true,
  },
  auth_not_configured: {
    text: "Administrator credentials are not configured on this hub.",
    error: true,
  },
  too_many_attempts: {
    text: "Too many attempts. Wait a minute and try again.",
    error: true,
  },
  network_error: {
    text: "Could not reach the hub. Check that you are on the family Wi-Fi.",
    error: true,
  },
  session_expired: {
    text: "Your session ended. Sign in again.",
    error: true,
  },
  session_stale: {
    text: "Your session is out of date. Sign in again.",
    error: true,
  },
  sign_in_failed: {
    text: "Sign-in failed. Try again.",
    error: true,
  },
  status_unavailable: {
    text: "Router status is temporarily unavailable.",
    error: true,
  },
  credential_unavailable: {
    text: "This firmware does not expose the stored Wi-Fi password. Enter it below to create the QR code.",
    error: false,
  },
  invalid_credential: {
    text: "The hub returned a credential that did not match the live Wi-Fi network, so it was not shown.",
    error: true,
  },
  invalid_password: {
    text: "Enter a valid Wi-Fi password (8-63 characters for WPA, or 64 hexadecimal digits).",
    error: true,
  },
  wifi_unavailable: {
    text: "Wi-Fi status is unavailable, so a QR code cannot be built.",
    error: true,
  },
  qr_failed: {
    text: "The QR code could not be generated.",
    error: true,
  },
  credential_required: {
    text: "Reveal or enter the Wi-Fi password first.",
    error: false,
  },
});

const byId = (id) => document.getElementById(id);

const elements = {
  loginView: byId("login-view"),
  loginForm: byId("login-form"),
  loginUsername: byId("login-username"),
  loginPassword: byId("login-password"),
  loginSubmit: byId("login-submit"),
  loginMessage: byId("login-message"),
  dashboardView: byId("dashboard-view"),
  dashboardHeading: byId("dashboard-heading"),
  sessionBox: byId("session-box"),
  sessionUser: byId("session-user"),
  signOut: byId("sign-out"),
  routerModel: byId("router-model"),
  routerVersion: byId("router-version"),
  routerHostname: byId("router-hostname"),
  routerUptime: byId("router-uptime"),
  routerBadge: byId("router-badge"),
  routerHint: byId("router-hint"),
  wifiSsid: byId("wifi-ssid"),
  wifiState: byId("wifi-state"),
  wifiClients: byId("wifi-clients"),
  security: byId("wifi-security"),
  hidden: byId("wifi-hidden"),
  reveal: byId("reveal"),
  hideSecret: byId("hide-secret"),
  manualDetails: byId("manual-details"),
  manualForm: byId("manual-form"),
  manualPassword: byId("manual-password"),
  manualSubmit: byId("manual-submit"),
  shareMessage: byId("share-message"),
  secretPanel: byId("secret-panel"),
  secretSsid: byId("secret-ssid"),
  secretValue: byId("secret-value"),
  qrOutput: byId("qr-output"),
  printQr: byId("print-qr"),
  networkRefresh: byId("network-refresh"),
  wireguardToggle: byId("wireguard-toggle"),
  adguardToggle: byId("adguard-toggle"),
  tailscaleExitSelect: byId("tailscale-exit"),
  tailscaleExitApply: byId("tailscale-exit-apply"),
  tailscaleExitClear: byId("tailscale-exit-clear"),
};

const api = createApiClient();
const dashboard = createDashboard({ api });
const networkMonitor = createNetworkMonitor({
  api,
  isSignedIn: () => dashboard.getState().phase === "ready",
});
const networkView = createNetworkView({ document });
const serviceMonitor = createServiceMonitor({
  api,
  isSignedIn: () => dashboard.getState().phase === "ready",
});
const serviceView = createServiceView({ document });
let hideTimer = null;
let networkTimer = null;
let networkPolling = false;
let serviceTimer = null;
let servicePolling = false;
let pending = false;

function messageFor(code) {
  return (
    MESSAGES[code] ?? {
      text: "Something went wrong. Try again.",
      error: true,
    }
  );
}

function showMessage(element, code) {
  if (!code) {
    element.hidden = true;
    element.textContent = "";
    element.classList.remove("is-error");
    return;
  }
  const message = messageFor(code);
  element.hidden = false;
  element.textContent = message.text;
  element.classList.toggle("is-error", message.error);
}

function showText(element, text) {
  element.hidden = text === "";
  element.textContent = text;
  element.classList.add("is-error");
}

function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function stopHideTimer() {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function startHideTimer() {
  stopHideTimer();
  hideTimer = setTimeout(() => {
    hideTimer = null;
    dashboard.clearSecret();
    render();
  }, SECRET_VISIBLE_MS);
}

function stopNetworkTimer() {
  if (networkTimer !== null) {
    clearInterval(networkTimer);
    networkTimer = null;
  }
}

async function pollNetwork() {
  if (networkPolling) return;
  if (dashboard.getState().phase !== "ready") {
    stopNetworkTimer();
    return;
  }

  networkPolling = true;
  let result;
  try {
    result = await networkMonitor.refresh();
  } catch {
    result = { ok: false, code: "network_error" };
  } finally {
    networkPolling = false;
  }

  if (dashboard.getState().phase !== "ready") {
    stopNetworkTimer();
    render();
    return;
  }

  render();

  if (!result.ok && result.code === "authentication_required") {
    // The network read found the session gone. Let the dashboard confirm and
    // clear its own state, then show the sign-in card.
    stopNetworkTimer();
    await dashboard.resume();
    render();
  }
}

function startNetworkPolling() {
  stopNetworkTimer();
  if (dashboard.getState().phase !== "ready") return;
  void pollNetwork();
  networkTimer = setInterval(() => {
    if (document.hidden) return;
    void pollNetwork();
  }, NETWORK_POLL_MS);
}

function stopServiceTimer() {
  if (serviceTimer !== null) {
    clearInterval(serviceTimer);
    serviceTimer = null;
  }
}

async function pollServices() {
  if (servicePolling) return;
  if (dashboard.getState().phase !== "ready") {
    stopServiceTimer();
    return;
  }

  servicePolling = true;
  let result;
  try {
    result = await serviceMonitor.refresh();
  } catch {
    result = { ok: false, code: "network_error" };
  } finally {
    servicePolling = false;
  }

  if (dashboard.getState().phase !== "ready") {
    stopServiceTimer();
    render();
    return;
  }

  render();

  if (!result.ok && result.code === "authentication_required") {
    stopServiceTimer();
    await dashboard.resume();
    render();
  }
}

function startServicePolling() {
  stopServiceTimer();
  if (dashboard.getState().phase !== "ready") return;
  void pollServices();
  serviceTimer = setInterval(() => {
    if (document.hidden) return;
    void pollServices();
  }, SERVICE_POLL_MS);
}

async function runServiceAction(action) {
  if (pending) return;
  if (dashboard.getState().phase !== "ready") return;
  pending = true;
  const promise = action();
  render();
  let result;
  try {
    result = await promise;
  } catch {
    result = { ok: false, code: "action_failed" };
  } finally {
    pending = false;
  }
  if (!result.ok && result.code === "authentication_required") {
    stopServiceTimer();
    await dashboard.resume();
  }
  render();
}

function render() {
  const state = dashboard.getState();
  const signedIn = state.phase === "ready";

  if (!signedIn) networkMonitor.reset();
  networkView.render(networkMonitor.getState());
  if (!signedIn) serviceMonitor.reset();
  serviceView.render(serviceMonitor.getState());

  elements.loginView.hidden = signedIn;
  elements.dashboardView.hidden = !signedIn;
  elements.sessionBox.hidden = !signedIn;
  elements.sessionUser.textContent = signedIn ? state.user : "";
  elements.loginSubmit.disabled = pending || state.busy;
  showMessage(
    elements.loginMessage,
    signedIn ? null : state.error,
  );

  if (!signedIn) {
    showMessage(elements.shareMessage, null);
    elements.secretPanel.hidden = true;
    elements.secretValue.textContent = "";
    elements.qrOutput.replaceChildren();
    elements.hideSecret.hidden = true;
    return;
  }

  const firmware = state.firmware;
  elements.routerModel.textContent = firmware?.model ?? "—";
  elements.routerVersion.textContent = firmware?.version ?? "—";
  elements.routerHostname.textContent = firmware?.hostname ?? "—";
  elements.routerUptime.textContent = formatUptime(firmware?.uptimeSeconds);
  elements.routerBadge.hidden = firmware?.source !== "mock";
  elements.routerHint.hidden = firmware?.source !== "mock";

  elements.wifiSsid.textContent = state.wifi?.ssid ?? "Unavailable";
  elements.wifiState.textContent = state.wifi
    ? state.wifi.enabled
      ? "On"
      : "Off"
    : "—";
  elements.wifiClients.textContent =
    state.wifi && Number.isInteger(state.wifi.clients)
      ? `${state.wifi.clients} ${
          state.wifi.clients === 1 ? "client" : "clients"
        } connected`
      : "";

  if (elements.security.value !== state.security) {
    elements.security.value = state.security;
  }
  elements.hidden.checked = state.hidden;

  const canShare = Boolean(state.wifi?.ssid);
  elements.reveal.disabled = pending || !canShare;
  elements.manualSubmit.disabled = pending || !canShare;

  const credential = state.credential;
  elements.secretPanel.hidden = !credential;
  elements.hideSecret.hidden = !credential;
  if (credential) {
    elements.secretValue.textContent = credential.password;
    elements.secretSsid.textContent = state.wifi?.ssid ?? "";
    if (state.qr) {
      elements.qrOutput.innerHTML = qrToSvg(state.qr.matrix);
    } else {
      elements.qrOutput.replaceChildren();
    }
  } else {
    elements.secretValue.textContent = "";
    elements.secretSsid.textContent = "";
    elements.qrOutput.replaceChildren();
  }

  showMessage(elements.shareMessage, state.error);
}

async function refreshAfterAuth() {
  await dashboard.refresh();
  render();
  if (dashboard.getState().phase === "ready") {
    elements.dashboardHeading.focus();
    startNetworkPolling();
    startServicePolling();
  }
}

elements.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pending) return;
  const username = elements.loginUsername.value.trim();
  const password = elements.loginPassword.value;
  elements.loginPassword.value = "";
  if (username === "" || password === "") {
    showText(elements.loginMessage, "Enter your username and password.");
    elements.loginUsername.focus();
    return;
  }

  pending = true;
  render();
  const result = await dashboard.signIn(username, password);
  pending = false;
  if (result.ok) {
    await refreshAfterAuth();
  } else {
    render();
    elements.loginUsername.focus();
  }
});

elements.signOut.addEventListener("click", async () => {
  stopHideTimer();
  stopNetworkTimer();
  stopServiceTimer();
  pending = true;
  await dashboard.signOut();
  networkMonitor.reset();
  serviceMonitor.reset();
  pending = false;
  render();
  elements.loginUsername.focus();
});

elements.networkRefresh.addEventListener("click", () => {
  void pollNetwork();
});

elements.wireguardToggle.addEventListener("click", () => {
  void runServiceAction(() => serviceMonitor.toggleWireguard());
});

elements.adguardToggle.addEventListener("click", () => {
  void runServiceAction(() => serviceMonitor.toggleAdguard());
});

elements.tailscaleExitApply.addEventListener("click", () => {
  const key = elements.tailscaleExitSelect.value;
  void runServiceAction(() =>
    key === ""
      ? serviceMonitor.clearExitNode()
      : serviceMonitor.selectExitNode(key),
  );
});

elements.tailscaleExitClear.addEventListener("click", () => {
  void runServiceAction(() => serviceMonitor.clearExitNode());
});

elements.reveal.addEventListener("click", async () => {
  if (pending) return;
  pending = true;
  render();
  const result = await dashboard.revealStoredCredential();
  if (result.ok) {
    await dashboard.generateQr();
    startHideTimer();
  } else if (
    result.code === "credential_unavailable" ||
    result.code === "invalid_credential"
  ) {
    elements.manualDetails.open = true;
  }
  pending = false;
  render();
  if (result.ok) elements.secretPanel.focus();
});

elements.manualForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pending) return;
  const password = elements.manualPassword.value;
  elements.manualPassword.value = "";
  if (
    password === "" &&
    dashboard.getState().security !== "nopass"
  ) {
    showText(elements.shareMessage, MESSAGES.invalid_password.text);
    return;
  }
  pending = true;
  render();
  const result = dashboard.useManualCredential(password);
  if (result.ok) {
    await dashboard.generateQr();
    elements.manualDetails.open = false;
    startHideTimer();
  }
  pending = false;
  render();
  if (result.ok) elements.secretPanel.focus();
});

elements.security.addEventListener("change", () => {
  stopHideTimer();
  dashboard.setSecurity(elements.security.value);
  render();
});

elements.hidden.addEventListener("change", () => {
  stopHideTimer();
  dashboard.setHidden(elements.hidden.checked);
  render();
});

elements.hideSecret.addEventListener("click", () => {
  stopHideTimer();
  dashboard.clearSecret();
  render();
  elements.reveal.focus();
});

elements.printQr.addEventListener("click", () => {
  window.print();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopHideTimer();
    stopNetworkTimer();
    stopServiceTimer();
    dashboard.clearSecret();
    render();
  } else if (dashboard.getState().phase === "ready") {
    startNetworkPolling();
    startServicePolling();
  }
});

window.addEventListener("pagehide", () => {
  stopHideTimer();
  stopNetworkTimer();
  stopServiceTimer();
  dashboard.clearSecret();
});

render();
dashboard.resume().then(() => {
  render();
  if (dashboard.getState().phase === "ready") {
    startNetworkPolling();
    startServicePolling();
  }
});

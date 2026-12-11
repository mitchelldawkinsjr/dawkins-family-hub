/**
 * WS3 — DOM rendering for the network and traffic cards.
 *
 * DOM-only: it receives an already-validated monitor state and writes text with
 * `textContent` / `createElement`. No data value is parsed as markup, no
 * network call happens here, and nothing is stored or logged. All element ids
 * are declared once so `web/index.html`, the tests, and the renderer stay in
 * sync.
 */

import {
  deriveConnectivity,
  formatBytes,
  formatDuration,
  formatLatency,
  formatRate,
  formatRelative,
  formatSignal,
  statusLabel,
  statusTone,
} from "./network.js";

export const NETWORK_ELEMENT_IDS = Object.freeze({
  headline: "network-headline",
  detail: "network-detail",
  lanBadge: "lan-state",
  wanBadge: "wan-state",
  internetBadge: "internet-state",
  lanAddress: "lan-address",
  dhcpState: "dhcp-state",
  wanAddress: "wan-address",
  wanProtocol: "wan-protocol",
  uptime: "network-uptime",
  wanUptime: "wan-uptime",
  latency: "internet-latency",
  clientSummary: "client-summary",
  clientList: "client-list",
  trafficBody: "traffic-body",
  trafficMessage: "traffic-message",
  updated: "network-updated",
  refresh: "network-refresh",
  message: "network-message",
});

const EMPTY = "—";

function setBadge(node, state) {
  node.textContent = statusLabel(state);
  node.className = `badge badge-${statusTone(state)}`;
}

function clientMeta(client) {
  const parts = [client.ipv4];
  if (client.band) parts.push(client.band);
  if (typeof client.signalDbm === "number") {
    parts.push(formatSignal(client.signalDbm));
  }
  if (typeof client.leaseSeconds === "number") {
    parts.push(`lease ${formatDuration(client.leaseSeconds)}`);
  }
  if (client.interface === "wlan") parts.push("Wi-Fi");
  if (client.interface === "lan") parts.push("Wired");
  return parts.join(" · ");
}

function networkErrorMessage(state) {
  if (state.phase === "unavailable" && state.error === "unavailable") {
    return "Network details are not available on this firmware.";
  }
  if (state.error === "network_error") {
    return "Network details are temporarily unavailable.";
  }
  if (state.error === "invalid_response") {
    return "The hub returned network data that could not be verified, so it was not shown.";
  }
  if (state.stale) {
    return "Showing the last known reading; the latest refresh failed.";
  }
  return "";
}

function trafficMessage(state, now) {
  if (state.trafficError === "unavailable") {
    return "Traffic counters are not available on this firmware.";
  }
  if (state.trafficError === "invalid_response") {
    return "The hub returned traffic counters that could not be verified.";
  }
  if (state.trafficError === "network_error") {
    return "Traffic is temporarily unavailable.";
  }
  const traffic = state.traffic;
  if (!traffic) return "Waiting for the first traffic sample…";
  if (traffic.reset) {
    return "A counter reset since the last sample; rates resume at the next refresh.";
  }
  if (traffic.interfaces.every((row) => row.baseline)) {
    return "First sample recorded; rates appear after the next refresh.";
  }
  return `Sampled ${formatRelative(traffic.sampledAtMs, now)}.`;
}

export function createNetworkView({ document, now = () => Date.now() } = {}) {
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
  for (const [key, id] of Object.entries(NETWORK_ELEMENT_IDS)) {
    const node = document.getElementById(id);
    if (!node) {
      throw new Error(`Missing network view element: #${id}`);
    }
    el[key] = node;
  }

  function cell(tagName, text, className) {
    const node = document.createElement(tagName);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function collectClients(state) {
    const seen = new Set();
    const rows = [];
    for (const client of state.clients.wireless) {
      if (seen.has(client.ipv4)) continue;
      seen.add(client.ipv4);
      rows.push({ client, wireless: true });
    }
    for (const client of state.clients.dhcp) {
      if (seen.has(client.ipv4)) continue;
      seen.add(client.ipv4);
      rows.push({ client, wireless: false });
    }
    return rows;
  }

  function renderClients(rows) {
    el.clientList.replaceChildren();
    for (const { client } of rows) {
      const item = document.createElement("li");
      item.className = "client-row";
      item.append(
        cell("span", client.hostname, "client-name"),
        cell("span", clientMeta(client), "client-meta"),
      );
      el.clientList.append(item);
    }
  }

  function renderTraffic(state) {
    el.trafficBody.replaceChildren();
    const traffic = state.traffic;
    if (!traffic) return;

    for (const iface of traffic.interfaces) {
      const row = document.createElement("tr");
      const heading = document.createElement("th");
      heading.scope = "row";
      heading.textContent = iface.label;
      row.append(heading);

      row.append(
        cell("td", formatRate(iface.rxRate)),
        cell("td", formatRate(iface.txRate)),
        cell("td", formatBytes(iface.rxBytes), "col-total"),
        cell("td", formatBytes(iface.txBytes), "col-total"),
        cell("td", iface.reset ? "reset" : "", "col-note"),
      );
      if (iface.reset) row.className = "traffic-row is-reset";
      el.trafficBody.append(row);
    }
  }

  function render(state) {
    const safe = state ?? {};
    const status = safe.status ?? null;
    const clients = safe.clients ?? { dhcp: [], wireless: [] };
    const connectivity = safe.connectivity ?? deriveConnectivity(status);

    setBadge(el.lanBadge, connectivity.lan);
    setBadge(el.wanBadge, connectivity.wan);
    setBadge(el.internetBadge, connectivity.internet);
    el.headline.textContent = connectivity.headline;
    el.detail.textContent = connectivity.detail;

    el.lanAddress.textContent = status?.lan.ipv4 ?? EMPTY;
    el.dhcpState.textContent = status
      ? status.lan.dhcpEnabled === null
        ? EMPTY
        : status.lan.dhcpEnabled
          ? `On${
              status.lan.dhcpLeases !== null
                ? ` · ${status.lan.dhcpLeases} leases`
                : ""
            }`
          : "Off"
      : EMPTY;
    el.wanAddress.textContent = status?.wan.ipv4 ?? EMPTY;
    el.wanProtocol.textContent = status?.wan.protocol
      ? status.wan.protocol.toUpperCase()
      : EMPTY;
    el.uptime.textContent = formatDuration(status?.uptimeSeconds);
    el.wanUptime.textContent =
      status?.wan.uptimeSeconds !== null &&
      status?.wan.uptimeSeconds !== undefined
        ? formatDuration(status.wan.uptimeSeconds)
        : EMPTY;
    el.latency.textContent =
      status?.internet.status === "offline"
        ? "Offline"
        : formatLatency(status?.internet.latencyMs);

    const devices = collectClients({ clients });
    const wifiCount = devices.filter((row) => row.wireless).length;
    const leases = clients.dhcp.length;
    el.clientSummary.textContent = status
      ? `${devices.length} ${devices.length === 1 ? "device" : "devices"} · ` +
        `${wifiCount} on Wi-Fi · ${leases} DHCP ${leases === 1 ? "lease" : "leases"}`
      : EMPTY;

    renderClients(devices);
    renderTraffic(safe);

    el.updated.textContent = safe.lastUpdatedAt
      ? `Updated ${formatRelative(safe.lastUpdatedAt, now)}`
      : "";

    const error = networkErrorMessage(safe);
    el.message.hidden = error === "";
    el.message.textContent = error;
    el.message.className = error ? "message is-error" : "message";

    el.trafficMessage.textContent = trafficMessage(safe, now);
    el.refresh.disabled = safe.busy === true;
  }

  return { render };
}

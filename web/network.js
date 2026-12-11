/**
 * WS3 — LAN/WAN/internet status and traffic accounting.
 *
 * This module is pure data: no DOM, no storage, no logging, no direct network
 * access. The controller reaches the router only through `api.runOperation`,
 * so every read passes the WS1 LAN guard, session, CSRF, allowlist, and fresh
 * capability probe. The browser never talks to the router directly.
 *
 * Two allowlisted read operations are expected (contract in web/README.md):
 *
 *   network.status   LAN/WAN/internet state, uptime, DHCP and wireless clients
 *   network.traffic  per-interface rx/tx byte counters
 *
 * Both responses are validated here. Anything that does not match the contract
 * is discarded rather than rendered: malformed evidence never replaces a good
 * reading, and no server-supplied string becomes DOM markup.
 *
 * Internet reachability is deliberately separate from LAN/WAN link state:
 * "internet offline" must never be rendered as "the family network is down".
 */

export const NETWORK_STATUS_OPERATION = "network.status";
export const NETWORK_TRAFFIC_OPERATION = "network.traffic";

/** Bound on rendered clients so a hostile or buggy response cannot grow the DOM. */
export const MAX_CLIENTS = 64;

const MAX_CLIENT_ARRAY = MAX_CLIENTS * 4;
const MAX_INTERFACES = 8;
const MAX_TEXT = 64;

const INTERFACE_LABELS = Object.freeze({
  wan: "WAN",
  lan: "LAN",
  wlan: "Wi-Fi",
  guest: "Guest Wi-Fi",
});

/** Interfaces the traffic view knows how to label. */
export const KNOWN_INTERFACES = Object.freeze(Object.keys(INTERFACE_LABELS));

const LAN_STATES = new Set(["up", "down"]);
const WAN_STATES = new Set(["up", "down"]);
const INTERNET_STATES = new Set(["online", "offline", "unknown"]);
const WAN_PROTOCOLS = new Set(["dhcp", "static", "pppoe"]);
const WIRELESS_BANDS = new Set(["2.4GHz", "5GHz", "6GHz"]);

const SESSION_ERRORS = new Set([
  "authentication_required",
  "invalid_credentials",
  "session_expired",
  "csrf_invalid",
  "csrf_missing",
]);

const UNAVAILABLE_ERRORS = new Set([
  "operation_not_found",
  "capability_unsupported",
  "firmware_unreachable",
  "firmware_error",
]);

const IPV4 =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafeCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function ipv4(value) {
  return typeof value === "string" && IPV4.test(value) ? value : null;
}

/**
 * Text values that end up on screen. Control characters are rejected because
 * the values are line-oriented firmware fields, not free-form markup.
 */
function displayText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_TEXT) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function timestampMs(value) {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 8.64e15
  ) {
    return value;
  }
  if (typeof value === "string" && value.length <= 40) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function latencyMs(value) {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 600_000
  ) {
    return Math.round(value);
  }
  return null;
}

function normalizeClient(raw, { wireless }) {
  if (!isObject(raw)) return null;
  const address = ipv4(raw.ipv4);
  if (!address) return null;
  const hostname = displayText(raw.hostname) ?? "Unknown device";

  if (wireless) {
    const band = WIRELESS_BANDS.has(raw.band) ? raw.band : null;
    const signalDbm =
      typeof raw.signalDbm === "number" &&
      Number.isFinite(raw.signalDbm) &&
      raw.signalDbm <= 0 &&
      raw.signalDbm >= -200
        ? Math.round(raw.signalDbm)
        : null;
    return {
      hostname,
      ipv4: address,
      band,
      signalDbm,
      connectedSeconds: isSafeCount(raw.connectedSeconds)
        ? raw.connectedSeconds
        : null,
    };
  }

  const iface =
    raw.interface === "wlan" ? "wlan" : raw.interface === "lan" ? "lan" : null;
  return {
    hostname,
    ipv4: address,
    interface: iface,
    leaseSeconds: isSafeCount(raw.leaseSeconds) ? raw.leaseSeconds : null,
  };
}

function normalizeClientList(raw, options) {
  if (raw === undefined) return { ok: true, clients: [] };
  if (!Array.isArray(raw) || raw.length > MAX_CLIENT_ARRAY) {
    return { ok: false, clients: [] };
  }
  const clients = [];
  for (const entry of raw) {
    const client = normalizeClient(entry, options);
    if (client) clients.push(client);
    if (clients.length >= MAX_CLIENTS) break;
  }
  return { ok: true, clients };
}

/**
 * Validate one `network.status` result.
 *
 * Required: lan.status, wan.status, internet.status with exact enum values.
 * Everything else is optional and normalized, so a firmware that omits a field
 * shows "not reported" instead of failing the whole reading. Clients must be
 * arrays when present; individual malformed leases are dropped, not rendered.
 *
 * @returns {object|null} normalized status, or null when the shape is untrusted
 */
export function parseNetworkStatus(raw) {
  if (!isObject(raw)) return null;
  const { lan, wan, internet } = raw;
  if (!isObject(lan) || !isObject(wan) || !isObject(internet)) return null;
  if (
    !LAN_STATES.has(lan.status) ||
    !WAN_STATES.has(wan.status) ||
    !INTERNET_STATES.has(internet.status)
  ) {
    return null;
  }

  const clients = raw.clients === undefined ? {} : raw.clients;
  if (!isObject(clients)) return null;
  const dhcp = normalizeClientList(clients.dhcp, { wireless: false });
  const wireless = normalizeClientList(clients.wireless, { wireless: true });
  if (!dhcp.ok || !wireless.ok) return null;

  return {
    observedAtMs: timestampMs(raw.observedAt),
    uptimeSeconds: isSafeCount(raw.uptimeSeconds) ? raw.uptimeSeconds : null,
    lan: {
      status: lan.status,
      ipv4: ipv4(lan.ipv4),
      netmask: ipv4(lan.netmask),
      dhcpEnabled:
        typeof lan.dhcpEnabled === "boolean" ? lan.dhcpEnabled : null,
      dhcpLeases: isSafeCount(lan.dhcpLeases) ? lan.dhcpLeases : null,
    },
    wan: {
      status: wan.status,
      ipv4: ipv4(wan.ipv4),
      protocol: WAN_PROTOCOLS.has(wan.protocol) ? wan.protocol : null,
      uptimeSeconds: isSafeCount(wan.uptimeSeconds)
        ? wan.uptimeSeconds
        : null,
    },
    internet: {
      status: internet.status,
      latencyMs: latencyMs(internet.latencyMs),
      checkedAtMs: timestampMs(internet.checkedAt),
    },
    clients: { dhcp: dhcp.clients, wireless: wireless.clients },
  };
}

/**
 * Validate one `network.traffic` result.
 *
 * Each row is one interface (`wan`, `lan`, `wlan`, `guest`). Unknown interface
 * ids are ignored for forward compatibility; duplicate ids, unknown-only
 * payloads, and non-integer or negative counters are rejected as a whole
 * because they cannot be trusted for rate arithmetic.
 *
 * @returns {object|null} normalized snapshot, or null when untrusted
 */
export function parseTrafficSnapshot(raw) {
  if (!isObject(raw)) return null;
  const rows = raw.interfaces;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_INTERFACES) {
    return null;
  }

  const seen = new Set();
  const interfaces = [];
  for (const row of rows) {
    if (!isObject(row)) return null;
    if (
      typeof row.id !== "string" ||
      !Object.prototype.hasOwnProperty.call(INTERFACE_LABELS, row.id)
    ) {
      continue;
    }
    if (seen.has(row.id)) return null;
    if (!isSafeCount(row.rxBytes) || !isSafeCount(row.txBytes)) return null;
    seen.add(row.id);
    interfaces.push({
      id: row.id,
      label: INTERFACE_LABELS[row.id],
      rxBytes: row.rxBytes,
      txBytes: row.txBytes,
    });
  }
  if (interfaces.length === 0) return null;

  return {
    observedAtMs: timestampMs(raw.observedAtMs ?? raw.observedAt),
    uptimeSeconds: isSafeCount(raw.uptimeSeconds) ? raw.uptimeSeconds : null,
    interfaces,
  };
}

/**
 * Traffic delta tracker.
 *
 * A counter that decreases (interface reset, driver reload, reboot) or an
 * uptime that goes backwards marks a reset. A reset sample reports `null`
 * deltas and rates instead of a negative number, then becomes the new
 * baseline. Interfaces are tracked independently, so a WAN reset never
 * disturbs LAN/Wi-Fi deltas. A newly seen interface starts at a baseline.
 */
export function createTrafficTracker({ now = () => Date.now() } = {}) {
  let previous = null;
  let resetCount = 0;

  function reset() {
    previous = null;
    resetCount = 0;
  }

  function sample(raw) {
    const snapshot = parseTrafficSnapshot(raw);
    if (!snapshot) return null;

    const sampledAtMs = snapshot.observedAtMs ?? now();
    let elapsedMs = null;
    let reboot = false;
    let sampleReset = false;
    const rows = [];

    if (!previous) {
      for (const iface of snapshot.interfaces) {
        rows.push({
          ...iface,
          rxDelta: null,
          txDelta: null,
          rxRate: null,
          txRate: null,
          reset: false,
          baseline: true,
          newInterface: false,
        });
      }
    } else {
      elapsedMs = sampledAtMs - previous.sampledAtMs;
      reboot =
        snapshot.uptimeSeconds !== null &&
        previous.uptimeSeconds !== null &&
        snapshot.uptimeSeconds < previous.uptimeSeconds;

      for (const iface of snapshot.interfaces) {
        const prior = previous.interfaces.get(iface.id);
        if (!prior) {
          rows.push({
            ...iface,
            rxDelta: null,
            txDelta: null,
            rxRate: null,
            txRate: null,
            reset: false,
            baseline: false,
            newInterface: true,
          });
          continue;
        }

        const didReset =
          reboot ||
          elapsedMs < 0 ||
          iface.rxBytes < prior.rxBytes ||
          iface.txBytes < prior.txBytes;

        if (didReset) {
          sampleReset = true;
          resetCount += 1;
          rows.push({
            ...iface,
            rxDelta: null,
            txDelta: null,
            rxRate: null,
            txRate: null,
            reset: true,
            baseline: false,
            newInterface: false,
          });
          continue;
        }

        const rxDelta = iface.rxBytes - prior.rxBytes;
        const txDelta = iface.txBytes - prior.txBytes;
        const canRate = elapsedMs > 0;
        rows.push({
          ...iface,
          rxDelta,
          txDelta,
          rxRate: canRate ? (rxDelta * 1000) / elapsedMs : null,
          txRate: canRate ? (txDelta * 1000) / elapsedMs : null,
          reset: false,
          baseline: false,
          newInterface: false,
        });
      }
    }

    previous = {
      sampledAtMs,
      uptimeSeconds: snapshot.uptimeSeconds,
      interfaces: new Map(
        snapshot.interfaces.map((iface) => [
          iface.id,
          { rxBytes: iface.rxBytes, txBytes: iface.txBytes },
        ]),
      ),
    };

    return {
      sampledAtMs,
      observedAtMs: snapshot.observedAtMs,
      elapsedMs,
      uptimeSeconds: snapshot.uptimeSeconds,
      reboot,
      reset: sampleReset,
      resetCount,
      interfaces: rows,
    };
  }

  return {
    sample,
    reset,
    getResetCount: () => resetCount,
  };
}

const STATE_LABELS = Object.freeze({
  up: "Up",
  down: "Down",
  online: "Online",
  offline: "Offline",
  unknown: "Unknown",
});

export function statusLabel(state) {
  return STATE_LABELS[state] ?? "Unknown";
}

export function statusTone(state) {
  if (state === "up" || state === "online") return "good";
  if (state === "down" || state === "offline") return "bad";
  return "muted";
}

/**
 * Human summary that keeps internet reachability distinct from LAN state.
 * The UI renders these strings; tests pin every branch.
 */
export function deriveConnectivity(status) {
  if (!status) {
    return {
      lan: "unknown",
      wan: "unknown",
      internet: "unknown",
      level: "unknown",
      headline: "Network status unavailable",
      detail: "The hub could not read this router's network state.",
    };
  }

  const lan = status.lan.status;
  const wan = status.wan.status;
  const internet = status.internet.status;
  const base = { lan, wan, internet };

  if (lan === "down") {
    return {
      ...base,
      level: "down",
      headline: "Family network is down",
      detail:
        "The router's LAN is down, so devices on the family Wi-Fi cannot reach this hub.",
    };
  }

  if (internet === "online") {
    return {
      ...base,
      level: "ok",
      headline: "Internet is online",
      detail:
        wan === "up"
          ? "Family Wi-Fi and internet are working."
          : "Internet traffic is working although the WAN link reports down; check the router's WAN page.",
    };
  }

  if (internet === "offline") {
    return {
      ...base,
      level: "degraded",
      headline: "Internet is offline",
      detail:
        "Family Wi-Fi is still up. Local media and same-Wi-Fi devices keep working; check the WAN cable or the ISP.",
    };
  }

  if (wan === "down") {
    return {
      ...base,
      level: "degraded",
      headline: "No internet link detected",
      detail:
        "The family Wi-Fi is up. WAN is down and internet access could not be checked.",
    };
  }

  return {
    ...base,
    level: "unknown",
    headline: "Internet status unknown",
    detail:
      "The family Wi-Fi is up. The hub could not test internet access.",
  };
}

export function formatDuration(seconds) {
  if (
    typeof seconds !== "number" ||
    !Number.isFinite(seconds) ||
    seconds < 0
  ) {
    return "—";
  }
  const total = Math.floor(seconds);
  if (total < 60) return `${total}s`;
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

const BYTE_UNITS = Object.freeze(["B", "KB", "MB", "GB", "TB", "PB"]);

export function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

export function formatRate(bytesPerSecond) {
  if (
    typeof bytesPerSecond !== "number" ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond < 0
  ) {
    return "—";
  }
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatLatency(milliseconds) {
  if (
    typeof milliseconds !== "number" ||
    !Number.isFinite(milliseconds) ||
    milliseconds < 0
  ) {
    return "—";
  }
  return `${Math.round(milliseconds)} ms`;
}

export function formatSignal(dbm) {
  if (typeof dbm !== "number" || !Number.isFinite(dbm) || dbm > 0) {
    return "—";
  }
  return `${Math.round(dbm)} dBm`;
}

export function formatRelative(thenMs, nowMs = Date.now()) {
  if (
    typeof thenMs !== "number" ||
    !Number.isFinite(thenMs) ||
    typeof nowMs !== "number" ||
    !Number.isFinite(nowMs)
  ) {
    return "—";
  }
  const delta = Math.max(0, nowMs - thenMs);
  if (delta < 5_000) return "just now";
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s ago`;
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  return `${Math.floor(delta / 3_600_000)}h ago`;
}

function errorCode(error) {
  return isObject(error) && typeof error.code === "string"
    ? error.code
    : "request_failed";
}

function initialState() {
  return {
    phase: "signed_out",
    status: null,
    connectivity: deriveConnectivity(null),
    traffic: null,
    clients: { dhcp: [], wireless: [] },
    lastUpdatedAt: null,
    error: null,
    trafficError: null,
    stale: false,
    busy: false,
  };
}

function cloneClient(client) {
  return { ...client };
}

function cloneStatus(status) {
  if (!status) return null;
  return {
    ...status,
    lan: { ...status.lan },
    wan: { ...status.wan },
    internet: { ...status.internet },
    clients: {
      dhcp: status.clients.dhcp.map(cloneClient),
      wireless: status.clients.wireless.map(cloneClient),
    },
  };
}

/**
 * Session-gated network monitor.
 *
 * `isSignedIn` is the dashboard's server-confirmed state (`phase === "ready"`).
 * When it is false the monitor returns `authentication_required` without
 * calling the API, so a stale timer can never produce an unauthenticated
 * request. Every operation runs through `api.runOperation`, which attaches the
 * in-memory CSRF token and refuses to POST without one.
 */
export function createNetworkMonitor({
  api,
  isSignedIn = () => false,
  now = () => Date.now(),
  tracker = createTrafficTracker({ now }),
} = {}) {
  if (!api || typeof api.runOperation !== "function") {
    throw new TypeError("A hub API client is required");
  }
  if (typeof isSignedIn !== "function") {
    throw new TypeError("isSignedIn must be a function");
  }

  const state = initialState();

  function authenticated() {
    try {
      return isSignedIn() === true;
    } catch {
      return false;
    }
  }

  function reset() {
    Object.assign(state, initialState());
    tracker.reset();
  }

  function snapshot() {
    return {
      phase: state.phase,
      status: cloneStatus(state.status),
      connectivity: { ...state.connectivity },
      traffic: state.traffic
        ? {
            ...state.traffic,
            interfaces: state.traffic.interfaces.map((row) => ({ ...row })),
          }
        : null,
      clients: {
        dhcp: state.clients.dhcp.map(cloneClient),
        wireless: state.clients.wireless.map(cloneClient),
      },
      lastUpdatedAt: state.lastUpdatedAt,
      error: state.error,
      trafficError: state.trafficError,
      stale: state.stale,
      busy: state.busy,
    };
  }

  function fail(error) {
    const code = errorCode(error);
    if (SESSION_ERRORS.has(code)) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (UNAVAILABLE_ERRORS.has(code)) {
      state.error = "unavailable";
      state.phase = state.status ? "ready" : "unavailable";
      state.stale = Boolean(state.status);
      return { ok: false, code: "unavailable" };
    }
    state.error = "network_error";
    state.phase = state.status ? "ready" : "unavailable";
    state.stale = Boolean(state.status);
    return { ok: false, code: "network_error" };
  }

  async function refresh() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };

    state.busy = true;
    if (!state.status) state.phase = "loading";
    try {
      let statusRaw;
      try {
        statusRaw = await api.runOperation(NETWORK_STATUS_OPERATION);
      } catch (error) {
        return fail(error);
      }

      const status = parseNetworkStatus(statusRaw);
      if (!status) {
        // Substituted or malformed evidence: keep the previous reading, mark
        // it stale, and never hand the payload to the traffic tracker.
        state.error = "invalid_response";
        state.stale = Boolean(state.status);
        if (!state.status) state.phase = "unavailable";
        return { ok: false, code: "invalid_response" };
      }

      state.status = status;
      state.clients = {
        dhcp: status.clients.dhcp.map(cloneClient),
        wireless: status.clients.wireless.map(cloneClient),
      };
      state.connectivity = deriveConnectivity(status);
      state.lastUpdatedAt = now();
      state.error = null;
      state.stale = false;
      state.trafficError = null;

      let trafficRaw;
      try {
        trafficRaw = await api.runOperation(NETWORK_TRAFFIC_OPERATION);
      } catch (error) {
        const code = errorCode(error);
        if (SESSION_ERRORS.has(code)) {
          reset();
          return { ok: false, code: "authentication_required" };
        }
        state.trafficError = UNAVAILABLE_ERRORS.has(code)
          ? "unavailable"
          : "network_error";
        state.phase = "ready";
        return { ok: true, trafficError: state.trafficError };
      }

      const traffic = tracker.sample(trafficRaw);
      if (!traffic) {
        state.trafficError = "invalid_response";
        state.phase = "ready";
        return { ok: true, trafficError: "invalid_response" };
      }

      state.traffic = traffic;
      state.phase = "ready";
      return { ok: true };
    } finally {
      state.busy = false;
    }
  }

  return {
    refresh,
    reset,
    getState: snapshot,
  };
}

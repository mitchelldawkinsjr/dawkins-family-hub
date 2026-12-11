/**
 * WS4 test helpers: fixtures, an in-memory service simulator, and a
 * browser-like cookie jar. Development/test only; nothing here is served.
 */

export const WIREGUARD_SECRET = "WG-PRIVATE-KEY-MUST-NOT-RENDER";
export const WIREGUARD_PSK = "WG-PSK-MUST-NOT-RENDER";
export const ADGUARD_TOKEN = "ADGUARD-TOKEN-MUST-NOT-RENDER";
export const TAILSCALE_TOKEN = "TAILSCALE-TOKEN-MUST-NOT-RENDER";
export const TAILSCALE_AUTH_URL =
  "https://login.tailscale.com/a/MUST-NOT-RENDER";

export function wireguardFixture(overrides = {}) {
  return {
    available: true,
    enabled: false,
    manageable: true,
    interface: "wg0",
    peers: [
      {
        name: "phone",
        latestHandshakeSeconds: 45,
        rxBytes: 1024,
        txBytes: 2048,
        allowedIps: ["203.0.113.9/32"],
      },
      {
        name: "laptop",
        latestHandshakeSeconds: null,
        rxBytes: 0,
        txBytes: 0,
        allowedIps: ["198.51.100.0/24"],
      },
    ],
    observedAt: "2026-12-11T20:00:00.000Z",
    privateKey: WIREGUARD_SECRET,
    presharedKey: WIREGUARD_PSK,
    ...overrides,
  };
}

export function adguardFixture(overrides = {}) {
  return {
    available: true,
    running: true,
    protectionEnabled: true,
    manageable: true,
    totalQueries: 12000,
    blockedQueries: 3456,
    upstreamCount: 2,
    version: "0.107.52",
    observedAt: "2026-12-11T20:00:00.000Z",
    apiToken: ADGUARD_TOKEN,
    ...overrides,
  };
}

export function tailscaleFixture(overrides = {}) {
  return {
    available: true,
    running: true,
    authenticated: true,
    backendState: "Running",
    ipv4: "100.101.102.103",
    exitNode: null,
    exitNodes: [
      { key: "nAbCd1234", name: "home-server", location: "Office" },
      { key: "nZzYy9876", name: "cabin" },
    ],
    observedAt: "2026-12-11T20:00:00.000Z",
    authToken: TAILSCALE_TOKEN,
    authUrl: TAILSCALE_AUTH_URL,
    ...overrides,
  };
}

/** Minimal cookie jar so the real API client can hold the HttpOnly session. */
export function createCookieFetch() {
  let cookie = null;

  const fetchImpl = async (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (cookie) headers.set("cookie", cookie);
    const response = await fetch(url, { ...options, headers });

    const rawCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);
    for (const raw of rawCookies) {
      const [pair, ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      if (separator === -1) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name !== "hub_session") continue;
      const expired = attributes.some((attribute) => {
        const [key, rawValue] = attribute.trim().split("=");
        return key.toLowerCase() === "max-age" && Number(rawValue) === 0;
      });
      cookie = value === "" || expired ? null : `${name}=${value}`;
    }
    return response;
  };

  return {
    fetchImpl,
    getCookie: () => cookie,
    clearCookie: () => {
      cookie = null;
    },
  };
}

/**
 * Deterministic in-memory WireGuard/AdGuard/Tailscale state used by the
 * preview demo and HTTP tests. The fixtures deliberately carry token-like
 * fields so tests can prove the client drops them.
 */
export function createServiceSimulator({ now = () => Date.now() } = {}) {
  let wireguard = wireguardFixture({ observedAt: new Date(now()).toISOString() });
  let adguard = adguardFixture({ observedAt: new Date(now()).toISOString() });
  let tailscale = tailscaleFixture({ observedAt: new Date(now()).toISOString() });

  const readWireguard = () =>
    withObservedAt(wireguard, now);
  const readAdguard = () => withObservedAt(adguard, now);
  const readTailscale = () => withObservedAt(tailscale, now);

  function applyWireguard(operationId) {
    wireguard = {
      ...wireguard,
      enabled: operationId === "wireguard.enable",
    };
    return { applied: true };
  }

  function applyAdguard(operationId) {
    adguard = {
      ...adguard,
      protectionEnabled: operationId === "adguard.protection.enable",
    };
    return { applied: true };
  }

  function applyTailscaleExit({ operationId, nodeKey }) {
    if (operationId === "tailscale.exit.clear") {
      tailscale = { ...tailscale, exitNode: null };
      return { applied: true };
    }
    const node = tailscale.exitNodes.find((entry) => entry.key === nodeKey);
    tailscale = {
      ...tailscale,
      exitNode: node ? { key: node.key, name: node.name } : null,
    };
    return { applied: true };
  }

  return {
    readWireguard,
    readAdguard,
    readTailscale,
    applyWireguard,
    applyAdguard,
    applyTailscaleExit,
    setWireguard(next) {
      wireguard = { ...wireguard, ...next };
    },
    setAdguard(next) {
      adguard = { ...adguard, ...next };
    },
    setTailscale(next) {
      tailscale = { ...tailscale, ...next };
    },
    providers() {
      const calls = [];
      return {
        calls,
        wireguardProvider: async (context) => {
          calls.push({ operation: "wireguard.status", context });
          return readWireguard();
        },
        wireguardToggleProvider: async (context) => {
          calls.push({ operation: context.operationId, context });
          return applyWireguard(context.operationId);
        },
        adguardProvider: async (context) => {
          calls.push({ operation: "adguard.status", context });
          return readAdguard();
        },
        adguardToggleProvider: async (context) => {
          calls.push({ operation: context.operationId, context });
          return applyAdguard(context.operationId);
        },
        tailscaleProvider: async (context) => {
          calls.push({ operation: "tailscale.status", context });
          return readTailscale();
        },
        tailscaleExitNodeProvider: async (context) => {
          calls.push({ operation: context.operationId, context });
          return applyTailscaleExit(context);
        },
      };
    },
  };
}

function withObservedAt(fixture, now) {
  return { ...fixture, observedAt: new Date(now()).toISOString() };
}

/** API double for controller tests. Queued values override the simulator. */
export function createFakeApi({ simulator = createServiceSimulator() } = {}) {
  const calls = [];
  const queues = new Map();

  function queue(operation, value) {
    const list = queues.get(operation) ?? [];
    list.push(value);
    queues.set(operation, list);
  }

  const bodies = [];
  async function runOperation(operation, body) {
    calls.push(operation);
    if (body !== undefined) bodies.push({ operation, body });
    const list = queues.get(operation);
    if (list && list.length > 0) {
      const next = list.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      return next;
    }
    switch (operation) {
      case "wireguard.status":
        return simulator.readWireguard();
      case "wireguard.enable":
      case "wireguard.disable":
        return simulator.applyWireguard(operation);
      case "adguard.status":
        return simulator.readAdguard();
      case "adguard.protection.enable":
      case "adguard.protection.disable":
        return simulator.applyAdguard(operation);
      case "tailscale.status":
        return simulator.readTailscale();
      case "tailscale.exit.clear":
        return simulator.applyTailscaleExit({ operationId: operation });
      case "tailscale.exit.select":
        return simulator.applyTailscaleExit({
          operationId: operation,
          nodeKey: body?.nodeKey,
        });
    }
    throw new Error(`unexpected operation ${operation}`);
  }

  return { calls, bodies, queue, runOperation, simulator };
}

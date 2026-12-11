/**
 * WS3 test helpers: fixtures, a network simulator, and a browser-like cookie
 * jar. Nothing here is served to a browser; it is development/test only.
 */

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

export function statusFixture(overrides = {}) {
  return {
    observedAt: "2026-12-11T20:00:00.000Z",
    uptimeSeconds: 3600,
    lan: {
      status: "up",
      ipv4: "192.168.8.1",
      netmask: "255.255.255.0",
      dhcpEnabled: true,
      dhcpLeases: 2,
    },
    wan: {
      status: "up",
      ipv4: "203.0.113.7",
      protocol: "dhcp",
      uptimeSeconds: 3500,
    },
    internet: {
      status: "online",
      latencyMs: 18,
      checkedAt: "2026-12-11T20:00:00.000Z",
    },
    clients: {
      dhcp: [
        {
          hostname: "kid-tablet",
          ipv4: "192.168.8.112",
          interface: "wlan",
          leaseSeconds: 4300,
        },
      ],
      wireless: [
        {
          hostname: "tv",
          ipv4: "192.168.8.120",
          band: "5GHz",
          signalDbm: -52,
          connectedSeconds: 900,
        },
      ],
    },
    ...overrides,
  };
}

export function trafficFixture(interfaces, overrides = {}) {
  return {
    observedAt: "2026-12-11T20:00:00.000Z",
    uptimeSeconds: 3600,
    interfaces,
    ...overrides,
  };
}

export function interfaceRow(id, rxBytes, txBytes = 0) {
  return { id, rxBytes, txBytes };
}

/**
 * Deterministic in-memory router network used by the preview demo and the
 * HTTP tests. Counters advance with the injected clock; `resetOnCall` simulates
 * a counter reset on that traffic sample.
 */
export function createNetworkSimulator({
  now = () => Date.now(),
  wanOnline = true,
  resetOnCall = 0,
} = {}) {
  const bootedAt = now() - 3_600_000;
  const rates = {
    wan: { rx: 120_000, tx: 40_000 },
    lan: { rx: 300_000, tx: 90_000 },
    wlan: { rx: 50_000, tx: 20_000 },
  };
  const totals = {
    wan: { rx: 5_000_000, tx: 2_000_000 },
    lan: { rx: 9_000_000, tx: 4_000_000 },
    wlan: { rx: 3_000_000, tx: 1_000_000 },
  };
  let lastSampleAt = now();
  let trafficCalls = 0;
  let statusCalls = 0;
  let online = wanOnline;

  function uptimeSeconds() {
    return Math.floor((now() - bootedAt) / 1000);
  }

  return {
    get statusCalls() {
      return statusCalls;
    },
    get trafficCalls() {
      return trafficCalls;
    },
    setWanOnline(next) {
      online = next === true;
    },
    status() {
      statusCalls += 1;
      return {
        observedAt: new Date(now()).toISOString(),
        uptimeSeconds: uptimeSeconds(),
        lan: {
          status: "up",
          ipv4: "192.168.8.1",
          netmask: "255.255.255.0",
          dhcpEnabled: true,
          dhcpLeases: 2,
        },
        wan: online
          ? {
              status: "up",
              ipv4: "203.0.113.7",
              protocol: "dhcp",
              uptimeSeconds: Math.max(0, uptimeSeconds() - 60),
            }
          : {
              status: "down",
              ipv4: null,
              protocol: "dhcp",
              uptimeSeconds: 0,
            },
        internet: online
          ? {
              status: "online",
              latencyMs: 18,
              checkedAt: new Date(now()).toISOString(),
            }
          : {
              status: "offline",
              latencyMs: null,
              checkedAt: new Date(now()).toISOString(),
            },
        clients: {
          dhcp: [
            {
              hostname: "kid-tablet",
              ipv4: "192.168.8.112",
              interface: "wlan",
              leaseSeconds: 4300,
            },
          ],
          wireless: [
            {
              hostname: "tv",
              ipv4: "192.168.8.120",
              band: "5GHz",
              signalDbm: -52,
              connectedSeconds: 900,
            },
          ],
        },
      };
    },
    traffic() {
      trafficCalls += 1;
      const at = now();
      const elapsedMs = Math.max(0, at - lastSampleAt);
      lastSampleAt = at;

      for (const [id, rate] of Object.entries(rates)) {
        totals[id].rx += Math.floor((rate.rx * elapsedMs) / 1000);
        totals[id].tx += Math.floor((rate.tx * elapsedMs) / 1000);
      }

      if (resetOnCall > 0 && trafficCalls === resetOnCall) {
        for (const id of Object.keys(totals)) {
          totals[id] = { rx: 1024, tx: 512 };
        }
      }

      return {
        observedAt: new Date(at).toISOString(),
        uptimeSeconds: uptimeSeconds(),
        interfaces: Object.entries(totals).map(([id, value]) => ({
          id,
          rxBytes: value.rx,
          txBytes: value.tx,
        })),
      };
    },
  };
}

/** API double for controller tests. Queued values override the defaults. */
export function createFakeApi({ status = statusFixture(), traffic = null } = {}) {
  const calls = [];
  const statusQueue = [];
  const trafficQueue = [];

  return {
    calls,
    queueStatus(value) {
      statusQueue.push(value);
    },
    queueTraffic(value) {
      trafficQueue.push(value);
    },
    async runOperation(id) {
      calls.push(id);
      const queue = id === "network.status" ? statusQueue : trafficQueue;
      const next = queue.length > 0 ? queue.shift() : null;
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      if (next !== null) return next;
      if (id === "network.status") return status;
      if (id === "network.traffic") {
        return traffic ?? trafficFixture([interfaceRow("wan", 1000, 500)]);
      }
      throw new Error(`unexpected operation ${id}`);
    },
  };
}

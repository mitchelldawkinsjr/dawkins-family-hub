/**
 * WS5 test helpers: media fixtures, a browser-like cookie jar and an API double.
 * Development/test only; nothing here is served to a browser.
 */

export const USB_SECRET = "mount-secret-path-must-not-render";

export function mediaFixture(overrides = {}) {
  return {
    available: true,
    observedAt: "2026-12-11T20:00:00.000Z",
    usb: {
      state: "ready",
      volumes: [
        {
          label: "Cinema",
          filesystem: "ext4",
          totalBytes: 2_000_000_000_000,
          freeBytes: 500_000_000_000,
          readOnly: false,
        },
      ],
    },
    cinema: {
      smb: { available: true, share: "Cinema" },
      dlna: { available: true, name: "Beryl Cinema" },
    },
    // Fields a real firmware response may carry but the portal must drop.
    mountPath: USB_SECRET,
    token: "TOKEN-MUST-NOT-RENDER",
    ...overrides,
  };
}

export function unavailableMediaFixture(overrides = {}) {
  return {
    available: false,
    observedAt: "2026-12-11T20:00:00.000Z",
    ...overrides,
  };
}

export function networkStatusFixture(overrides = {}) {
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
      status: "offline",
      latencyMs: null,
      checkedAt: "2026-12-11T20:00:00.000Z",
    },
    clients: { dhcp: [], wireless: [] },
    ...overrides,
  };
}

export function trafficFixture(interfaces = [{ id: "lan", rxBytes: 1, txBytes: 1 }]) {
  return {
    observedAt: "2026-12-11T20:00:00.000Z",
    uptimeSeconds: 3600,
    interfaces,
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

function fresh(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** API double for controller tests. Queued values override the defaults. */
export function createFakeApi({
  media = mediaFixture(),
  network = networkStatusFixture(),
  traffic = trafficFixture(),
} = {}) {
  const calls = [];
  const queues = new Map();

  function queue(operation, value) {
    const list = queues.get(operation) ?? [];
    list.push(value);
    queues.set(operation, list);
  }

  return {
    calls,
    queueMedia(value) {
      queue("media.status", value);
    },
    queueNetwork(value) {
      queue("network.status", value);
    },
    queueTraffic(value) {
      queue("network.traffic", value);
    },
    async runOperation(id) {
      calls.push(id);
      const list = queues.get(id);
      const next = list && list.length > 0 ? list.shift() : null;
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      if (next !== null) return next;
      if (id === "media.status") return fresh(media);
      if (id === "network.status") return fresh(network);
      if (id === "network.traffic") return fresh(traffic);
      throw new Error(`unexpected operation ${id}`);
    },
  };
}

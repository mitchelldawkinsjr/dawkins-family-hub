/**
 * WS4 — WireGuard, AdGuard Home and Tailscale.
 *
 * This module is pure data: no DOM, no storage, no logging, no direct network
 * access. The controller reaches the router only through `api.runOperation`, so
 * every read and mutation passes the WS1 LAN guard, session, CSRF, allowlist,
 * and fresh capability probe. The browser never talks to the router directly.
 *
 * Allowlisted operations expected from the wiring stream (contract in
 * web/README.md):
 *
 *   wireguard.status                read-only interface and peer status
 *   wireguard.enable / .disable     explicit interface state (no request args)
 *   adguard.status                  read-only AdGuard Home status
 *   adguard.protection.enable/.disable
 *                                   DNS *filtering* only; the DNS listener is
 *                                   never stopped, so LAN name resolution stays
 *   tailscale.status                read-only auth state, IP and exit nodes
 *   tailscale.exit.select           body { nodeKey }: select a verified exit node
 *   tailscale.exit.clear            stop using the exit node
 *
 * Every id is fixed. The only request argument is `nodeKey` for
 * `tailscale.exit.select`: a bounded identifier taken from the latest verified
 * status, schema-checked server-side. The adapter must re-verify it against a
 * fresh probe before applying anything; the client never invents provider
 * behaviour.
 *
 * Safety rules enforced here:
 * - unsupported firmware (`available: false`), malformed evidence, unknown
 *   node keys, and unmanageable interfaces fail closed;
 * - toggles are explicit only. Nothing is enabled automatically, and remote
 *   access stays off by default;
 * - a Tailscale exit node and WireGuard are treated as conflicting routes: the
 *   client refuses to create that combination and never calls the provider;
 * - AdGuard toggles filtering, not the DNS service, to preserve LAN resolution;
 * - authentication tokens, API keys, private/preshared keys, auth URLs and raw
 *   firmware payloads are never copied into normalized state.
 */

export const SERVICE_OPERATIONS = Object.freeze({
  WIREGUARD_STATUS: "wireguard.status",
  WIREGUARD_ENABLE: "wireguard.enable",
  WIREGUARD_DISABLE: "wireguard.disable",
  ADGUARD_STATUS: "adguard.status",
  ADGUARD_PROTECTION_ENABLE: "adguard.protection.enable",
  ADGUARD_PROTECTION_DISABLE: "adguard.protection.disable",
  TAILSCALE_STATUS: "tailscale.status",
  TAILSCALE_EXIT_SELECT: "tailscale.exit.select",
  TAILSCALE_EXIT_CLEAR: "tailscale.exit.clear",
});

/** Hard bounds so a hostile or buggy response cannot grow the page. */
export const MAX_PEERS = 32;
export const MAX_EXIT_NODES = 32;

const MAX_ALLOWED_IPS = 8;
const MAX_TEXT = 64;
const KEY_PATTERN = /^[A-Za-z0-9]{1,64}$/;

const SESSION_ERRORS = new Set([
  "authentication_required",
  "invalid_credentials",
  "session_expired",
]);

const CSRF_ERRORS = new Set(["csrf_invalid", "csrf_missing"]);

const UNAVAILABLE_ERRORS = new Set([
  "operation_not_found",
  "capability_unsupported",
  "firmware_unreachable",
  "firmware_error",
]);

const IPV4_PRIVATE_RANGES = Object.freeze([
  [0x0a000000, 0x0affffff], // 10.0.0.0/8
  [0xac100000, 0xac1fffff], // 172.16.0.0/12
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16
  [0x64400000, 0x647fffff], // 100.64.0.0/10 (shared/CGNAT)
]);

const IPV6_PRIVATE_RANGES = Object.freeze([
  [
    0xfc000000000000000000000000000000n, // fc00::/7
    0xfdffffffffffffffffffffffffffffffn,
  ],
  [
    0xfe800000000000000000000000000000n, // fe80::/10
    0xfebfffffffffffffffffffffffffffffn,
  ],
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorCode(error) {
  return isObject(error) && typeof error.code === "string"
    ? error.code
    : "request_failed";
}

function isSafeCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Text values that end up on screen. Control characters are rejected because
 * firmware fields are line-oriented, not free-form markup.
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

function ipv4(value) {
  if (typeof value !== "string" || value.length > 15) return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let address = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    address = address * 256 + octet;
  }
  return address;
}

function ipv6(value) {
  if (
    typeof value !== "string" ||
    value.length > 45 ||
    !value.includes(":") ||
    value.includes(".") ||
    value.includes("%")
  ) {
    return null;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail =
    halves.length === 2 ? (halves[1] === "" ? [] : halves[1].split(":")) : [];
  for (const part of [...head, ...tail]) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
  }
  let parts;
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    parts = [...head, ...Array(missing).fill("0"), ...tail];
  } else {
    if (head.length !== 8) return null;
    parts = head;
  }
  return parts.reduce(
    (address, part) => (address << 16n) + BigInt(Number.parseInt(part, 16)),
    0n,
  );
}

function prefixLength(raw, max) {
  if (raw === null) return max;
  if (!/^(?:0|[1-9]\d{0,2})$/.test(raw)) return null;
  const value = Number(raw);
  return value <= max ? value : null;
}

/** Parse one IPv4/IPv6 CIDR. Unparsable values are dropped, never guessed. */
function parseCidr(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "" || value.length > 64) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const slash = value.indexOf("/");
  const address = slash === -1 ? value : value.slice(0, slash);
  const prefixRaw = slash === -1 ? null : value.slice(slash + 1);
  if (prefixRaw !== null && prefixRaw.includes("/")) return null;

  const v4 = ipv4(address);
  if (v4 !== null) {
    const prefix = prefixLength(prefixRaw, 32);
    if (prefix === null) return null;
    const size = 2 ** (32 - prefix);
    const start = Math.floor(v4 / size) * size;
    return { family: 4, prefix, start, end: start + size - 1, text: value };
  }

  const v6 = ipv6(address);
  if (v6 !== null) {
    const prefix = prefixLength(prefixRaw, 128);
    if (prefix === null) return null;
    const size = 1n << BigInt(128 - prefix);
    const start = (v6 / size) * size;
    return { family: 6, prefix, start, end: start + size - 1n, text: value };
  }

  return null;
}

function overlaps(cidr, ranges) {
  return ranges.some(([start, end]) => cidr.start <= end && cidr.end >= start);
}

function isCgnat(address) {
  return address >= 0x64400000 && address <= 0x647fffff;
}

function normalizeAllowedIps(raw) {
  if (raw === undefined) return { ok: true, ips: [] };
  if (!Array.isArray(raw) || raw.length > MAX_ALLOWED_IPS * 2) {
    return { ok: false, ips: [] };
  }
  const ips = [];
  for (const entry of raw) {
    const cidr = parseCidr(entry);
    if (!cidr) continue;
    if (ips.length < MAX_ALLOWED_IPS) ips.push(cidr);
  }
  return { ok: true, ips };
}

function unavailableWireguard(observedAtMs) {
  return {
    available: false,
    enabled: false,
    manageable: false,
    interface: null,
    peerCount: 0,
    peers: [],
    observedAtMs,
  };
}

/**
 * Validate one `wireguard.status` result.
 *
 * Required when available: `enabled` and `manageable` booleans. Peers are
 * optional; malformed entries are dropped and the list is capped. No keys,
 * endpoints or tokens are copied into the result.
 *
 * @returns {object|null} normalized status, or null when untrusted
 */
export function parseWireguardStatus(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  const observedAtMs = timestampMs(raw.observedAt);
  if (raw.available === false) return unavailableWireguard(observedAtMs);

  if (typeof raw.enabled !== "boolean" || typeof raw.manageable !== "boolean") {
    return null;
  }
  const iface = displayText(raw.interface);
  if (raw.enabled && !iface) {
    // An enabled interface without a verifiable name is substituted evidence.
    return null;
  }
  const peerRows = raw.peers === undefined ? [] : raw.peers;
  if (!Array.isArray(peerRows) || peerRows.length > MAX_PEERS * 4) return null;

  const peers = [];
  for (const entry of peerRows) {
    if (!isObject(entry)) continue;
    const allowed = normalizeAllowedIps(entry.allowedIps);
    if (!allowed.ok) continue;
    peers.push({
      name: displayText(entry.name) ?? "Peer",
      latestHandshakeSeconds: isSafeCount(entry.latestHandshakeSeconds)
        ? entry.latestHandshakeSeconds
        : null,
      rxBytes: isSafeCount(entry.rxBytes) ? entry.rxBytes : null,
      txBytes: isSafeCount(entry.txBytes) ? entry.txBytes : null,
      allowedIps: allowed.ips.map((cidr) => cidr.text),
      routedAll: allowed.ips.some((cidr) => cidr.prefix === 0),
      routedPrivate: allowed.ips.some((cidr) =>
        cidr.family === 4
          ? overlaps(cidr, IPV4_PRIVATE_RANGES)
          : overlaps(cidr, IPV6_PRIVATE_RANGES),
      ),
    });
    if (peers.length >= MAX_PEERS) break;
  }

  return {
    available: true,
    enabled: raw.enabled,
    manageable: raw.manageable,
    interface: iface,
    peerCount: peers.length,
    peers,
    observedAtMs,
  };
}

function unavailableAdguard(observedAtMs) {
  return {
    available: false,
    running: false,
    protectionEnabled: false,
    manageable: false,
    totalQueries: null,
    blockedQueries: null,
    upstreamCount: null,
    version: null,
    observedAtMs,
  };
}

/**
 * Validate one `adguard.status` result.
 *
 * `manageable` only means "DNS filtering can be toggled". It never means the
 * DNS listener may be stopped: that would break LAN name resolution.
 *
 * @returns {object|null} normalized status, or null when untrusted
 */
export function parseAdguardStatus(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  const observedAtMs = timestampMs(raw.observedAt);
  if (raw.available === false) return unavailableAdguard(observedAtMs);

  if (
    typeof raw.running !== "boolean" ||
    typeof raw.protectionEnabled !== "boolean" ||
    typeof raw.manageable !== "boolean"
  ) {
    return null;
  }
  // A stopped service cannot be filtering; inconsistent evidence is refused.
  if (!raw.running && raw.protectionEnabled) return null;

  let totalQueries = isSafeCount(raw.totalQueries) ? raw.totalQueries : null;
  let blockedQueries = isSafeCount(raw.blockedQueries)
    ? raw.blockedQueries
    : null;
  if (
    totalQueries !== null &&
    blockedQueries !== null &&
    blockedQueries > totalQueries
  ) {
    totalQueries = null;
    blockedQueries = null;
  }

  return {
    available: true,
    running: raw.running,
    protectionEnabled: raw.protectionEnabled,
    manageable: raw.running && raw.manageable,
    totalQueries,
    blockedQueries,
    upstreamCount: isSafeCount(raw.upstreamCount)
      ? raw.upstreamCount
      : null,
    version: displayText(raw.version),
    observedAtMs,
  };
}

function unavailableTailscale(observedAtMs) {
  return {
    available: false,
    running: false,
    authenticated: false,
    state: "unavailable",
    backendState: null,
    ipv4: null,
    exitNode: null,
    exitNodes: [],
    observedAtMs,
  };
}

function normalizeExitNodes(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_EXIT_NODES * 4) return null;
  const seen = new Set();
  const nodes = [];
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    if (typeof entry.key !== "string" || !KEY_PATTERN.test(entry.key)) continue;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    nodes.push({
      key: entry.key,
      name: displayText(entry.name) ?? "Exit node",
      location: displayText(entry.location),
    });
    if (nodes.length >= MAX_EXIT_NODES) break;
  }
  return nodes;
}

/**
 * Validate one `tailscale.status` result.
 *
 * When authenticated, the reported IP must be a Tailscale CGNAT address
 * (100.64.0.0/10); any other address is treated as substituted evidence. Auth
 * URLs, tokens and node keys beyond the bounded selectable list are ignored.
 *
 * @returns {object|null} normalized status, or null when untrusted
 */
export function parseTailscaleStatus(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  const observedAtMs = timestampMs(raw.observedAt);
  if (raw.available === false) return unavailableTailscale(observedAtMs);

  if (
    typeof raw.running !== "boolean" ||
    typeof raw.authenticated !== "boolean"
  ) {
    return null;
  }
  // A stopped daemon cannot be authenticated; inconsistent evidence is refused.
  if (!raw.running && raw.authenticated) return null;
  // An exit node cannot be in use without an authenticated tailnet.
  if (
    !raw.authenticated &&
    raw.exitNode !== undefined &&
    raw.exitNode !== null
  ) {
    return null;
  }

  let address = null;
  if (raw.authenticated) {
    const parsed = ipv4(raw.ipv4);
    if (parsed === null || !isCgnat(parsed)) return null;
    address = raw.ipv4;
  }

  const exitNodes = normalizeExitNodes(raw.exitNodes);
  if (!exitNodes) return null;

  let exitNode = null;
  if (raw.exitNode !== undefined && raw.exitNode !== null) {
    if (!isObject(raw.exitNode)) return null;
    const key =
      typeof raw.exitNode.key === "string" && KEY_PATTERN.test(raw.exitNode.key)
        ? raw.exitNode.key
        : null;
    if (!key) return null;
    exitNode = {
      key,
      name: displayText(raw.exitNode.name) ?? "Exit node",
    };
    if (!exitNodes.some((node) => node.key === key)) {
      exitNodes.unshift(exitNode);
      exitNodes.length = Math.min(exitNodes.length, MAX_EXIT_NODES);
    }
  }

  const state = !raw.running
    ? "stopped"
    : raw.authenticated
      ? "authenticated"
      : "needs_login";

  return {
    available: true,
    running: raw.running,
    authenticated: raw.authenticated,
    state,
    backendState: displayText(raw.backendState),
    ipv4: address,
    exitNode,
    exitNodes,
    observedAtMs,
  };
}

/** Schema-checked body for `tailscale.exit.select`; null if the key is invalid. */
export function exitNodeSelectBody(key) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) return null;
  return { nodeKey: key };
}

const CONFLICT_DEFINITIONS = Object.freeze({
  remote_access_overlap: {
    severity: "warning",
    title: "Two remote-access services are active",
    detail:
      "WireGuard and Tailscale are both running. Confirm only the access you intend is exposed.",
  },
  exit_node_with_wireguard: {
    severity: "conflict",
    title: "Exit node conflicts with WireGuard",
    detail:
      "Turn off WireGuard before using a Tailscale exit node, or clear the exit node first.",
  },
  full_tunnel_peer: {
    severity: "warning",
    title: "A WireGuard peer routes all traffic",
    detail:
      "A peer is configured as a full tunnel. Family LAN traffic stays local; remote traffic may use that peer.",
  },
  private_route_peer: {
    severity: "warning",
    title: "A WireGuard peer routes a private network",
    detail:
      "Confirm the peer's private subnet is not this home LAN before relying on it.",
  },
});

/**
 * Safe conflict detection for the three services. Returns static, bounded
 * notices; no firmware text is interpolated.
 */
export function detectConflicts({
  wireguard = null,
  tailscale = null,
} = {}) {
  const conflicts = [];
  const wireguardOn =
    Boolean(wireguard) && wireguard.available === true && wireguard.enabled;
  const tailscaleOn =
    Boolean(tailscale) &&
    tailscale.available === true &&
    tailscale.running === true &&
    tailscale.authenticated === true;
  const exitActive = Boolean(tailscale && tailscale.exitNode);

  if (wireguardOn && exitActive) {
    conflicts.push({
      id: "exit_node_with_wireguard",
      ...CONFLICT_DEFINITIONS.exit_node_with_wireguard,
    });
  }
  if (wireguardOn && tailscaleOn) {
    conflicts.push({
      id: "remote_access_overlap",
      ...CONFLICT_DEFINITIONS.remote_access_overlap,
    });
  }
  if (wireguardOn) {
    if (wireguard.peers.some((peer) => peer.routedAll)) {
      conflicts.push({
        id: "full_tunnel_peer",
        ...CONFLICT_DEFINITIONS.full_tunnel_peer,
      });
    }
    if (wireguard.peers.some((peer) => peer.routedPrivate)) {
      conflicts.push({
        id: "private_route_peer",
        ...CONFLICT_DEFINITIONS.private_route_peer,
      });
    }
  }
  return conflicts;
}

export function hasBlockingConflict(conflicts) {
  return (
    Array.isArray(conflicts) &&
    conflicts.some((item) => item.severity === "conflict")
  );
}

const SERVICE_SPECS = Object.freeze({
  wireguard: {
    operation: SERVICE_OPERATIONS.WIREGUARD_STATUS,
    parse: parseWireguardStatus,
  },
  adguard: {
    operation: SERVICE_OPERATIONS.ADGUARD_STATUS,
    parse: parseAdguardStatus,
  },
  tailscale: {
    operation: SERVICE_OPERATIONS.TAILSCALE_STATUS,
    parse: parseTailscaleStatus,
  },
});

function initialState() {
  return {
    phase: "signed_out",
    wireguard: null,
    adguard: null,
    tailscale: null,
    conflicts: [],
    lastUpdatedAt: null,
    errors: { wireguard: null, adguard: null, tailscale: null },
    stale: false,
    busy: false,
    actionError: null,
    actionTarget: null,
  };
}

function clonePeer(peer) {
  return { ...peer, allowedIps: [...peer.allowedIps] };
}

function cloneWireguard(status) {
  if (!status) return null;
  return { ...status, peers: status.peers.map(clonePeer) };
}

function cloneTailscale(status) {
  if (!status) return null;
  return {
    ...status,
    exitNode: status.exitNode ? { ...status.exitNode } : null,
    exitNodes: status.exitNodes.map((node) => ({ ...node })),
  };
}

/**
 * Session-gated monitor for WireGuard, AdGuard Home and Tailscale.
 *
 * `isSignedIn` is the dashboard's server-confirmed state (`phase === "ready"`).
 * A false or throwing predicate makes every method fail closed without calling
 * the API. Mutations are only reachable from an explicit user action, require
 * verified manageable state, and are confirmed with a fresh status read; the
 * monitor never reports an optimistic change.
 */
export function createServiceMonitor({
  api,
  isSignedIn = () => false,
  now = () => Date.now(),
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
  }

  function refuse(service, code) {
    state.actionError = code;
    state.actionTarget = service;
    return { ok: false, code };
  }

  function recomputeConflicts() {
    state.conflicts = detectConflicts(state);
  }

  function snapshot() {
    return {
      phase: state.phase,
      wireguard: cloneWireguard(state.wireguard),
      adguard: state.adguard ? { ...state.adguard } : null,
      tailscale: cloneTailscale(state.tailscale),
      conflicts: state.conflicts.map((conflict) => ({ ...conflict })),
      lastUpdatedAt: state.lastUpdatedAt,
      errors: { ...state.errors },
      stale: state.stale,
      busy: state.busy,
      actionError: state.actionError,
      actionTarget: state.actionTarget,
    };
  }

  /**
   * @returns {"ok"|"error"|"session"} one read result without aborting the
   * other services unless the session itself is gone.
   */
  async function readService(service) {
    const spec = SERVICE_SPECS[service];
    let raw;
    try {
      raw = await api.runOperation(spec.operation);
    } catch (error) {
      const code = errorCode(error);
      if (SESSION_ERRORS.has(code) || CSRF_ERRORS.has(code)) {
        reset();
        return "session";
      }
      state.errors[service] = UNAVAILABLE_ERRORS.has(code)
        ? "unavailable"
        : "network_error";
      return "error";
    }

    const parsed = spec.parse(raw);
    if (!parsed) {
      state.errors[service] = "invalid_response";
      return "error";
    }
    state[service] = parsed;
    state.errors[service] = null;
    return "ok";
  }

  async function refresh() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };

    state.busy = true;
    state.actionError = null;
    state.actionTarget = null;
    let anyOk = false;
    try {
      for (const service of ["wireguard", "adguard", "tailscale"]) {
        const result = await readService(service);
        if (result === "session") {
          return { ok: false, code: "authentication_required" };
        }
        if (result === "ok") anyOk = true;
      }

      recomputeConflicts();
      if (anyOk) state.lastUpdatedAt = now();
      const hasData = Boolean(
        state.wireguard || state.adguard || state.tailscale,
      );
      state.phase = anyOk || hasData ? "ready" : "unavailable";
      state.stale = ["wireguard", "adguard", "tailscale"].some(
        (service) => state[service] && state.errors[service] !== null,
      );
      return { ok: anyOk, errors: { ...state.errors } };
    } finally {
      state.busy = false;
    }
  }

  /**
   * Common mutation path. `precondition` returns an error code to refuse
   * before any request; `confirm` checks the fresh post-mutation status.
   */
  async function mutate({ service, operation, body, precondition, confirm }) {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };
    const blocked = typeof precondition === "function" ? precondition() : null;
    if (blocked) return refuse(service, blocked);

    state.busy = true;
    state.actionError = null;
    state.actionTarget = service;
    try {
      try {
        await (body === undefined
          ? api.runOperation(operation)
          : api.runOperation(operation, body));
      } catch (error) {
        const code = errorCode(error);
        if (SESSION_ERRORS.has(code)) {
          reset();
          return { ok: false, code: "authentication_required" };
        }
        if (CSRF_ERRORS.has(code)) {
          state.actionError = "session_stale";
          return { ok: false, code: "session_stale" };
        }
        state.actionError = UNAVAILABLE_ERRORS.has(code)
          ? "unavailable"
          : "action_failed";
        return { ok: false, code: state.actionError };
      }

      // Fresh evidence only: a mutation is never reported from the old state.
      const read = await readService(service);
      if (read === "session") {
        return { ok: false, code: "authentication_required" };
      }
      if (read !== "ok") {
        state.actionError = "confirmation_failed";
        return { ok: false, code: "confirmation_failed" };
      }

      recomputeConflicts();
      state.lastUpdatedAt = now();
      state.phase = "ready";
      state.stale = Boolean(state[service]) && state.errors[service] !== null;
      if (!confirm(state[service])) {
        state.actionError = "confirmation_failed";
        return { ok: false, code: "confirmation_failed" };
      }
      return { ok: true };
    } finally {
      state.busy = false;
    }
  }

  async function toggleWireguard() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };
    const current = state.wireguard;
    if (!current || current.available !== true || current.manageable !== true) {
      return refuse("wireguard", "unavailable");
    }

    const target = !current.enabled;
    if (target && state.tailscale?.exitNode) {
      return refuse("wireguard", "conflict");
    }

    const result = await mutate({
      service: "wireguard",
      operation: target
        ? SERVICE_OPERATIONS.WIREGUARD_ENABLE
        : SERVICE_OPERATIONS.WIREGUARD_DISABLE,
      precondition: () => {
        const status = state.wireguard;
        return status && status.available === true && status.manageable === true
          ? null
          : "unavailable";
      },
      confirm: (status) => status.enabled === target,
    });
    if (!result.ok) return result;
    return { ok: true, enabled: target };
  }

  async function toggleAdguard() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };
    const current = state.adguard;
    if (!current || current.available !== true) {
      return refuse("adguard", "unavailable");
    }
    if (current.running !== true) {
      return refuse("adguard", "not_running");
    }
    if (current.manageable !== true) {
      return refuse("adguard", "unavailable");
    }

    const target = !current.protectionEnabled;
    const result = await mutate({
      service: "adguard",
      operation: target
        ? SERVICE_OPERATIONS.ADGUARD_PROTECTION_ENABLE
        : SERVICE_OPERATIONS.ADGUARD_PROTECTION_DISABLE,
      precondition: () => {
        const status = state.adguard;
        return status &&
          status.available === true &&
          status.running === true &&
          status.manageable === true
          ? null
          : "unavailable";
      },
      confirm: (status) => status.protectionEnabled === target,
    });
    if (!result.ok) return result;
    return { ok: true, protectionEnabled: target };
  }

  async function selectExitNode(key) {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };
    const current = state.tailscale;
    if (!current || current.available !== true) {
      return refuse("tailscale", "unavailable");
    }
    if (current.authenticated !== true) {
      return refuse("tailscale", "not_authenticated");
    }

    const node = current.exitNodes.find((entry) => entry.key === key);
    const body = exitNodeSelectBody(key);
    if (!node || !body) {
      return refuse("tailscale", "unknown_node");
    }
    if (current.exitNode?.key === key) {
      return {
        ok: true,
        unchanged: true,
        exitNode: { key: node.key, name: node.name },
      };
    }
    if (
      state.wireguard?.available === true &&
      state.wireguard.enabled === true
    ) {
      return refuse("tailscale", "conflict");
    }

    const result = await mutate({
      service: "tailscale",
      operation: SERVICE_OPERATIONS.TAILSCALE_EXIT_SELECT,
      body,
      precondition: () => {
        const status = state.tailscale;
        return status &&
          status.available === true &&
          status.authenticated === true
          ? null
          : "not_authenticated";
      },
      confirm: (status) => status.exitNode?.key === key,
    });
    if (!result.ok) return result;
    return { ok: true, exitNode: { ...state.tailscale.exitNode } };
  }

  async function clearExitNode() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };
    const current = state.tailscale;
    if (!current || current.available !== true) {
      return refuse("tailscale", "unavailable");
    }
    if (current.authenticated !== true) {
      return refuse("tailscale", "not_authenticated");
    }
    if (!current.exitNode) {
      return { ok: true, unchanged: true, exitNode: null };
    }

    const result = await mutate({
      service: "tailscale",
      operation: SERVICE_OPERATIONS.TAILSCALE_EXIT_CLEAR,
      precondition: () => {
        const status = state.tailscale;
        return status &&
          status.available === true &&
          status.authenticated === true
          ? null
          : "not_authenticated";
      },
      confirm: (status) => status.exitNode === null,
    });
    if (!result.ok) return result;
    return { ok: true, exitNode: null };
  }

  return {
    refresh,
    toggleWireguard,
    toggleAdguard,
    selectExitNode,
    clearExitNode,
    reset,
    getState: snapshot,
  };
}

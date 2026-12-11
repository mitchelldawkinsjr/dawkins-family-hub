/**
 * WS5 — Cinema and Little Sprouts family portal.
 *
 * This module is pure data and guidance text: no DOM, no storage, no logging,
 * no direct network access. The family page reaches the router only through
 * `api.runOperation`, so every live read passes the WS1 LAN guard, session,
 * CSRF, allowlist, and fresh capability probe.
 *
 * Exactly one read-only operation is expected from the wiring stream (contract
 * in web/README.md):
 *
 *   media.status   USB storage health plus the Cinema SMB/DLNA share names
 *
 * There is deliberately no mutation: this stream never starts, stops, restarts
 * or reconfigures SMB, DLNA, USB storage or the Little Sprouts game server.
 * Unsupported firmware (`available: false`), malformed evidence and unknown
 * storage states fail closed. The instruction text stays usable without a
 * session and without the operation.
 *
 * The SMB server address is never taken from firmware. The page uses the
 * hostname the family already used to reach the portal, so a hostile response
 * cannot inject a remote URL into the instructions.
 */

export const MEDIA_STATUS_OPERATION = "media.status";

/** Hard bounds so a hostile or buggy response cannot grow the page. */
export const MAX_VOLUMES = 8;

const MAX_TEXT = 80;

const USB_STATES = new Set(["ready", "empty", "unavailable"]);

const FILESYSTEMS = new Set([
  "ext2",
  "ext3",
  "ext4",
  "btrfs",
  "xfs",
  "vfat",
  "exfat",
  "ntfs",
  "hfsplus",
  "f2fs",
  "unknown",
]);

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

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafeCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function errorCode(error) {
  return isObject(error) && typeof error.code === "string"
    ? error.code
    : "request_failed";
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

function filesystem(value) {
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  return FILESYSTEMS.has(normalized) ? normalized : "unknown";
}

function normalizeVolume(raw) {
  if (!isObject(raw)) return null;
  const freeBytes = isSafeCount(raw.freeBytes) ? raw.freeBytes : null;
  const totalBytes = isSafeCount(raw.totalBytes) ? raw.totalBytes : null;
  if (freeBytes === null || totalBytes === null) return null;
  // Free space can never exceed total space; this is untrusted evidence.
  if (freeBytes > totalBytes) return null;
  if (typeof raw.readOnly !== "boolean") return null;
  return {
    label: displayText(raw.label) ?? "USB storage",
    filesystem: filesystem(raw.filesystem),
    freeBytes,
    totalBytes,
    readOnly: raw.readOnly,
  };
}

function normalizeUsb(raw) {
  if (!isObject(raw) || !USB_STATES.has(raw.state)) return null;
  const rows = raw.volumes === undefined ? [] : raw.volumes;
  if (!Array.isArray(rows) || rows.length > MAX_VOLUMES) return null;

  const volumes = [];
  for (const row of rows) {
    const volume = normalizeVolume(row);
    // A partially readable volume set is not verified evidence: refuse the
    // whole reading instead of hiding a full or read-only Cinema drive.
    if (!volume) return null;
    volumes.push(volume);
  }

  if (raw.state === "ready" && volumes.length === 0) return null;
  if (raw.state !== "ready" && volumes.length > 0) return null;
  return { state: raw.state, volumes };
}

function normalizeShare(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  if (raw.available === false) return { available: false, share: null };
  const share = displayText(raw.share);
  if (!share) return null;
  return { available: true, share };
}

function normalizeDlna(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  if (raw.available === false) return { available: false, name: null };
  const name = displayText(raw.name);
  if (!name) return null;
  return { available: true, name };
}

function unavailableMedia(observedAtMs) {
  return {
    available: false,
    observedAtMs,
    usb: { state: "unavailable", volumes: [] },
    cinema: {
      smb: { available: false, share: null },
      dlna: { available: false, name: null },
    },
  };
}

/**
 * Validate one `media.status` result.
 *
 * Required: `available`. When available, `usb.state` must be a known state and
 * the Cinema `smb`/`dlna` objects must each say whether they are available. A
 * share name is required only when that transport is available. Partial or
 * inconsistent evidence is refused rather than rendered.
 *
 * @returns {object|null} normalized media status, or null when untrusted
 */
export function parseMediaStatus(raw) {
  if (!isObject(raw) || typeof raw.available !== "boolean") return null;
  const observedAtMs = timestampMs(raw.observedAt);
  if (raw.available === false) return unavailableMedia(observedAtMs);

  const usb = normalizeUsb(raw.usb);
  if (!usb) return null;
  if (!isObject(raw.cinema)) return null;
  const smb = normalizeShare(raw.cinema.smb);
  const dlna = normalizeDlna(raw.cinema.dlna);
  if (!smb || !dlna) return null;

  return {
    available: true,
    observedAtMs,
    usb,
    cinema: { smb, dlna },
  };
}

/**
 * Normalize the page hostname used for the SMB instructions. The value comes
 * from the browser's own origin, never from a firmware response.
 */
export function normalizeHost(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 64) return null;
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(trimmed)) return null;
  return trimmed;
}

function hostForUrl(host) {
  if (!host) return null;
  if (host.startsWith("[") || !host.includes(":")) return host;
  return `[${host}]`;
}

/**
 * Server details shared by the four app instruction blocks. `smbUrl` is built
 * only from the page host plus the verified share name; it never embeds a
 * firmware-supplied URL.
 */
export function buildServerDetails({ media = null, host = null } = {}) {
  const normalizedHost = normalizeHost(host);
  const share =
    media && media.available && media.cinema.smb.available
      ? media.cinema.smb.share
      : null;
  const dlnaName =
    media && media.available && media.cinema.dlna.available
      ? media.cinema.dlna.name
      : null;
  return {
    host: normalizedHost,
    share,
    dlnaName,
    smbAvailable: share !== null,
    dlnaAvailable: dlnaName !== null,
    smbUrl:
      share !== null && normalizedHost !== null
        ? `smb://${hostForUrl(normalizedHost)}/${encodeURIComponent(share)}`
        : null,
  };
}

export const CINEMA_APPS = Object.freeze([
  Object.freeze({
    id: "kodi",
    label: "Kodi",
    transport: "SMB (or DLNA as a fallback)",
  }),
  Object.freeze({ id: "infuse", label: "Infuse", transport: "SMB" }),
  Object.freeze({
    id: "roku",
    label: "Roku",
    transport: "DLNA via Roku Media Player",
  }),
  Object.freeze({
    id: "vlc",
    label: "VLC",
    transport: "SMB or DLNA",
  }),
]);

function smbTarget(details) {
  if (details.smbUrl) return details.smbUrl;
  if (details.share) return details.share;
  return "the Cinema share shown on the hub";
}

function dlnaTarget(details) {
  return details.dlnaName ?? "the Cinema DLNA server shown on the hub";
}

/**
 * Concrete, app-specific steps. When firmware does not report a share, the
 * steps keep the generic instruction instead of inventing a server name.
 */
export function buildCinemaInstructions(details) {
  const target = smbTarget(details);
  const dlna = dlnaTarget(details);
  const smbNote = details.smbAvailable
    ? ""
    : " If SMB is not listed on this firmware, use the DLNA server instead.";
  const dlnaNote = details.dlnaAvailable
    ? ""
    : " If DLNA is not listed, ask the owner which Cinema service is enabled.";

  return [
    {
      id: "kodi",
      label: "Kodi",
      transport: CINEMA_APPS[0].transport,
      steps: [
        "Open Videos → Files → Add videos… → Browse.",
        "Choose Add network location…, then Protocol: Windows network (SMB).",
        `Server address: ${target}. Shared folder: ${
          details.share ?? "the Cinema folder"
        }. Leave the username and password blank unless the owner set one.`,
        "Select OK, then browse to the Cinema folder. Kodi can also list the same library under UPnP/DLNA.",
      ],
      note: smbNote,
    },
    {
      id: "infuse",
      label: "Infuse",
      transport: CINEMA_APPS[1].transport,
      steps: [
        "Open Infuse → Add Files… → SMB.",
        `Address: ${target}. Share: ${details.share ?? "Cinema"}.`,
        "Connect as Guest unless the owner added a password, then save and let Infuse index the share.",
      ],
      note: smbNote,
    },
    {
      id: "roku",
      label: "Roku",
      transport: CINEMA_APPS[2].transport,
      steps: [
        "Install or open Roku Media Player on the Roku.",
        "Choose Videos, Music or Photos, then select the DLNA server named " + dlna + ".",
        "Roku Media Player does not browse SMB shares; keep the Roku on the same family Wi-Fi and refresh the list if the server is missing.",
      ],
      note: dlnaNote,
    },
    {
      id: "vlc",
      label: "VLC",
      transport: CINEMA_APPS[3].transport,
      steps: [
        "On desktop VLC choose Local Network → Windows network (SMB). On mobile VLC choose Network → SMB.",
        `Open ${target} and browse to the Cinema folder.`,
        "VLC also discovers the same library under Local Network → UPnP/DLNA.",
      ],
      note: smbNote,
    },
  ];
}

/**
 * Same-Wi-Fi Little Sprouts guidance. This is text only: the portal cannot
 * restart, reset or reconfigure the room or the game server.
 */
export function buildSproutsGuidance(connectivity = null) {
  const lan = connectivity?.lan ?? "unknown";
  const internet = connectivity?.internet ?? "unknown";
  const steps = [
    "Join every device to the family Wi-Fi first; the printed Wi-Fi QR from the hub is the most reliable way to add a new device.",
    "Open Little Sprouts and choose the family room shown on another family device.",
    "If the room is missing, confirm every device is on the same family Wi-Fi network, then reopen Little Sprouts.",
    "Nothing here restarts the game server or changes rooms: the room keeps running on the LAN.",
  ];

  if (lan === "down") {
    return {
      status: "lan_down",
      tone: "bad",
      headline: "Family Wi-Fi is down",
      detail:
        "The router's LAN is down, so devices cannot discover the Little Sprouts room or the Cinema server. Reconnect the family Wi-Fi, then reopen the room.",
      steps,
    };
  }

  if (internet === "offline") {
    return {
      status: "offline_ready",
      tone: "good",
      headline: "Offline play is ready",
      detail:
        "Internet is offline, but the family Wi-Fi is up. The Little Sprouts room and Cinema stay on the local network and keep working.",
      steps,
    };
  }

  if (internet === "online") {
    return {
      status: "online",
      tone: "good",
      headline: "Play on the family Wi-Fi",
      detail:
        "The room stays local and does not need internet, even while internet is available.",
      steps,
    };
  }

  return {
    status: "unknown",
    tone: "muted",
    headline: "Play on the family Wi-Fi",
    detail:
      "Room discovery stays on the local network. Live network status is unavailable right now; the instructions below still apply.",
    steps,
  };
}

/** Printed-QR-first join guidance. The portal never renders a QR or password. */
export function buildJoinGuidance() {
  return {
    headline: "Join the family Wi-Fi before opening an app",
    qrRecommendation:
      "Print the Wi-Fi QR from the hub dashboard and keep it with the TV or tablet. A printed code is the most reliable way to join a new device.",
    steps: [
      "On the hub dashboard, open Share the Wi-Fi and print the QR code.",
      "On the new device, scan the printed QR or enter the family Wi-Fi name and password by hand.",
      "Stay on the family Wi-Fi: Cinema and Little Sprouts do not need internet.",
    ],
  };
}

function initialState() {
  return {
    phase: "signed_out",
    media: null,
    error: null,
    lastUpdatedAt: null,
    stale: false,
    busy: false,
  };
}

function cloneMedia(media) {
  if (!media) return null;
  return {
    ...media,
    usb: {
      state: media.usb.state,
      volumes: media.usb.volumes.map((volume) => ({ ...volume })),
    },
    cinema: {
      smb: { ...media.cinema.smb },
      dlna: { ...media.cinema.dlna },
    },
  };
}

/**
 * Session-gated read monitor for the family portal.
 *
 * `isSignedIn` is the server-confirmed session state established by
 * `GET /api/session`. When it is false the monitor returns
 * `authentication_required` without calling the API, so a stale timer can never
 * produce an unauthenticated request. There are no mutation methods.
 */
export function createMediaMonitor({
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

  function snapshot() {
    return {
      phase: state.phase,
      media: cloneMedia(state.media),
      error: state.error,
      lastUpdatedAt: state.lastUpdatedAt,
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
      state.phase = state.media ? "ready" : "unavailable";
      state.stale = Boolean(state.media);
      return { ok: false, code: "unavailable" };
    }
    state.error = "network_error";
    state.phase = state.media ? "ready" : "unavailable";
    state.stale = Boolean(state.media);
    return { ok: false, code: "network_error" };
  }

  async function refresh() {
    if (!authenticated()) {
      reset();
      return { ok: false, code: "authentication_required" };
    }
    if (state.busy) return { ok: false, code: "busy" };

    state.busy = true;
    if (!state.media) state.phase = "loading";
    try {
      let raw;
      try {
        raw = await api.runOperation(MEDIA_STATUS_OPERATION);
      } catch (error) {
        return fail(error);
      }

      const media = parseMediaStatus(raw);
      if (!media) {
        // Substituted or malformed evidence: keep the last verified reading,
        // mark it stale, and never render the payload.
        state.error = "invalid_response";
        state.stale = Boolean(state.media);
        if (!state.media) state.phase = "unavailable";
        return { ok: false, code: "invalid_response" };
      }

      state.media = media;
      state.error = null;
      state.stale = false;
      state.phase = "ready";
      state.lastUpdatedAt = now();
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

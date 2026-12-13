// Dawkins Family Hub — travel companion core.
// Single definition of the local-first trip data model, storage limits and
// conflict policy. This module is imported by the browser app AND by the
// reference server (server/travel/*), so client and server always agree.
// Pure ES module: no Node-only or browser-only APIs at import time.

export const SCHEMA_VERSION = 1;

// Shared limits (see docs/travel/architecture.md "Storage limits").
export const LIMITS = {
  maxRecordBytes: 16 * 1024, // one envelope (JSON bytes)
  maxRecordsPerFamily: 2000, // server-side family store cap (live records)
  maxPushBatch: 50, // records per push request
  maxChangelogEntries: 10000, // server pull log length before eviction
  maxPullPage: 500, // records per pull response
  clientOutboxCap: 500, // offline queue length on a device
  maxQuarantineEntries: 200, // unreadable/future records kept aside on a device
};

export const ROLES = ["parent", "child"];

// Enrollment codes are generated from an unambiguous alphabet (no I/L/O/0/1)
// and always have the shape TRV-XXXX-XXXX. Keep the validator in the shared
// module so the browser and the service cannot disagree.
export const ENROLL_CODE_RE = /^TRV-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

export function isValidEnrollCode(value) {
  return typeof value === "string" && ENROLL_CODE_RE.test(value);
}

export class RecordError extends Error {
  constructor(reason, details) {
    super(reason);
    this.name = "RecordError";
    this.reason = reason;
    this.details = details ?? null;
  }
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Itinerary and wallet records are additive within schema v1. Older builds
// quarantine a type they do not know (fail closed) instead of merging it, so a
// new type cannot corrupt an older device's cache. SCHEMA_VERSION stays 1
// because the envelope and merge rules did not change.
export const RECORD_TYPES = [
  "trip",
  "journal-entry",
  "packing-item",
  "itinerary-day",
  "itinerary-activity",
  "meeting-point",
  // WS3 — offline tickets, reservations and travel documents.
  "ticket",
  "reservation",
  "travel-document",
  // WS4 — family emergency contacts shown in the safety center.
  "emergency-contact",
  "check-in",
  // Travel M2 WS5 — packing lists and parent-authored one-way notices.
  "announcement",
];

// Closed enums keep the wallet renderable by every device. An unknown kind
// fails validation instead of being guessed at by the UI.
export const TICKET_KINDS = Object.freeze(["flight", "train", "bus", "ferry", "event", "parking", "other"]);
export const RESERVATION_KINDS = Object.freeze(["lodging", "car", "restaurant", "tour", "other"]);
export const DOCUMENT_KINDS = Object.freeze(["passport", "visa", "id-card", "insurance", "vaccination", "other"]);

// Sensitive values are stored because the wallet must work with no network,
// but the UI masks them until an explicit reveal. This list is the single
// definition shared by the renderer and the tests.
export const SENSITIVE_FIELDS = Object.freeze({
  ticket: Object.freeze(["confirmation"]),
  reservation: Object.freeze(["confirmation"]),
  "travel-document": Object.freeze(["number"]),
});

// An edit of a copy pulled without its sensitive keys (child/anonymous view)
// leaves a blank input absent instead of "", so the server keeps its value.
export function omitUnknownSensitive(type, fields, existing) {
  if (!existing || !existing.fields) return fields;
  const out = { ...fields };
  for (const key of SENSITIVE_FIELDS[type] || []) {
    if (!(key in existing.fields) && !out[key]) delete out[key];
  }
  return out;
}

// --- WS6 connectivity awareness -------------------------------------------
// The travel companion can see the *browser's* network, but it is not the
// router and must not pretend to be. LAN/Hub reachability comes from the
// service's own unauthenticated `/health` endpoint; the WAN uplink and the
// public internet are only reported when a *verified* provider interface
// supplies them. No such interface exists in this build, so they stay
// "unknown" and the UI says so instead of guessing. Starlink account
// credentials, dish IDs and provider URLs are deliberately absent: the app
// never asks for them and never stores them.

export const CONNECTIVITY_REVISION = 1;

export const UPLINK_KINDS = Object.freeze([
  "starlink-mini-ethernet",
  "starlink-mini-wifi",
  "ship-wifi",
  "cellular",
  "marina-wifi",
  "other",
]);

export const UPLINK_LABELS = Object.freeze({
  "starlink-mini-ethernet": "Starlink Mini · Ethernet",
  "starlink-mini-wifi": "Starlink Mini · Wi-Fi",
  "ship-wifi": "Ship Wi-Fi",
  cellular: "Cellular hotspot",
  "marina-wifi": "Marina or hotel Wi-Fi",
  other: "Other uplink",
});

const UPLINK_LOOKUP = new Map(UPLINK_KINDS.map((kind) => [kind, UPLINK_LABELS[kind]]));

// A Map keeps hostile keys such as "__proto__" and "constructor" from ever
// resolving to a prototype property.
export function normalizeUplinkKind(value) {
  if (typeof value !== "string") return null;
  const kind = value.trim();
  return UPLINK_LOOKUP.has(kind) ? kind : null;
}

export function uplinkLabel(value) {
  const kind = normalizeUplinkKind(value);
  return kind ? UPLINK_LOOKUP.get(kind) : "Not set";
}

export function usesStarlinkMini(value) {
  const kind = normalizeUplinkKind(value);
  return kind === "starlink-mini-ethernet" || kind === "starlink-mini-wifi";
}

// The honest status for this build. `supported: false` is not an error state:
// it means the router firmware has no verified Starlink interface, so the
// only correct answer is "not available here". A later workstream can replace
// this constant only after adding a verified adapter and tests.
export const STARLINK_PROVIDER_STATUS = Object.freeze({
  supported: false,
  reason: "no_verified_interface",
  label: "Starlink Mini status is not available on this build",
  detail:
    "This app has no verified interface to the dish, so it shows no signal, data use or account details. Check the Starlink app; never enter Starlink credentials here.",
});

// Connectivity dependency list shown in the connection sheet. Local media and
// downloaded travel data survive an uplink loss; sync, Tailscale and external
// services do not.
export const CONNECTIVITY_DEPENDENCIES = Object.freeze([
  Object.freeze({
    service: "Downloaded travel tools",
    needs: "nothing",
    detail: "Itinerary, tickets, documents, safety and packing stay on this device.",
  }),
  Object.freeze({
    service: "Family sync",
    needs: "family-hub",
    detail: "New changes share when this phone reaches the travel router's LAN.",
  }),
  Object.freeze({
    service: "Cinema and Little Sprouts",
    needs: "family-hub",
    detail: "They play on the travel router's Wi-Fi without an internet uplink.",
  }),
  Object.freeze({
    service: "Tailscale and external services",
    needs: "internet",
    detail: "They need a working uplink to the internet; they are not local.",
  }),
]);

const LINK_STATES = Object.freeze(["up", "down", "unknown"]);

export function normalizeLinkState(value) {
  return LINK_STATES.includes(value) ? value : "unknown";
}

// Derive the three independent layers the dashboard must show:
//   1. the family hub on the LAN (probed, not assumed);
//   2. the WAN uplink (unknown without a verified provider);
//   3. the public internet (unknown without a remote probe).
// A forged provider argument is ignored entirely, so substituted evidence can
// never turn "unknown" into "up".
export function deriveConnectivity({ online = null, hub = "unknown", uplink = null } = {}) {
  const phone = online === true ? "up" : online === false ? "down" : "unknown";
  const hubState = phone === "down" ? "down" : normalizeLinkState(hub);
  const kind = normalizeUplinkKind(uplink);
  const starlink = usesStarlinkMini(kind);

  let headline;
  if (phone === "down") headline = "This phone is offline — saved travel tools still work.";
  else if (hubState === "down") headline = "Family hub not reachable — saved travel tools still work.";
  else if (hubState === "up") headline = "Family hub reachable. Uplink and internet are not reported by this build.";
  else headline = "Checking the family network.";

  const layers = [
    {
      key: "lan",
      label: "Family hub (LAN)",
      state: hubState,
      detail:
        hubState === "up"
          ? "The travel service answered on this network."
          : hubState === "down"
            ? "The travel service did not answer; cached trips and documents still render."
            : "Not checked yet — tap Check again.",
    },
    {
      key: "wan",
      label: "Uplink (WAN)",
      state: "unknown",
      detail: starlink
        ? `${uplinkLabel(kind)} is the planned uplink. ${STARLINK_PROVIDER_STATUS.detail}`
        : kind
          ? `${uplinkLabel(kind)} is the planned uplink. This browser cannot read the router's WAN link.`
          : "No planned uplink is set on the trip. This browser cannot read the router's WAN link.",
    },
    {
      key: "internet",
      label: "Internet",
      state: "unknown",
      detail:
        phone === "down"
          ? "Airplane mode or no network. Everything downloaded here stays available."
          : "Not verified on this build. This app never assumes a ship or Starlink uplink is online.",
    },
  ];

  return { revision: CONNECTIVITY_REVISION, phone, headline, layers, provider: STARLINK_PROVIDER_STATUS };
}

// --- WS4 safety center: country reference ----------------------------------
// A small, curated offline reference for the ports this family actually visits
// (the Mediterranean and the western Caribbean). It is static data and is
// never fetched, so the safety center works with the WAN down. It is a
// convenience snapshot, not an authority: numbers and entry rules change, the
// UI tells the traveller to confirm the number posted in the cabin or hotel,
// and an unknown country fails closed (the safety center shows no numbers
// rather than guessing one).
//
// Additive within schema v1: a trip gains an optional `countryCode` and the
// `emergency-contact` record type is new. An older build tolerates the extra
// trip field and quarantines the unknown record type, so nothing is corrupted.

export const COUNTRY_REFERENCE_REVISION = 1;

const COUNTRY_ROWS = [
  {
    iso2: "US",
    name: "United States",
    region: "North America",
    emergency: { general: "911" },
    dialCode: "+1",
    currency: "USD",
    drivingSide: "right",
    plugTypes: ["A", "B"],
    voltage: 120,
    timeZones: ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"],
    languages: ["English"],
    note: "911 reaches police, fire and ambulance from any phone.",
  },
  {
    iso2: "CA",
    name: "Canada",
    region: "North America",
    emergency: { general: "911" },
    dialCode: "+1",
    currency: "CAD",
    drivingSide: "right",
    plugTypes: ["A", "B"],
    voltage: 120,
    timeZones: ["America/St_Johns", "America/Halifax", "America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver"],
    languages: ["English", "French"],
    note: "",
  },
  {
    iso2: "MX",
    name: "Mexico",
    region: "North America",
    emergency: { general: "911" },
    dialCode: "+52",
    currency: "MXN",
    drivingSide: "right",
    plugTypes: ["A", "B"],
    voltage: 127,
    timeZones: ["America/Mexico_City", "America/Tijuana"],
    languages: ["Spanish"],
    note: "",
  },
  {
    iso2: "BS",
    name: "Bahamas",
    region: "Caribbean",
    emergency: { general: "911" },
    dialCode: "+1 242",
    currency: "BSD",
    drivingSide: "left",
    plugTypes: ["A", "B"],
    voltage: 120,
    timeZones: ["America/Nassau"],
    languages: ["English"],
    note: "",
  },
  {
    iso2: "PR",
    name: "Puerto Rico",
    region: "Caribbean",
    emergency: { general: "911" },
    dialCode: "+1 787",
    currency: "USD",
    drivingSide: "right",
    plugTypes: ["A", "B"],
    voltage: 120,
    timeZones: ["America/Puerto_Rico"],
    languages: ["Spanish", "English"],
    note: "",
  },
  {
    iso2: "DO",
    name: "Dominican Republic",
    region: "Caribbean",
    emergency: { general: "911" },
    dialCode: "+1 809",
    currency: "DOP",
    drivingSide: "right",
    plugTypes: ["A", "B"],
    voltage: 110,
    timeZones: ["America/Santo_Domingo"],
    languages: ["Spanish"],
    note: "",
  },
  {
    iso2: "KY",
    name: "Cayman Islands",
    region: "Caribbean",
    emergency: { general: "911" },
    dialCode: "+1 345",
    currency: "KYD",
    drivingSide: "left",
    plugTypes: ["A", "B"],
    voltage: 120,
    timeZones: ["America/Cayman"],
    languages: ["English"],
    note: "",
  },
  {
    iso2: "MT",
    name: "Malta",
    region: "Mediterranean",
    emergency: { general: "112" },
    dialCode: "+356",
    currency: "EUR",
    drivingSide: "left",
    plugTypes: ["G"],
    voltage: 230,
    timeZones: ["Europe/Malta"],
    languages: ["Maltese", "English"],
    note: "112 is the single European emergency number.",
  },
  {
    iso2: "GB",
    name: "United Kingdom",
    region: "Europe",
    emergency: { general: "999" },
    dialCode: "+44",
    currency: "GBP",
    drivingSide: "left",
    plugTypes: ["G"],
    voltage: 230,
    timeZones: ["Europe/London"],
    languages: ["English"],
    note: "112 also reaches the same emergency service.",
  },
  {
    iso2: "FR",
    name: "France",
    region: "Europe",
    emergency: { general: "112", police: "17", ambulance: "15", fire: "18" },
    dialCode: "+33",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "E"],
    voltage: 230,
    timeZones: ["Europe/Paris"],
    languages: ["French"],
    note: "",
  },
  {
    iso2: "ES",
    name: "Spain",
    region: "Europe",
    emergency: { general: "112" },
    dialCode: "+34",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Madrid"],
    languages: ["Spanish"],
    note: "112 is the single European emergency number.",
  },
  {
    iso2: "IT",
    name: "Italy",
    region: "Europe",
    emergency: { general: "112", police: "113", ambulance: "118", fire: "115" },
    dialCode: "+39",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F", "L"],
    voltage: 230,
    timeZones: ["Europe/Rome"],
    languages: ["Italian"],
    note: "",
  },
  {
    iso2: "PT",
    name: "Portugal",
    region: "Europe",
    emergency: { general: "112" },
    dialCode: "+351",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Lisbon"],
    languages: ["Portuguese"],
    note: "112 is the single European emergency number.",
  },
  {
    iso2: "GR",
    name: "Greece",
    region: "Europe",
    emergency: { general: "112", police: "100", ambulance: "166", fire: "199" },
    dialCode: "+30",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Athens"],
    languages: ["Greek"],
    note: "",
  },
  {
    iso2: "HR",
    name: "Croatia",
    region: "Europe",
    emergency: { general: "112", police: "192", ambulance: "194", fire: "193" },
    dialCode: "+385",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Zagreb"],
    languages: ["Croatian"],
    note: "",
  },
  {
    iso2: "NL",
    name: "Netherlands",
    region: "Europe",
    emergency: { general: "112" },
    dialCode: "+31",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Amsterdam"],
    languages: ["Dutch"],
    note: "112 is the single European emergency number.",
  },
  {
    iso2: "DE",
    name: "Germany",
    region: "Europe",
    emergency: { general: "112", police: "110" },
    dialCode: "+49",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "F"],
    voltage: 230,
    timeZones: ["Europe/Berlin"],
    languages: ["German"],
    note: "",
  },
  {
    iso2: "BE",
    name: "Belgium",
    region: "Europe",
    emergency: { general: "112", police: "101" },
    dialCode: "+32",
    currency: "EUR",
    drivingSide: "right",
    plugTypes: ["C", "E"],
    voltage: 230,
    timeZones: ["Europe/Brussels"],
    languages: ["Dutch", "French", "German"],
    note: "",
  },
];

function freezeCountry(entry) {
  return Object.freeze({
    ...entry,
    emergency: Object.freeze({ ...entry.emergency }),
    plugTypes: Object.freeze([...entry.plugTypes]),
    timeZones: Object.freeze([...entry.timeZones]),
    languages: Object.freeze([...entry.languages]),
  });
}

export const COUNTRY_REFERENCE = Object.freeze(COUNTRY_ROWS.map(freezeCountry));

// Map lookup (not an object) so a hostile key such as "__proto__" can never
// reach a prototype property.
const COUNTRY_BY_CODE = new Map();
for (const entry of COUNTRY_REFERENCE) COUNTRY_BY_CODE.set(entry.iso2, entry);

export const COUNTRY_CODES = Object.freeze(COUNTRY_REFERENCE.map((entry) => entry.iso2));

// ISO 3166-1 alpha-2 shape only. Unknown codes are accepted by the record
// validator (forward compatibility with a newer device) but the safety center
// fails closed when it has no reference for them.
export const COUNTRY_CODE_RE = /^[A-Z]{2}$/;

export function normalizeCountryCode(value) {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return COUNTRY_CODE_RE.test(code) ? code : null;
}

export function countryReference(value) {
  const code = normalizeCountryCode(value);
  return code ? COUNTRY_BY_CODE.get(code) || null : null;
}

// Ordered call rows for the safety center. Only complete, digit-only numbers
// are returned, so nothing renderable is ever fabricated from partial data.
const EMERGENCY_LABELS = Object.freeze([
  ["general", "Emergency"],
  ["police", "Police"],
  ["ambulance", "Ambulance"],
  ["fire", "Fire"],
]);

export function emergencyNumbers(entry) {
  if (!entry || typeof entry !== "object" || !entry.emergency || typeof entry.emergency !== "object") return [];
  const rows = [];
  for (const [key, label] of EMERGENCY_LABELS) {
    const number = entry.emergency[key];
    if (typeof number === "string" && /^[0-9]{2,7}$/.test(number)) rows.push({ key, label, number, tel: `tel:${number}` });
  }
  return rows;
}

// A dialable family number: optional leading +, digits, spaces, parentheses
// and dashes. Emergency short codes such as France's 17/15/18 are two digits,
// so two characters after the leading digit are allowed. The `tel:` href is
// rebuilt from digits only, so a stored value can never become a script or
// data URL.
export const EMERGENCY_PHONE_RE = /^\+?[0-9][0-9 ()-]{1,29}$/;

export function isValidEmergencyPhone(value) {
  return typeof value === "string" && EMERGENCY_PHONE_RE.test(value.trim());
}

export function toTelHref(value) {
  if (!isValidEmergencyPhone(value)) return null;
  const trimmed = value.trim();
  const digits = trimmed.replace(/[^0-9]/g, "");
  if (digits.length < 2) return null;
  return trimmed.startsWith("+") ? `tel:+${digits}` : `tel:${digits}`;
}

export const EMERGENCY_CONTACT_KINDS = Object.freeze(["family", "medical", "insurance", "embassy", "other"]);

// --- WS5 packing checklists and family notices -----------------------------
// A packing item is shared by the family, may be assigned to one enrolled
// device, and lives in one closed category. Categories cover packing and trip
// preparation so a parent can keep passports apart from swim gear.
//
// The same additive-within-v1 rule applies: an older build quarantines the
// `announcement` type and ignores the extra packing fields, so SCHEMA_VERSION
// stays 1 and no migration is required.
export const PACKING_CATEGORIES = Object.freeze([
  "documents",
  "clothing",
  "gear",
  "toiletries",
  "prep",
  "other",
]);

export const PACKING_CATEGORY_LABELS = Object.freeze({
  documents: "Documents & papers",
  clothing: "Clothing",
  gear: "Gear",
  toiletries: "Toiletries",
  prep: "Trip prep",
  other: "Other",
});

// Device ids are minted by the service as d_<24 hex>, but the validator only
// needs a safe, bounded token: no spaces, markup or control characters. An
// unknown but well-formed id still renders as "Family phone", never as HTML.
const PACKING_ASSIGNEE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function normalizePackingCategory(value) {
  return typeof value === "string" && PACKING_CATEGORIES.includes(value) ? value : null;
}

export function packingCategoryLabel(value) {
  const category = normalizePackingCategory(value);
  return category ? PACKING_CATEGORY_LABELS[category] : "Other";
}

export function isPackingAssignee(value) {
  return typeof value === "string" && PACKING_ASSIGNEE_RE.test(value);
}

// Deterministic checklist order shared by every device: category first, then
// unpacked before packed, then label, then id. Two devices that hold the same
// records always render the same list.
export function sortPackingItems(items) {
  return [...items].sort(
    (a, b) =>
      PACKING_CATEGORIES.indexOf(normalizePackingCategory(a.fields.category) || "other") -
        PACKING_CATEGORIES.indexOf(normalizePackingCategory(b.fields.category) || "other") ||
      Number(a.fields.packed === true) - Number(b.fields.packed === true) ||
      String(a.fields.label).localeCompare(String(b.fields.label)) ||
      String(a.id).localeCompare(String(b.id))
  );
}

// Newest notice first, with a deterministic fallback for a same-millisecond
// write. The UI never claims a notice was delivered; it only shows what this
// phone has cached.
export function sortAnnouncements(items) {
  return [...items].sort(
    (a, b) =>
      b.fields.at - a.fields.at ||
      b.updatedAt - a.updatedAt ||
      String(b.id).localeCompare(String(a.id))
  );
}

export function isValidId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

// --- local date / time / time-zone helpers ---------------------------------
// Itinerary times are stored as wall-clock date + time + IANA zone, never as
// a UTC instant. A wall clock is what a traveller reads on a ticket; keeping
// it verbatim means a device in another zone still shows the local time. The
// resolver below only computes the UTC instant/offset for display and DST
// warnings.

export function isValidCalendarDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  // Keep the year in the range where Date.UTC does not apply its 1900 offset.
  if (year < 1000 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= daysInMonth;
}

// Bounded cache: a hostile sync could otherwise grow this map without limit.
const TIME_ZONE_CACHE = new Map();
export function isValidTimeZone(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  // Named IANA zones only. Newer engines also accept bare offsets ("+05:30");
  // those would make DST and the stored wall clock ambiguous, so refuse them.
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return false;
  if (TIME_ZONE_CACHE.has(value)) return TIME_ZONE_CACHE.get(value);
  let ok = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    ok = true;
  } catch {
    ok = false;
  }
  if (TIME_ZONE_CACHE.size >= 500) TIME_ZONE_CACHE.clear();
  TIME_ZONE_CACHE.set(value, ok);
  return ok;
}

const ZONE_FORMATTER_CACHE = new Map();
function zonePartsFormatter(timeZone) {
  let formatter = ZONE_FORMATTER_CACHE.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    if (ZONE_FORMATTER_CACHE.size >= 200) ZONE_FORMATTER_CACHE.clear();
    ZONE_FORMATTER_CACHE.set(timeZone, formatter);
  }
  return formatter;
}

function zonedParts(instantMs, timeZone) {
  const parts = {};
  for (const part of zonePartsFormatter(timeZone).formatToParts(new Date(instantMs))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return parts;
}

// Resolve a wall clock in an IANA zone to a UTC instant. Status is:
//   "unique"      — one instant (normal case)
//   "ambiguous"   — two instants (DST fall-back hour); the earlier wins
//   "nonexistent" — no instant (DST spring-forward gap); exposed to the UI so
//                   it can warn instead of silently shifting the time.
export function resolveZonedWallTime({ date, time = "00:00", timeZone }) {
  if (!isValidCalendarDate(date)) throw new RecordError("invalid_date", date);
  if (typeof time !== "string" || !TIME_RE.test(time)) throw new RecordError("invalid_time", time);
  if (!isValidTimeZone(timeZone)) throw new RecordError("invalid_time_zone", timeZone);

  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const matches = [];
  // UTC offsets span -12:00..+14:00 (and half/quarter-hour zones exist), so a
  // 15-minute scan finds every candidate and stays independent of the host
  // machine's own time zone.
  for (let offsetMinutes = -14 * 60; offsetMinutes <= 14 * 60; offsetMinutes += 15) {
    const instant = desired - offsetMinutes * 60 * 1000;
    const p = zonedParts(instant, timeZone);
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute &&
      p.second === 0
    ) {
      if (!matches.some((candidate) => candidate.instant === instant)) matches.push({ instant, offsetMinutes });
    }
  }
  matches.sort((a, b) => a.instant - b.instant);
  const status = matches.length === 0 ? "nonexistent" : matches.length > 1 ? "ambiguous" : "unique";
  return {
    status,
    date,
    time,
    timeZone,
    instant: matches.length > 0 ? matches[0].instant : null,
    offsetMinutes: matches.length > 0 ? matches[0].offsetMinutes : null,
    alternates: matches.slice(1),
  };
}

export function formatUtcOffset(offsetMinutes) {
  if (typeof offsetMinutes !== "number" || !Number.isInteger(offsetMinutes)) return "";
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `UTC${sign}${hours}:${minutes}`;
}

// Human-readable local time for the UI. `label` is the wall-clock time in the
// destination zone, not the device's zone. A DST gap/overlap is stated
// explicitly so an itinerary can never quietly show the wrong hour.
export function formatZonedTime({ date, time, timeZone, locale = "en-US" }) {
  const resolved = resolveZonedWallTime({ date, time, timeZone });
  if (resolved.status === "nonexistent") {
    return {
      ...resolved,
      label: `${time} (does not exist in ${timeZone} — clocks spring forward)`,
      offsetLabel: "",
    };
  }
  const label = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(resolved.instant));
  const note =
    resolved.status === "ambiguous" ? ` (ambiguous — clocks fall back at ${timeZone})` : "";
  return {
    ...resolved,
    label: `${label}${note}`,
    offsetLabel: formatUtcOffset(resolved.offsetMinutes),
  };
}

export function formatDateLabel(date, { locale = "en-US" } = {}) {
  if (!isValidCalendarDate(date)) throw new RecordError("invalid_date", date);
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC", // date-only value: never shift across the device's zone
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function recordBytes(record) {
  return new TextEncoder().encode(JSON.stringify(record)).length;
}

export function newRecord({ type, id, fields, version, updatedAt, updatedBy, deleted = false }) {
  const record = { schema: SCHEMA_VERSION, type, id, fields, version, updatedAt, updatedBy, deleted };
  return record;
}

// Field validators ----------------------------------------------------------

function str(value, { label, required, max }) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new RecordError("invalid_fields", `${label} is required`);
    return;
  }
  if (typeof value !== "string") throw new RecordError("invalid_fields", `${label} must be a string`);
  if (value.length > max) throw new RecordError("invalid_fields", `${label} longer than ${max} chars`);
}

function requiredTimeZone(fields) {
  if (!isValidTimeZone(fields.timeZone)) throw new RecordError("invalid_time_zone", fields.timeZone);
}

function optionalTimeZone(fields) {
  if (fields.timeZone === undefined || fields.timeZone === null || fields.timeZone === "") return;
  if (!isValidTimeZone(fields.timeZone)) throw new RecordError("invalid_time_zone", fields.timeZone);
}

function requiredDate(fields) {
  if (!isValidCalendarDate(fields.date)) throw new RecordError("invalid_date", fields.date);
}

function optionalDate(fields) {
  if (fields.date === undefined || fields.date === null || fields.date === "") return;
  if (!isValidCalendarDate(fields.date)) throw new RecordError("invalid_date", fields.date);
}

function optionalDateKey(fields, key) {
  const value = fields[key];
  if (value === undefined || value === null || value === "") return;
  if (!isValidCalendarDate(value)) throw new RecordError("invalid_date", value);
}

function requiredEnum(fields, key, allowed) {
  if (!allowed.includes(fields[key])) {
    throw new RecordError("invalid_fields", `${key} must be one of ${allowed.join(", ")}`);
  }
}

function optionalTime(fields, key) {
  const value = fields[key];
  if (value === undefined || value === null || value === "") return;
  if (typeof value !== "string" || !TIME_RE.test(value)) throw new RecordError("invalid_time", value);
}

function validateFields(type, fields) {
  if (type === "trip") {
    str(fields.title, { label: "title", required: true, max: 120 });
    str(fields.destination, { label: "destination", required: false, max: 120 });
    if (fields.startDate !== undefined && fields.startDate !== "" && !DATE_RE.test(fields.startDate)) {
      throw new RecordError("invalid_fields", "startDate must be YYYY-MM-DD");
    }
    optionalTimeZone(fields);
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    str(fields.emergencyInstructions, { label: "emergencyInstructions", required: false, max: 2000 });
    if (fields.countryCode !== undefined && fields.countryCode !== "" && !COUNTRY_CODE_RE.test(fields.countryCode)) {
      throw new RecordError("invalid_country_code", fields.countryCode);
    }
    if (fields.uplink !== undefined && fields.uplink !== "" && !UPLINK_LOOKUP.has(fields.uplink)) {
      throw new RecordError("invalid_uplink", fields.uplink);
    }
    return;
  }
  if (type === "journal-entry") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.text, { label: "text", required: true, max: 4000 });
    str(fields.who, { label: "who", required: false, max: 60 });
    if (typeof fields.at !== "number" || !Number.isInteger(fields.at) || fields.at < 0) {
      throw new RecordError("invalid_fields", "at must be an epoch ms integer");
    }
    return;
  }
  if (type === "packing-item") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.label, { label: "label", required: true, max: 200 });
    if (typeof fields.packed !== "boolean") throw new RecordError("invalid_fields", "packed must be boolean");
    if (
      fields.category !== undefined &&
      fields.category !== null &&
      fields.category !== "" &&
      !PACKING_CATEGORIES.includes(fields.category)
    ) {
      throw new RecordError("invalid_fields", "category must be a packing category");
    }
    if (
      fields.assignedTo !== undefined &&
      fields.assignedTo !== null &&
      fields.assignedTo !== "" &&
      !isPackingAssignee(fields.assignedTo)
    ) {
      throw new RecordError("invalid_fields", "assignedTo must be a device id");
    }
    return;
  }
  if (type === "announcement") {
    // A parent-authored, one-way trip notice. It is explicitly not chat: there
    // is no recipient list, no reply field and no delivery state. `at` is the
    // author's clock; the conflict policy still orders versions first.
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.text, { label: "text", required: true, max: 1000 });
    str(fields.who, { label: "who", required: false, max: 60 });
    if (typeof fields.at !== "number" || !Number.isInteger(fields.at) || fields.at < 0) {
      throw new RecordError("invalid_fields", "at must be an epoch ms integer");
    }
    if (fields.pinned !== undefined && fields.pinned !== null && typeof fields.pinned !== "boolean") {
      throw new RecordError("invalid_fields", "pinned must be boolean");
    }
    return;
  }
  if (type === "itinerary-day") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    requiredDate(fields);
    requiredTimeZone(fields);
    str(fields.title, { label: "title", required: false, max: 120 });
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    return;
  }
  if (type === "itinerary-activity") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    requiredDate(fields);
    requiredTimeZone(fields);
    str(fields.title, { label: "title", required: true, max: 160 });
    optionalTime(fields, "startTime");
    optionalTime(fields, "endTime");
    if (fields.startTime && fields.endTime && fields.endTime < fields.startTime) {
      throw new RecordError("invalid_fields", "endTime must not be before startTime");
    }
    str(fields.location, { label: "location", required: false, max: 160 });
    str(fields.address, { label: "address", required: false, max: 300 });
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    return;
  }
  if (type === "meeting-point") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    requiredTimeZone(fields);
    optionalDate(fields);
    optionalTime(fields, "time");
    str(fields.label, { label: "label", required: true, max: 120 });
    str(fields.address, { label: "address", required: false, max: 300 });
    str(fields.instructions, { label: "instructions", required: false, max: 2000 });
    if (typeof fields.emergency !== "boolean") {
      throw new RecordError("invalid_fields", "emergency must be boolean");
    }
    return;
  }
  // --- WS3 offline wallet ---------------------------------------------------
  // A ticket/reservation always hangs off a trip so the wallet renders with
  // the itinerary. Wall-clock date + IANA zone (never a UTC instant) keeps the
  // printed ticket time readable on a device in another zone. End fields are
  // optional because a one-way ticket or one-night booking may omit them.
  if (type === "ticket") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    requiredEnum(fields, "kind", TICKET_KINDS);
    str(fields.title, { label: "title", required: true, max: 160 });
    str(fields.provider, { label: "provider", required: false, max: 120 });
    str(fields.confirmation, { label: "confirmation", required: false, max: 64 });
    str(fields.passenger, { label: "passenger", required: false, max: 80 });
    requiredDate(fields);
    optionalTime(fields, "time");
    requiredTimeZone(fields);
    optionalDateKey(fields, "endDate");
    optionalTime(fields, "endTime");
    str(fields.location, { label: "location", required: false, max: 160 });
    str(fields.destination, { label: "destination", required: false, max: 160 });
    str(fields.seat, { label: "seat", required: false, max: 16 });
    str(fields.gate, { label: "gate", required: false, max: 16 });
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    if (fields.endDate && fields.endDate < fields.date) {
      throw new RecordError("invalid_fields", "endDate must not be before date");
    }
    if (fields.endTime && !fields.time) {
      throw new RecordError("invalid_fields", "time is required when endTime is set");
    }
    if (
      fields.endTime &&
      fields.time &&
      (!fields.endDate || fields.endDate === fields.date) &&
      fields.endTime < fields.time
    ) {
      throw new RecordError("invalid_fields", "endTime must not be before time on the same date");
    }
    return;
  }
  if (type === "reservation") {
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    requiredEnum(fields, "kind", RESERVATION_KINDS);
    str(fields.title, { label: "title", required: true, max: 160 });
    str(fields.provider, { label: "provider", required: false, max: 120 });
    str(fields.confirmation, { label: "confirmation", required: false, max: 64 });
    requiredDate(fields);
    optionalTime(fields, "time");
    requiredTimeZone(fields);
    optionalDateKey(fields, "endDate");
    str(fields.address, { label: "address", required: false, max: 300 });
    str(fields.phone, { label: "phone", required: false, max: 40 });
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    if (fields.endDate && fields.endDate < fields.date) {
      throw new RecordError("invalid_fields", "endDate must not be before date");
    }
    return;
  }
  if (type === "travel-document") {
    requiredEnum(fields, "kind", DOCUMENT_KINDS);
    str(fields.title, { label: "title", required: true, max: 160 });
    str(fields.holder, { label: "holder", required: false, max: 80 });
    str(fields.number, { label: "number", required: false, max: 64 });
    str(fields.issuingCountry, { label: "issuingCountry", required: false, max: 80 });
    optionalDateKey(fields, "issueDate");
    optionalDateKey(fields, "expiryDate");
    str(fields.notes, { label: "notes", required: false, max: 2000 });
    if (fields.issueDate && fields.expiryDate && fields.expiryDate < fields.issueDate) {
      throw new RecordError("invalid_fields", "expiryDate must not be before issueDate");
    }
    return;
  }
  // --- WS4 safety center ---------------------------------------------------
  // Family emergency contacts are family-shared safety data (the same
  // visibility as a reservation phone number) so a child can read and call
  // them offline. Only a parent device can create, edit or tombstone one.
  if (type === "emergency-contact") {
    requiredEnum(fields, "kind", EMERGENCY_CONTACT_KINDS);
    str(fields.name, { label: "name", required: true, max: 80 });
    str(fields.relationship, { label: "relationship", required: false, max: 40 });
    if (typeof fields.phone !== "string" || !isValidEmergencyPhone(fields.phone)) {
      throw new RecordError("invalid_fields", "phone must be a dialable number");
    }
    str(fields.notes, { label: "notes", required: false, max: 500 });
    if (typeof fields.primary !== "boolean") {
      throw new RecordError("invalid_fields", "primary must be boolean");
    }
    return;
  }
  if (type === "check-in") {
    // "I'm heading to…" pin on the ship map or port view.
    if (!isValidId(fields.tripId)) throw new RecordError("invalid_fields", "tripId must be an id");
    str(fields.place, { label: "place", required: true, max: 120 });
    str(fields.who, { label: "who", required: false, max: 60 });
    if (typeof fields.at !== "number" || !Number.isInteger(fields.at) || fields.at < 0) {
      throw new RecordError("invalid_fields", "at must be an epoch ms integer");
    }
    return;
  }
  throw new RecordError("unknown_type", type);
}

// Envelope validation -------------------------------------------------------

export function validateEnvelope(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new RecordError("invalid_envelope");
  }
  if (record.schema !== SCHEMA_VERSION) {
    if (typeof record.schema === "number" && record.schema > SCHEMA_VERSION) {
      // Fail closed: a future schema must never be merged by this build.
      throw new RecordError("schema_version_ahead", record.schema);
    }
    throw new RecordError("schema_version_unsupported", record.schema);
  }
  if (!RECORD_TYPES.includes(record.type)) throw new RecordError("unknown_type", record.type);
  if (!isValidId(record.id)) throw new RecordError("invalid_id");
  if (record.familyId !== undefined && record.familyId !== null) {
    if (typeof record.familyId !== "string" || record.familyId.length < 1 || record.familyId.length > 64) {
      throw new RecordError("invalid_family_id");
    }
  }
  if (!record.fields || typeof record.fields !== "object" || Array.isArray(record.fields)) {
    throw new RecordError("invalid_fields");
  }
  if (typeof record.version !== "number" || !Number.isInteger(record.version) || record.version < 1) {
    throw new RecordError("invalid_version");
  }
  if (typeof record.updatedAt !== "number" || !Number.isInteger(record.updatedAt) || record.updatedAt < 0) {
    throw new RecordError("invalid_updated_at");
  }
  if (typeof record.updatedBy !== "string" || record.updatedBy.length < 1 || record.updatedBy.length > 64) {
    throw new RecordError("invalid_updated_by");
  }
  if (record.deleted !== undefined && typeof record.deleted !== "boolean") {
    throw new RecordError("invalid_deleted");
  }
  validateFields(record.type, record.fields);
  const bytes = recordBytes(record);
  if (bytes > LIMITS.maxRecordBytes) throw new RecordError("record_too_large", bytes);
}

// Version migrations --------------------------------------------------------
// v1 is the first schema, so there is nothing older to migrate yet. The hook
// exists so future versions have one obvious place to upgrade inbound data;
// anything newer than SCHEMA_VERSION is rejected above (fail closed).

export function migrateRecord(record) {
  if (record.schema === SCHEMA_VERSION) return record;
  throw new RecordError("schema_version_unsupported", record.schema);
}

// Conflict policy -----------------------------------------------------------
// Last-writer-wins with a deterministic tiebreak on (version, updatedAt,
// updatedBy). `version` is a per-record Lamport counter: a writer always
// bumps from the highest version it has seen. Tombstones are ordinary
// records with deleted=true and win the same way. Because journal entries
// and packing items are append-only types, concurrent offline edits rarely
// collide; when they do, the loser is reported as "superseded" and the
// server returns the authoritative record so every device converges.

function sameRecord(a, b) {
  return a.version === b.version && a.updatedAt === b.updatedAt && a.updatedBy === b.updatedBy;
}

export function mergeRecords(a, b) {
  if (sameRecord(a, b)) return a; // identical writer — keep incumbent (idempotent replay)
  if (b.version !== a.version) return b.version > a.version ? b : a;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt > a.updatedAt ? b : a;
  return b.updatedBy > a.updatedBy ? b : a; // deterministic final tiebreak (clock skew)
}

// Role policy ---------------------------------------------------------------

// A child's packing write may differ only in the completion checkbox. Every
// other key (label, trip, category, assignment or any extra field) must be
// byte-for-byte identical to the stored record.
function onlyPackedChanged(existingFields, recordFields) {
  if (!existingFields || !recordFields) return false;
  const keys = new Set([...Object.keys(existingFields), ...Object.keys(recordFields)]);
  for (const key of keys) {
    if (key === "packed") continue;
    if (existingFields[key] !== recordFields[key]) return false;
  }
  return true;
}

export function authorizeMutation(record, role, existing) {
  if (role === "parent") return { ok: true };
  if (role !== "child") return { ok: false, reason: "role_forbidden" };
  if (record.deleted) return { ok: false, reason: "role_forbidden" }; // children cannot tombstone
  // A child never changes what kind of record an id is (threat T21): otherwise
  // ticking a parent's item would let them overwrite it with their own type.
  if (existing && existing.type !== record.type) return { ok: false, reason: "role_forbidden" };
  if (record.type === "packing-item") {
    // A child may add their own packing item and may tick the completion box
    // on an item they authored or that a parent assigned to them. Everything
    // else about the item is frozen: they cannot re-label it, move it to
    // another trip/category or assign it to someone else.
    if (!existing) {
      const assigned = record.fields.assignedTo || "";
      if (assigned && assigned !== record.updatedBy) return { ok: false, reason: "role_forbidden" };
      return { ok: true };
    }
    const assigned = existing.fields ? existing.fields.assignedTo || "" : "";
    const mayTick = existing.updatedBy === record.updatedBy || (assigned !== "" && assigned === record.updatedBy);
    if (!mayTick) return { ok: false, reason: "role_forbidden" };
    if (!onlyPackedChanged(existing.fields, record.fields)) {
      return { ok: false, reason: "role_forbidden" };
    }
    return { ok: true };
  }
  if (record.type !== "journal-entry" && record.type !== "check-in") {
    // Children cannot create trips, itinerary, wallet, safety or announcement
    // records. Announcements stay parent-authored and one-way.
    return { ok: false, reason: "role_forbidden" };
  }
  // Children may only mutate records they authored (server re-stamps
  // updatedBy to the authenticated device before this check runs).
  if (existing && existing.updatedBy !== record.updatedBy) {
    return { ok: false, reason: "role_forbidden" };
  }
  return { ok: true };
}

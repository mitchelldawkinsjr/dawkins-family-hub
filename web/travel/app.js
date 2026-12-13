// Dawkins Family Hub — travel companion browser entry.
// Rendering builds elements and sets textContent only — no raw HTML
// assignment anywhere — so trip, itinerary, wallet and journal content is
// always inert (see docs/travel/threat-model.md).
//
// Itinerary rules (WS2):
//   * a trip contains days, activities and meeting points, each carrying a
//     wall-clock date/time plus an IANA local time zone;
//   * a parent device can create, edit and tombstone them; a child device (or
//     an offline cold start with no session) gets a read-only schedule;
//   * the local cache always renders after leaving the LAN;
//   * "last synced" is persisted and the stale banner clears after a
//     successful reconnect sync.
// Wallet rules (WS3):
//   * a trip also carries tickets and reservations; travel documents are
//     family-wide and tracked by expiry;
//   * everything is cached locally, so tickets, reservations and documents
//     render at the airport with airplane mode on and no LAN;
//   * booking references and document numbers are masked in the DOM until an
//     explicit reveal (document numbers additionally need a parent session).
//     The reveal state is memory-only and is never persisted.
// Safety center rules (WS4):
//   * the trip's country resolves an offline emergency-number card and a
//     country reference (calling code, currency, plugs, driving side, zones);
//   * any country in the built-in reference can be looked up with no network;
//   * family emergency contacts and emergency meeting points render for every
//     device, including a child and an offline cold start, with tel: links;
//   * an unknown country fails closed: no number is guessed;
//   * only a parent device can create, edit or tombstone a contact.
// Family organization rules (Travel M2 WS5):
//   * packing items are shared, categorised and optionally assigned to one
//     enrolled device; a child may tick their own/assigned item only, while a
//     parent owns labels, categories and assignments;
//   * family notices are parent-authored and one-way — never chat. The UI
//     shows only notices saved on this phone and never claims delivery.
// Offline: cached schedule and wallet render, new writes queue in the outbox,
// and the session token is intentionally absent (memory only), so the app
// comes up read-only until the family passcode is re-entered.

import {
  CONNECTIVITY_DEPENDENCIES,
  COUNTRY_CODES,
  COUNTRY_REFERENCE,
  EMERGENCY_CONTACT_KINDS,
  ENROLL_CODE_RE,
  PACKING_CATEGORIES,
  PACKING_CATEGORY_LABELS,
  RecordError,
  SCHEMA_VERSION,
  SENSITIVE_FIELDS,
  STARLINK_PROVIDER_STATUS,
  UPLINK_KINDS,
  UPLINK_LABELS,
  countryReference,
  deriveConnectivity,
  emergencyNumbers,
  formatDateLabel,
  formatZonedTime,
  isValidCalendarDate,
  isValidEmergencyPhone,
  isValidTimeZone,
  newRecord,
  normalizeCountryCode,
  normalizeUplinkKind,
  omitUnknownSensitive,
  packingCategoryLabel,
  sortAnnouncements,
  sortPackingItems,
  toTelHref,
  uplinkLabel,
  usesStarlinkMini,
} from "./lib/core.js";
import { createLocalStore, OutboxFullError, StorageFullError } from "./lib/store.js";
import { createSyncClient } from "./lib/sync-client.js";

// A schedule is flagged stale when it has never synced, the last successful
// sync is old, the device is offline, or writes are still queued.
const STALE_AFTER_MS = 15 * 60 * 1000;

function errorText(err) {
  if (err instanceof OutboxFullError) return err.message;
  if (err instanceof StorageFullError) return "Device storage is full — free space before saving more.";
  if (err instanceof RecordError) return `Rejected: ${err.reason}`;
  if (err && err.reason) return `Sync problem: ${err.reason}`;
  return "Something went wrong.";
}

function browserTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

function formatSyncedAt(timestamp) {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(timestamp)
    );
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function boot() {
  let viewing = false; // showing the family read-only without joining
  let wantsJoin = false;
  const el = (id) => (typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null);
  const val = (id) => {
    const node = el(id);
    return node && typeof node.value === "string" ? node.value.trim() : "";
  };
  // Distinguishes a missing control (older shell/test harness) from an empty
  // one, so editing can genuinely clear an optional field.
  const field = (id, fallback = "") => (el(id) ? val(id) : fallback);
  const checked = (id) => {
    const node = el(id);
    return Boolean(node && node.checked === true);
  };
  const setText = (id, text) => {
    const node = el(id);
    if (node) node.textContent = text;
  };
  const setHidden = (id, hidden) => {
    const node = el(id);
    if (node) node.hidden = hidden;
  };
  const fill = (id, value) => {
    const node = el(id);
    if (node) node.value = value === undefined || value === null ? "" : String(value);
  };
  const on = (id, type, handler) => {
    const node = el(id);
    if (node) node.addEventListener(type, handler);
  };

  const store = createLocalStore({ storage: window.localStorage });
  const sync = createSyncClient({
    store,
    fetchImpl: (input, init) => fetch(input, init),
    baseUrl: typeof location !== "undefined" ? location.origin : "",
  });

  // Only one itinerary/wallet record is being edited at a time (the forms are
  // on one device). Creating a new record clears this; saving reuses the
  // id/version.
  let editing = null;
  // A one-sentence reason for "stormy" seas; null when nothing is wrong.
  let problem = null;
  // Enrolled phones (deviceId -> name), fetched by parents on sync. Memory only.
  // shortcut: not cached offline, so after a cold start a parent sees only
  // phones that have written records until the next online sync.
  const knownDevices = new Map();

  // Ids whose sensitive value the user explicitly revealed. Memory only: a
  // relaunch, sign-out or sync never makes a reference visible by default.
  const revealed = new Set();

  // Which country the safety center is showing. Memory only: null follows the
  // trip, and a manual pick lets the traveller read any reference card without
  // changing the trip. Never persisted.
  let safetyCountryPick = null;

  // WS6 connectivity state. Memory only: a probe result is a convenience, not
  // trip data, so it is never written to storage. `requestId` discards an
  // older in-flight response so stale evidence cannot overwrite a newer check.
  const connectivity = { hub: "unknown", checkedAt: null, checking: false, requestId: 0 };

  function revealAllowed(record) {
    // A passport/visa number needs a parent session (and therefore the family
    // passcode). A booking reference is local trip data and can be revealed
    // with an explicit tap, even offline, so a ticket stays usable at the
    // airport with no LAN. Revealing never writes anything to storage.
    if (record.type === "travel-document") return sync.sessionRole() === "parent";
    return true;
  }

  // Service worker registration is only possible in a secure context
  // (trusted HTTPS, or loopback during development). On plain LAN HTTP we
  // show the documented explanation instead of pretending offline works.
  if (window.isSecureContext && "serviceWorker" in window.navigator) {
    window.navigator.serviceWorker.register("./sw.js", { type: "module" }).catch(() => {});
    setHidden("offline-note", true);
  } else {
    setHidden("offline-note", false);
    setText(
      "offline-note",
      "Offline install is unavailable on this origin. A progressive web app needs a trusted HTTPS origin (see docs/travel/pwa-offline-deployment.md)."
    );
  }

  function setNetStatus() {
    const online = window.navigator.onLine === true;
    setText("net-status", online ? "Online" : "Offline — changes are queued");
  }

  function setSyncStatus(text) {
    setText("sync-status", text);
  }

  // --- connectivity awareness (WS6) ----------------------------------------
  // Only the unimplemented-provider health endpoint is probed. The app never
  // calls the router admin API, a Starlink endpoint or any URL supplied by a
  // record, so a substituted record or provider object cannot become evidence.

  function connectivityHealthUrl() {
    try {
      if (typeof location !== "undefined" && location.origin) return new URL("/health", location.origin).href;
    } catch {
      /* fall through to a same-origin relative path */
    }
    return "/health";
  }

  function linkStateWord(state) {
    return state === "up" ? "Up" : state === "down" ? "Down" : "Not reported";
  }

  function renderConnectivity() {
    // An async probe can resolve after the page is torn down (navigation or a
    // test harness uninstall). Never touch a DOM that is gone.
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const trip = currentTrip();
    const online =
      window.navigator.onLine === true ? true : window.navigator.onLine === false ? false : null;
    const view = deriveConnectivity({
      online,
      hub: connectivity.hub,
      uplink: trip ? trip.fields.uplink || null : null,
    });

    setText("connection-summary", view.headline);
    let hint;
    if (view.phone === "down") hint = "Offline — saved travel tools still work";
    else if (view.layers[0].state === "up") hint = "Hub reachable · uplink not reported";
    else if (view.layers[0].state === "down") hint = "Hub not reachable — saved data works";
    else hint = "LAN, uplink and internet";
    setText("connection-hint", hint);

    for (const layer of view.layers) {
      const box = el(`connection-${layer.key}`);
      if (!box) continue;
      box.replaceChildren();
      box.setAttribute("data-state", layer.state);
      addText(box, "strong", `${layer.label}: ${linkStateWord(layer.state)}`);
      addText(box, "span", layer.detail, "note small");
    }

    const kind = trip ? normalizeUplinkKind(trip.fields.uplink || "") : null;
    setText("connection-uplink", kind ? `Planned uplink: ${uplinkLabel(kind)}` : "Planned uplink: not set");
    setText(
      "connection-provider",
      usesStarlinkMini(kind)
        ? `${STARLINK_PROVIDER_STATUS.label}. ${STARLINK_PROVIDER_STATUS.detail}`
        : "Starlink Mini is not the planned uplink for this trip. This page never asks for Starlink credentials."
    );

    const deps = el("connection-deps");
    if (deps) {
      deps.replaceChildren();
      for (const dep of CONNECTIVITY_DEPENDENCIES) {
        addText(deps, "li", `${dep.service} — ${dep.detail}`, dep.needs === "internet" ? "needs-internet" : "");
      }
    }

    setText("connection-local", "Downloaded itinerary, tickets, documents, safety and packing always open from this device.");
    setText(
      "connection-checked",
      connectivity.checking
        ? "Checking the family hub…"
        : connectivity.checkedAt
          ? `Family hub checked ${formatSyncedAt(connectivity.checkedAt)}`
          : "Family hub not checked yet."
    );
  }

  async function refreshConnectivity() {
    const requestId = ++connectivity.requestId;
    if (window.navigator.onLine === false) {
      connectivity.hub = "down";
      connectivity.checkedAt = Date.now();
      connectivity.checking = false;
      renderConnectivity();
      return { ok: false, offline: true, hub: "down" };
    }

    connectivity.checking = true;
    renderConnectivity();

    let hub = "down";
    try {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
      let response;
      try {
        response = await fetch(connectivityHealthUrl(), {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          signal: controller ? controller.signal : undefined,
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (requestId !== connectivity.requestId) return { ok: false, stale: true, hub: connectivity.hub };

      if (response && response.ok) {
        let body = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        if (
          requestId === connectivity.requestId &&
          body &&
          body.ok === true &&
          body.service === "travel-companion" &&
          body.schemaVersion === SCHEMA_VERSION
        ) {
          hub = "up";
        }
      }
    } catch {
      hub = "down";
    }

    // A slower earlier probe must never overwrite a newer result.
    if (requestId !== connectivity.requestId) return { ok: false, stale: true, hub: connectivity.hub };
    connectivity.hub = hub;
    connectivity.checkedAt = Date.now();
    connectivity.checking = false;
    renderConnectivity();
    return { ok: hub === "up", hub };
  }

  // A rejected write is permanent for this build (role, cap, schema or size).
  // Surface it instead of letting the optimistic local copy look synced.
  function reportSyncResult(result) {
    problem = problemFrom(result);
    render();
    if (!result || !result.ok) {
      setSyncStatus(result && result.offline ? "Offline — change queued" : errorText(result));
      return;
    }
    if (Array.isArray(result.rejected) && result.rejected.length > 0) {
      const reason = result.rejected[0] && result.rejected[0].reason ? result.rejected[0].reason : "invalid_record";
      setSyncStatus(`Sync rejected ${result.rejected.length} change(s): ${reason}`);
    }
  }

  function sessionStatusText() {
    if (sync.hasSession()) return `Signed in as ${sync.sessionRole()} — syncing enabled`;
    return "Not signed in — cached data is read-only until you sign in";
  }

  // --- schedule freshness ---------------------------------------------------

  function scheduleState() {
    const last = store.getLastSyncedAt();
    const queued = store.outbox().length;
    const online = window.navigator.onLine === true;
    const signedIn = sync.hasSession();
    const age = last === null ? Infinity : Date.now() - last;
    const stale = last === null || age > STALE_AFTER_MS || !online || queued > 0;
    return { last, queued, online, signedIn, stale };
  }

  function renderSyncMeta() {
    const state = scheduleState();
    const enrolled = Boolean(store.getDeviceId());
    setHidden("last-synced", !enrolled);
    setText(
      "last-synced",
      state.last === null ? "Never synced on this device" : `Last synced ${formatSyncedAt(state.last)}`
    );
    if (!enrolled || !state.stale) {
      setText("stale-note", "");
      setHidden("stale-note", true);
    } else {
      let text;
      if (state.last === null) text = "Showing saved data — this device has not synced yet.";
      else if (state.queued > 0) text = `${state.queued} unsynced change(s) — showing saved data until the next sync.`;
      else if (!state.online) text = "Offline — showing saved data. Reconnect and sync to refresh.";
      else text = "Showing saved data — sync to refresh.";
      setText("stale-note", text);
      setHidden("stale-note", false);
    }
    setHidden("sync-now", !enrolled || !state.signedIn);
  }

  // --- itinerary rendering --------------------------------------------------

  function addText(parent, tagName, text, className) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function makeButton(label, handler, record, action) {
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    if (record) {
      button.setAttribute("data-record-id", record.id);
      button.setAttribute("data-record-type", record.type);
      button.setAttribute("data-action", action);
    }
    button.textContent = label;
    button.addEventListener("click", handler);
    return button;
  }

  function addActionRow(parent, record, type) {
    const row = document.createElement("div");
    row.className = "record-actions";
    row.appendChild(makeButton("Edit", () => startEdit(type, record), record, "edit"));
    if (type !== "trip") row.appendChild(makeButton("Delete", () => deleteRecord(record), record, "delete"));
    parent.appendChild(row);
  }

  function safeDateLabel(date) {
    try {
      return formatDateLabel(date, { locale: "en-US" });
    } catch {
      return date;
    }
  }

  function recordTimeZone(fields, trip) {
    return fields.timeZone || (trip && trip.fields.timeZone) || "";
  }

  function activityTimeLabel(fields, trip) {
    const timeZone = recordTimeZone(fields, trip);
    if (!fields.startTime) return "Anytime";
    if (!isValidTimeZone(timeZone) || !isValidCalendarDate(fields.date)) return fields.startTime;
    try {
      const start = formatZonedTime({
        date: fields.date,
        time: fields.startTime,
        timeZone,
        locale: "en-US",
      });
      let label = start.label;
      if (fields.endTime) {
        const end = formatZonedTime({
          date: fields.date,
          time: fields.endTime,
          timeZone,
          locale: "en-US",
        });
        label += ` – ${end.label}`;
      }
      return start.offsetLabel ? `${label} (${start.offsetLabel})` : label;
    } catch {
      return fields.startTime;
    }
  }

  function meetingTimeLabel(fields, trip) {
    const timeZone = recordTimeZone(fields, trip);
    if (!fields.time) return "";
    if (!isValidTimeZone(timeZone)) return fields.time;
    if (!isValidCalendarDate(fields.date)) return `${fields.time} (${timeZone})`;
    try {
      const formatted = formatZonedTime({
        date: fields.date,
        time: fields.time,
        timeZone,
        locale: "en-US",
      });
      return formatted.offsetLabel ? `${formatted.label} (${formatted.offsetLabel})` : formatted.label;
    } catch {
      return fields.time;
    }
  }

  function renderItinerary(section, trip, canEdit) {
    const days = store.listRecords("itinerary-day", { tripId: trip.id });
    const activities = store.listRecords("itinerary-activity", { tripId: trip.id });
    const meetings = store.listRecords("meeting-point", { tripId: trip.id });

    const dayByDate = new Map();
    for (const day of days) dayByDate.set(day.fields.date, day);
    const dates = new Set(dayByDate.keys());
    for (const activity of activities) dates.add(activity.fields.date);
    const orderedDates = [...dates].sort();

    if (orderedDates.length === 0 && meetings.length === 0) {
      addText(section, "p", "No itinerary saved yet.", "itinerary-empty");
      return;
    }

    const itinerary = document.createElement("div");
    itinerary.className = "itinerary";

    for (const date of orderedDates) {
      const day = dayByDate.get(date) || null;
      const box = document.createElement("section");
      box.className = "itinerary-day";
      const zone = (day && day.fields.timeZone) || trip.fields.timeZone || "";
      const heading = document.createElement("h4");
      heading.textContent = `${safeDateLabel(date)}${zone ? ` · ${zone}` : ""}`;
      box.appendChild(heading);

      if (day) {
        if (day.fields.title) addText(box, "p", day.fields.title, "day-title");
        if (day.fields.notes) addText(box, "p", day.fields.notes, "day-notes");
        if (canEdit) addActionRow(box, day, "itinerary-day");
      }

      const items = activities
        .filter((activity) => activity.fields.date === date)
        .sort(
          (a, b) =>
            String(a.fields.startTime || "99:99").localeCompare(String(b.fields.startTime || "99:99")) ||
            String(a.fields.title).localeCompare(String(b.fields.title))
        );
      const list = document.createElement("ul");
      list.className = "activities";
      if (items.length === 0) {
        const empty = document.createElement("li");
        empty.textContent = "No activities for this day.";
        list.appendChild(empty);
      }
      for (const activity of items) {
        const li = document.createElement("li");
        li.className = "activity";
        const summary = [activityTimeLabel(activity.fields, trip), activity.fields.title];
        if (activity.fields.location) summary.push(activity.fields.location);
        if (activity.fields.address) summary.push(activity.fields.address);
        li.textContent = summary.filter(Boolean).join(" — ");
        if (activity.fields.notes) addText(li, "p", activity.fields.notes, "activity-notes");
        if (canEdit) addActionRow(li, activity, "itinerary-activity");
        list.appendChild(li);
      }
      box.appendChild(list);
      itinerary.appendChild(box);
    }

    if (meetings.length > 0) {
      const box = document.createElement("section");
      box.className = "itinerary-meetings";
      addText(box, "h4", "Meeting points");
      meetings.sort(
        (a, b) =>
          Number(b.fields.emergency) - Number(a.fields.emergency) ||
          String(a.fields.date || "").localeCompare(String(b.fields.date || "")) ||
          String(a.fields.time || "").localeCompare(String(b.fields.time || "")) ||
          String(a.fields.label).localeCompare(String(b.fields.label))
      );
      const list = document.createElement("ul");
      for (const meeting of meetings) {
        const li = document.createElement("li");
        li.className = meeting.fields.emergency ? "meeting emergency" : "meeting";
        const summary = [];
        if (meeting.fields.emergency) summary.push("EMERGENCY");
        summary.push(meeting.fields.label);
        const when = meetingTimeLabel(meeting.fields, trip);
        if (when) summary.push(when);
        if (meeting.fields.address) summary.push(meeting.fields.address);
        li.textContent = summary.join(" · ");
        if (meeting.fields.instructions) {
          addText(li, "p", meeting.fields.instructions, "meeting-instructions");
        }
        if (canEdit) addActionRow(li, meeting, "meeting-point");
        list.appendChild(li);
      }
      box.appendChild(list);
      itinerary.appendChild(box);
    }

    section.appendChild(itinerary);
  }

  // --- offline wallet (WS3) -------------------------------------------------

  const MS_PER_DAY = 86_400_000;
  const DOCUMENT_SOON_DAYS = 90;

  function kindLabel(value) {
    const text = String(value || "other").replace(/-/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // Calendar-day difference against the device's local today. Date-only
  // values never shift across zones, so an expiry is the same calendar day
  // for every family member.
  function calendarDaysUntil(date) {
    if (!isValidCalendarDate(date)) return null;
    const [year, month, day] = date.split("-").map(Number);
    const target = Date.UTC(year, month - 1, day);
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / MS_PER_DAY);
  }

  function documentExpiry(fields) {
    if (!fields.expiryDate) return { state: "none", label: "No expiry recorded" };
    const days = calendarDaysUntil(fields.expiryDate);
    if (days === null) return { state: "unknown", label: "Expiry date unreadable" };
    const dateLabel = safeDateLabel(fields.expiryDate);
    if (days < 0) return { state: "expired", label: `Expired ${dateLabel} — ${-days} day(s) ago` };
    if (days === 0) return { state: "soon", label: `Expires today — ${dateLabel}` };
    if (days <= DOCUMENT_SOON_DAYS) return { state: "soon", label: `Expires ${dateLabel} — in ${days} day(s)` };
    return { state: "ok", label: `Expires ${dateLabel} — in ${days} day(s)` };
  }

  function zonedShort(date, time, timeZone) {
    if (!time) return safeDateLabel(date);
    if (!isValidTimeZone(timeZone)) return `${safeDateLabel(date)} ${time}`;
    try {
      const formatted = formatZonedTime({ date, time, timeZone, locale: "en-US" });
      const offset = formatted.offsetLabel ? ` (${formatted.offsetLabel})` : "";
      return `${safeDateLabel(date)} ${formatted.label}${offset}`;
    } catch {
      return `${safeDateLabel(date)} ${time}`;
    }
  }

  function ticketWhen(fields, trip) {
    if (!isValidCalendarDate(fields.date)) return String(fields.date || "");
    const timeZone = recordTimeZone(fields, trip);
    let label = zonedShort(fields.date, fields.time, timeZone);
    if (fields.endDate || fields.endTime) {
      const endDate = isValidCalendarDate(fields.endDate) ? fields.endDate : fields.date;
      label += ` → ${zonedShort(endDate, fields.endTime, timeZone)}`;
    }
    return label;
  }

  function reservationWhen(fields, trip) {
    if (!isValidCalendarDate(fields.date)) return String(fields.date || "");
    const timeZone = recordTimeZone(fields, trip);
    let label = zonedShort(fields.date, fields.time, timeZone);
    if (isValidCalendarDate(fields.endDate)) label += ` – ${safeDateLabel(fields.endDate)}`;
    return label;
  }

  function compareByWhen(a, b) {
    return (
      String(a.fields.date).localeCompare(String(b.fields.date)) ||
      String(a.fields.time || "99:99").localeCompare(String(b.fields.time || "99:99")) ||
      String(a.fields.title).localeCompare(String(b.fields.title))
    );
  }

  // Masked-by-default sensitive value. The real value is only written to the
  // DOM after an explicit reveal; it is never placed in an attribute, log or
  // URL. `Reveal` is re-created per render, so a relaunch re-masks everything.
  function addSensitive(parent, record, label) {
    for (const key of SENSITIVE_FIELDS[record.type] || []) {
      const value = record.fields[key];
      if (typeof value !== "string" || value.length === 0) continue;
      const row = document.createElement("p");
      row.className = "sensitive";
      if (revealed.has(record.id)) {
        row.textContent = `${label}: ${value}`;
        row.appendChild(
          makeButton("Hide", () => {
            revealed.delete(record.id);
            render();
          }, record, "conceal")
        );
      } else if (revealAllowed(record)) {
        row.textContent = `${label}: ••••••`;
        row.appendChild(
          makeButton("Reveal", () => {
            revealed.add(record.id);
            render();
          }, record, "reveal")
        );
      } else {
        row.textContent = `${label}: •••••• (a parent sign-in is required to reveal it)`;
      }
      parent.appendChild(row);
    }
  }

  function renderWallet(section, trip, canEdit) {
    const tickets = store.listRecords("ticket", { tripId: trip.id }).sort(compareByWhen);
    const reservations = store.listRecords("reservation", { tripId: trip.id }).sort(compareByWhen);
    if (tickets.length === 0 && reservations.length === 0) return;

    const wallet = document.createElement("div");
    wallet.className = "wallet";

    if (tickets.length > 0) {
      addText(wallet, "h4", "Tickets");
      const list = document.createElement("ul");
      list.className = "tickets";
      for (const ticket of tickets) {
        const li = document.createElement("li");
        li.className = "ticket";
        addText(li, "p", `${kindLabel(ticket.fields.kind)} · ${ticket.fields.title}`, "wallet-title");
        addText(li, "p", ticketWhen(ticket.fields, trip), "wallet-when");
        const meta = [];
        if (ticket.fields.provider) meta.push(ticket.fields.provider);
        if (ticket.fields.passenger) meta.push(`Passenger: ${ticket.fields.passenger}`);
        if (ticket.fields.seat) meta.push(`Seat ${ticket.fields.seat}`);
        if (ticket.fields.gate) meta.push(`Gate ${ticket.fields.gate}`);
        if (ticket.fields.location) meta.push(`From ${ticket.fields.location}`);
        if (ticket.fields.destination) meta.push(`To ${ticket.fields.destination}`);
        if (meta.length > 0) addText(li, "p", meta.join(" · "), "wallet-meta");
        addSensitive(li, ticket, "Confirmation");
        if (ticket.fields.notes) addText(li, "p", ticket.fields.notes, "wallet-notes");
        if (canEdit) addActionRow(li, ticket, "ticket");
        list.appendChild(li);
      }
      wallet.appendChild(list);
    }

    if (reservations.length > 0) {
      addText(wallet, "h4", "Reservations");
      const list = document.createElement("ul");
      list.className = "reservations";
      for (const reservation of reservations) {
        const li = document.createElement("li");
        li.className = "reservation";
        addText(li, "p", `${kindLabel(reservation.fields.kind)} · ${reservation.fields.title}`, "wallet-title");
        addText(li, "p", reservationWhen(reservation.fields, trip), "wallet-when");
        const meta = [];
        if (reservation.fields.provider) meta.push(reservation.fields.provider);
        if (reservation.fields.address) meta.push(reservation.fields.address);
        if (reservation.fields.phone) meta.push(reservation.fields.phone);
        if (meta.length > 0) addText(li, "p", meta.join(" · "), "wallet-meta");
        addSensitive(li, reservation, "Confirmation");
        if (reservation.fields.notes) addText(li, "p", reservation.fields.notes, "wallet-notes");
        if (canEdit) addActionRow(li, reservation, "reservation");
        list.appendChild(li);
      }
      wallet.appendChild(list);
    }

    section.appendChild(wallet);
  }

  function renderDocuments(container, canEdit) {
    const documents = store.listRecords("travel-document").sort((a, b) => {
      const expiryA = a.fields.expiryDate || "9999-12-31";
      const expiryB = b.fields.expiryDate || "9999-12-31";
      return (
        expiryA.localeCompare(expiryB) ||
        String(a.fields.title).localeCompare(String(b.fields.title))
      );
    });
    if (documents.length === 0) {
      addText(container, "p", "No travel documents saved yet.", "wallet-empty");
      return;
    }
    const list = document.createElement("ul");
    list.className = "documents";
    for (const doc of documents) {
      const expiry = documentExpiry(doc.fields);
      const li = document.createElement("li");
      li.className = `document ${expiry.state}`;
      addText(li, "p", `${kindLabel(doc.fields.kind)} · ${doc.fields.title}`, "wallet-title");
      const meta = [];
      if (doc.fields.holder) meta.push(doc.fields.holder);
      if (doc.fields.issuingCountry) meta.push(doc.fields.issuingCountry);
      if (meta.length > 0) addText(li, "p", meta.join(" · "), "wallet-meta");
      addText(li, "p", expiry.label, `expiry ${expiry.state}`);
      addSensitive(li, doc, "Document number");
      if (doc.fields.notes) addText(li, "p", doc.fields.notes, "wallet-notes");
      if (canEdit) addActionRow(li, doc, "travel-document");
      list.appendChild(li);
    }
    container.appendChild(list);
  }

  // --- safety center & country reference (WS4) ----------------------------

  const CONTACT_RENDER_CAP = 32;
  const MEETING_RENDER_CAP = 8;
  const CONTACT_KIND_ORDER = EMERGENCY_CONTACT_KINDS;

  function contactKindLabel(kind) {
    const text = String(kind || "other");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function sortedContacts() {
    return store.listRecords("emergency-contact").slice().sort(
      (a, b) =>
        Number(b.fields.primary) - Number(a.fields.primary) ||
        CONTACT_KIND_ORDER.indexOf(a.fields.kind) - CONTACT_KIND_ORDER.indexOf(b.fields.kind) ||
        String(a.fields.name).localeCompare(String(b.fields.name))
    );
  }

  // A tel: link is the only kind of link the safety center creates. The href
  // is rebuilt from digits by toTelHref(), so a stored value can never become
  // a javascript:/data: URL; an undialable value renders no link at all.
  function makeCallLink(number, label, role) {
    const href = toTelHref(number);
    if (!href) return null;
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.setAttribute("data-role", role);
    link.textContent = label;
    return link;
  }

  function populateCountryOptions() {
    const options = (emptyLabel) => {
      const list = [];
      const none = document.createElement("option");
      none.setAttribute("value", "");
      none.textContent = emptyLabel;
      list.push(none);
      for (const entry of COUNTRY_REFERENCE) {
        const option = document.createElement("option");
        option.setAttribute("value", entry.iso2);
        option.textContent = entry.name;
        list.push(option);
      }
      return list;
    };
    const tripSelect = el("trip-country");
    if (tripSelect) {
      const current = tripSelect.value;
      tripSelect.replaceChildren(...options("Choose a country"));
      if (current) tripSelect.value = current;
    }
    const pick = el("safety-pick");
    if (pick) {
      const current = pick.value;
      pick.replaceChildren(...options("Trip country"));
      if (current) pick.value = current;
    }
  }

  function populateUplinkOptions() {
    const select = el("trip-uplink");
    if (!select) return;
    const current = select.value;
    const list = [];
    const none = document.createElement("option");
    none.setAttribute("value", "");
    none.textContent = "Not set";
    list.push(none);
    for (const kind of UPLINK_KINDS) {
      const option = document.createElement("option");
      option.setAttribute("value", kind);
      option.textContent = UPLINK_LABELS[kind];
      list.push(option);
    }
    select.replaceChildren(...list);
    if (current) select.value = current;
  }

  function populatePackingOptions() {
    const select = el("packing-category");
    if (!select) return;
    const current = select.value;
    select.replaceChildren(
      ...PACKING_CATEGORIES.map((category) => makeOption(category, PACKING_CATEGORY_LABELS[category]))
    );
    select.value = PACKING_CATEGORIES.includes(current) ? current : "other";
  }

  function fillTripUplink(kind) {
    const select = el("trip-uplink");
    if (!select) return;
    // The trip validator only accepts the closed enum, so an unknown value
    // cannot be merged from another device. Render blank rather than guess.
    fill("trip-uplink", normalizeUplinkKind(kind || "") || "");
  }

  function fillTripCountry(code) {
    const select = el("trip-country");
    if (!select) return;
    const normalized = normalizeCountryCode(code || "");
    // A newer device may have set a country this build does not know. Keep it
    // selectable so editing another field cannot silently clear the code.
    if (normalized && !COUNTRY_CODES.includes(normalized)) {
      const present =
        Array.isArray(select.children) &&
        select.children.some((child) => typeof child.getAttribute === "function" && child.getAttribute("value") === normalized);
      if (!present) {
        const option = document.createElement("option");
        option.setAttribute("value", normalized);
        option.textContent = `${normalized} (no reference)`;
        select.appendChild(option);
      }
    }
    fill("trip-country", normalized || "");
  }

  function renderSafety() {
    const trip = currentTrip();
    const contacts = sortedContacts();
    const tripCode = trip ? normalizeCountryCode(trip.fields.countryCode || "") : null;
    const pickedCode = normalizeCountryCode(safetyCountryPick);
    const effectiveCode = pickedCode || tripCode;
    const reference = effectiveCode ? countryReference(effectiveCode) : null;

    setText(
      "safety-hint",
      contacts.length > 0
        ? `${contacts.length} emergency contact${contacts.length === 1 ? "" : "s"}`
        : "Emergency numbers and who to call"
    );
    setText("safety-trip", trip ? `Trip: ${trip.fields.title}` : "No trip set up yet.");

    const pick = el("safety-pick");
    if (pick) pick.value = reference ? reference.iso2 : "";

    const numbersBox = el("safety-emergency");
    if (numbersBox) {
      numbersBox.replaceChildren();
      if (!effectiveCode) {
        addText(
          numbersBox,
          "p",
          trip
            ? "Choose the trip country in the Captain's cabin to see its emergency numbers."
            : "Set up a trip to see local emergency numbers.",
          "note"
        );
      } else if (!reference) {
        // Fail closed: never guess a number for a country this build does not
        // know, even though the code is a valid ISO shape.
        addText(
          numbersBox,
          "p",
          `No built-in reference for ${effectiveCode}. Check the number posted in the cabin or hotel, and add a family contact below.`,
          "note bad"
        );
      } else {
        addText(numbersBox, "h3", `Emergency in ${reference.name}`);
        const list = document.createElement("ul");
        list.className = "call-list";
        for (const item of emergencyNumbers(reference)) {
          const li = document.createElement("li");
          addText(li, "span", item.label, "call-label");
          const link = makeCallLink(item.number, item.number, "emergency-call");
          if (link) {
            link.setAttribute("data-country", reference.iso2);
            li.appendChild(link);
          }
          list.appendChild(li);
        }
        numbersBox.appendChild(list);
        if (reference.note) addText(numbersBox, "p", reference.note, "note small");
      }
    }

    const contactsBox = el("safety-contacts");
    if (contactsBox) {
      contactsBox.replaceChildren();
      if (contacts.length === 0) {
        addText(
          contactsBox,
          "li",
          "No emergency contacts yet. A parent can add them in the Captain's cabin.",
          "note"
        );
      }
      for (const contact of contacts.slice(0, CONTACT_RENDER_CAP)) {
        const li = document.createElement("li");
        li.className = "contact";
        const title = [
          contact.fields.primary ? "★" : "",
          contact.fields.name,
          contact.fields.relationship ? `(${contact.fields.relationship})` : "",
        ]
          .filter(Boolean)
          .join(" ");
        addText(li, "span", title, "contact-name");
        const link = makeCallLink(contact.fields.phone, contact.fields.phone, "contact-call");
        if (link) {
          link.setAttribute("data-record-id", contact.id);
          li.appendChild(link);
        }
        addText(li, "span", contactKindLabel(contact.fields.kind), "tag");
        if (contact.fields.notes) addText(li, "p", contact.fields.notes, "contact-notes");
        contactsBox.appendChild(li);
      }
      if (contacts.length > CONTACT_RENDER_CAP) {
        addText(contactsBox, "li", `Showing ${CONTACT_RENDER_CAP} of ${contacts.length} contacts.`, "note");
      }
    }

    const meetingBox = el("safety-meeting");
    if (meetingBox) {
      meetingBox.replaceChildren();
      const meetings = trip ? store.listRecords("meeting-point", { tripId: trip.id }) : [];
      const ordered = [
        ...meetings.filter((meeting) => meeting.fields.emergency),
        ...meetings.filter((meeting) => !meeting.fields.emergency),
      ];
      if (trip && trip.fields.emergencyInstructions) {
        addText(meetingBox, "p", trip.fields.emergencyInstructions, "emergency-instructions");
      }
      for (const meeting of ordered.slice(0, MEETING_RENDER_CAP)) {
        const row = document.createElement("p");
        row.className = meeting.fields.emergency ? "meeting emergency" : "meeting";
        row.textContent = [
          meeting.fields.emergency ? "EMERGENCY" : "",
          meeting.fields.label,
          meetingTimeLabel(meeting.fields, trip),
          meeting.fields.address,
        ]
          .filter(Boolean)
          .join(" · ");
        meetingBox.appendChild(row);
        if (meeting.fields.instructions) {
          addText(meetingBox, "p", meeting.fields.instructions, "meeting-instructions");
        }
      }
      if (!trip || (!trip.fields.emergencyInstructions && ordered.length === 0)) {
        addText(
          meetingBox,
          "p",
          "No emergency meeting point yet. A parent can add one in the Captain's cabin.",
          "note"
        );
      }
    }

    const referenceBox = el("safety-reference");
    if (referenceBox) {
      referenceBox.replaceChildren();
      if (!reference) {
        addText(
          referenceBox,
          "p",
          effectiveCode
            ? `No built-in country reference for ${effectiveCode}.`
            : "Pick a country to see its reference card.",
          "note"
        );
      } else {
        const rows = [
          ["Emergency numbers", emergencyNumbers(reference).map((item) => `${item.label} ${item.number}`).join(" · ")],
          ["Calling code", reference.dialCode],
          ["Currency", reference.currency],
          ["Drives on the", reference.drivingSide === "left" ? "left" : "right"],
          ["Plugs", `${reference.plugTypes.join(", ")} · ${reference.voltage} V`],
          ["Time zones", reference.timeZones.join(", ")],
          ["Languages", reference.languages.join(", ")],
        ];
        const dl = document.createElement("dl");
        for (const [term, value] of rows) {
          addText(dl, "dt", term);
          addText(dl, "dd", value);
        }
        referenceBox.appendChild(dl);
        if (reference.note) addText(referenceBox, "p", reference.note, "note small");
      }
    }
  }

  // Parent-only management list in the Captain's cabin. It lives beside the
  // conflict-free safety view so a parent can edit without leaving the page.
  function renderContactEditor(canEdit) {
    const list = el("emergency-contacts");
    if (!list) return;
    list.replaceChildren();
    if (!canEdit) return;
    const contacts = sortedContacts();
    if (contacts.length === 0) {
      addText(list, "li", "No emergency contacts yet.", "note");
      return;
    }
    for (const contact of contacts.slice(0, CONTACT_RENDER_CAP)) {
      const li = document.createElement("li");
      addText(li, "span", `${contact.fields.name}${contact.fields.primary ? " ★" : ""}`, "device-name");
      const call = makeCallLink(contact.fields.phone, contact.fields.phone, "contact-call");
      if (call) {
        call.setAttribute("data-record-id", contact.id);
        li.appendChild(call);
      }
      li.appendChild(makeButton("Edit", () => startEdit("emergency-contact", contact), contact, "edit"));
      li.appendChild(makeButton("Delete", () => deleteRecord(contact, "emergency-note"), contact, "delete"));
      list.appendChild(li);
    }
  }

  function render() {
    const deviceId = store.getDeviceId();
    const canEdit = sync.sessionRole() === "parent";
    setHidden("enroll-section", Boolean(deviceId) || (viewing && !wantsJoin));
    setHidden("passcode-section", !deviceId || sync.hasSession());
    setHidden("views", !deviceId && !viewing);
    setHidden("tabbar", !deviceId && !viewing);
    setHidden("open-cabin", !canEdit);
    setHidden("trip-form", !canEdit);
    setHidden("itinerary-forms", !deviceId || !canEdit);
    setHidden("wallet-forms", !deviceId || !canEdit);
    setHidden("documents-section", !deviceId);
    setHidden("emergency-form", !canEdit);
    setHidden("emergency-contacts", !canEdit);
    setHidden("announcement-form", !canEdit);
    setHidden("packing-assignee", !canEdit);
    setText("session-status", sessionStatusText());
    setNetStatus();

    setText(
      "schedule-mode",
      canEdit ? "" : "Read-only schedule — a parent device can change the itinerary."
    );
    setHidden("schedule-mode", !deviceId || canEdit);

    setText(
      "documents-mode",
      canEdit ? "" : "Read-only documents — a parent device can change them."
    );
    setHidden("documents-mode", !deviceId || canEdit);

    const trips = store.listRecords("trip");
    const container = el("trips");
    if (container) {
      container.replaceChildren();
      if (trips.length === 0) {
        const empty = document.createElement("p");
        empty.textContent = deviceId ? "No trips yet." : "";
        container.appendChild(empty);
      }
    }

    const selects = [
      el("entry-trip"),
      el("day-trip"),
      el("activity-trip"),
      el("meeting-trip"),
      el("ticket-trip"),
      el("reservation-trip"),
    ].filter(Boolean);
    for (const select of selects) select.replaceChildren();

    for (const trip of trips) {
      const section = document.createElement("section");
      section.className = "trip";

      addText(section, "h3", trip.fields.title);
      const metaParts = [];
      if (trip.fields.destination) metaParts.push(trip.fields.destination);
      if (trip.fields.startDate) metaParts.push(trip.fields.startDate);
      if (metaParts.length > 0) addText(section, "p", metaParts.join(" · "), "trip-meta");
      if (trip.fields.timeZone) addText(section, "p", `Local time zone: ${trip.fields.timeZone}`, "trip-meta");
      if (trip.fields.emergencyInstructions) {
        addText(
          section,
          "p",
          `Emergency meeting instructions: ${trip.fields.emergencyInstructions}`,
          "emergency-instructions"
        );
      }
      if (canEdit) addActionRow(section, trip, "trip");

      renderItinerary(section, trip, canEdit);
      renderWallet(section, trip, canEdit);

      const list = document.createElement("ul");
      for (const entry of store.listRecords("journal-entry", { tripId: trip.id })) {
        const item = document.createElement("li");
        item.textContent = entry.fields.text;
        list.appendChild(item);
      }
      for (const item of store.listRecords("packing-item", { tripId: trip.id })) {
        const li = document.createElement("li");
        li.textContent = `${item.fields.packed ? "✔" : "◻"} ${item.fields.label}`;
        list.appendChild(li);
      }
      if (list.children.length > 0) section.appendChild(list);
      if (container) container.appendChild(section);

      for (const select of selects) {
        const option = document.createElement("option");
        option.setAttribute("value", trip.id);
        option.textContent = trip.fields.title;
        select.appendChild(option);
      }
    }

    const documents = el("documents");
    if (documents) {
      documents.replaceChildren();
      renderDocuments(documents, canEdit);
    }

    const queued = store.outbox().length;
    if (queued > 0) setSyncStatus(`${queued} change(s) queued for sync`);
    else setSyncStatus(sync.hasSession() ? "All changes synced" : "");
    renderSyncMeta();
    renderFamily(canEdit);
    renderSafety();
    renderConnectivity();
    renderContactEditor(canEdit);
  }

  function buildRecord(type, fields, existing) {
    return newRecord({
      type,
      id: existing ? existing.id : crypto.randomUUID(),
      fields: omitUnknownSensitive(type, fields, existing),
      version: (existing ? existing.version : 0) + 1,
      updatedAt: Date.now(),
      updatedBy: store.getDeviceId(),
      deleted: false,
    });
  }

  async function syncNow() {
    if (!sync.hasSession()) {
      setSyncStatus("Sign in to sync.");
      return { ok: false, reason: "needs_session" };
    }
    try {
      const result = await sync.syncOnce();
      if (result && result.ok) store.setLastSyncedAt(Date.now());
      if (result && result.ok && sync.sessionRole() === "parent") {
        const listed = await sync.listDevices().catch(() => ({ ok: false })); // a lost link here is not a sync failure
        if (listed.ok) {
          knownDevices.clear();
          for (const d of listed.devices) if (d && typeof d.deviceId === "string") knownDevices.set(d.deviceId, String(d.name || ""));
        }
      }
      reportSyncResult(result);
      return result;
    } catch (err) {
      problem = errorText(err);
      setSyncStatus(errorText(err));
      render();
      return { ok: false, reason: "sync_error" };
    }
  }

  // Save locally (cache + offline outbox), then sync if we have a session.
  async function saveOfflineFirst(record, noteId) {
    if (!store.getDeviceId()) {
      // Viewing without joining: show the join form instead of saving.
      wantsJoin = true;
      render();
      showToast("Join with a code from a parent to add your own.");
      const form = el("enroll-section");
      if (form && typeof form.scrollIntoView === "function") form.scrollIntoView({ behavior: "smooth" });
      return false;
    }
    try {
      store.upsert(record);
      store.enqueue(record);
    } catch (err) {
      problem = errorText(err);
      setText(noteId, errorText(err));
      render();
      return false;
    }
    render();
    if (sync.hasSession()) {
      const result = await syncNow();
      return Boolean(result && result.ok);
    }
    setText(noteId, "Saved offline — sign in to sync");
    setSyncStatus(window.navigator.onLine === false ? "Offline — change queued" : "Saved locally — sign in to sync");
    return true;
  }

  function startEdit(type, record) {
    if (sync.sessionRole() !== "parent") {
      setText("itinerary-note", "Only a parent device can edit the itinerary.");
      return;
    }
    editing = { type, record };
    const fields = record.fields;
    // Editing a sensitive record re-masks it: the old revealed value must not
    // stay on screen after the form is opened.
    revealed.delete(record.id);
    if (type === "trip") {
      fill("trip-title", fields.title);
      fill("trip-destination", fields.destination || "");
      fill("trip-start", fields.startDate || "");
      fill("trip-timezone", fields.timeZone || "");
      fill("trip-emergency", fields.emergencyInstructions || "");
      fillTripCountry(fields.countryCode || "");
      fillTripUplink(fields.uplink || "");
      setText("trip-note", "Editing this trip — save to update.");
    } else if (type === "itinerary-day") {
      fill("day-trip", fields.tripId);
      fill("day-date", fields.date);
      fill("day-timezone", fields.timeZone);
      fill("day-title", fields.title || "");
      fill("day-notes", fields.notes || "");
      setText("day-note", "Editing this day — save to update.");
    } else if (type === "itinerary-activity") {
      fill("activity-trip", fields.tripId);
      fill("activity-date", fields.date);
      fill("activity-timezone", fields.timeZone);
      fill("activity-title", fields.title);
      fill("activity-start", fields.startTime || "");
      fill("activity-end", fields.endTime || "");
      fill("activity-location", fields.location || "");
      fill("activity-address", fields.address || "");
      fill("activity-notes", fields.notes || "");
      setText("activity-note", "Editing this activity — save to update.");
    } else if (type === "meeting-point") {
      fill("meeting-trip", fields.tripId);
      fill("meeting-label", fields.label);
      fill("meeting-date", fields.date || "");
      fill("meeting-time", fields.time || "");
      fill("meeting-timezone", fields.timeZone);
      fill("meeting-address", fields.address || "");
      fill("meeting-instructions", fields.instructions || "");
      const emergency = el("meeting-emergency");
      if (emergency) emergency.checked = fields.emergency === true;
      setText("meeting-note", "Editing this meeting point — save to update.");
    } else if (type === "ticket") {
      fill("ticket-trip", fields.tripId);
      fill("ticket-kind", fields.kind || "flight");
      fill("ticket-title", fields.title);
      fill("ticket-provider", fields.provider || "");
      fill("ticket-confirmation", fields.confirmation || "");
      fill("ticket-passenger", fields.passenger || "");
      fill("ticket-date", fields.date);
      fill("ticket-time", fields.time || "");
      fill("ticket-timezone", fields.timeZone);
      fill("ticket-end-date", fields.endDate || "");
      fill("ticket-end-time", fields.endTime || "");
      fill("ticket-location", fields.location || "");
      fill("ticket-destination", fields.destination || "");
      fill("ticket-seat", fields.seat || "");
      fill("ticket-gate", fields.gate || "");
      fill("ticket-notes", fields.notes || "");
      setText("ticket-note", "Editing this ticket — save to update.");
    } else if (type === "reservation") {
      fill("reservation-trip", fields.tripId);
      fill("reservation-kind", fields.kind || "lodging");
      fill("reservation-title", fields.title);
      fill("reservation-provider", fields.provider || "");
      fill("reservation-confirmation", fields.confirmation || "");
      fill("reservation-date", fields.date);
      fill("reservation-time", fields.time || "");
      fill("reservation-timezone", fields.timeZone);
      fill("reservation-end-date", fields.endDate || "");
      fill("reservation-address", fields.address || "");
      fill("reservation-phone", fields.phone || "");
      fill("reservation-notes", fields.notes || "");
      setText("reservation-note", "Editing this reservation — save to update.");
    } else if (type === "travel-document") {
      fill("document-kind", fields.kind || "passport");
      fill("document-title", fields.title);
      fill("document-holder", fields.holder || "");
      fill("document-number", fields.number || "");
      fill("document-country", fields.issuingCountry || "");
      fill("document-issue", fields.issueDate || "");
      fill("document-expiry", fields.expiryDate || "");
      fill("document-notes", fields.notes || "");
      setText("document-note", "Editing this document — save to update.");
    } else if (type === "emergency-contact") {
      fill("emergency-kind", fields.kind || "family");
      fill("emergency-name", fields.name);
      fill("emergency-relationship", fields.relationship || "");
      fill("emergency-phone", fields.phone);
      fill("emergency-notes", fields.notes || "");
      const primary = el("emergency-primary");
      if (primary) primary.checked = fields.primary === true;
      setText("emergency-note", "Editing this contact — save to update.");
    }
    setText("itinerary-note", "Editing a saved item — save to update.");
  }

  async function deleteRecord(record, noteId = "itinerary-note") {
    if (sync.sessionRole() !== "parent") {
      setText(noteId, "Only a parent device can delete.");
      return;
    }
    if (editing && editing.record && editing.record.id === record.id) editing = null;
    const tombstone = {
      ...record,
      version: record.version + 1,
      updatedAt: Date.now(),
      updatedBy: store.getDeviceId(),
      deleted: true,
    };
    const saved = await saveOfflineFirst(tombstone, noteId);
    if (saved) setText(noteId, "Deleted — the tombstone syncs to every device.");
  }

  // --- handlers -------------------------------------------------------------

  on("enroll-form", "submit", async (event) => {
    event.preventDefault();
    const code = val("enroll-code");
    const deviceName = val("device-name");
    setText("enroll-error", "");
    if (!ENROLL_CODE_RE.test(code)) {
      setText("enroll-error", "Enrollment code looks wrong — it starts with TRV-.");
      return;
    }
    if (deviceName.length < 1 || deviceName.length > 60) {
      setText("enroll-error", "Pick a device name (1-60 characters).");
      return;
    }
    try {
      const result = await sync.enrollDevice({ code, deviceName });
      if (!result.ok) {
        setText("enroll-error", `Enrollment refused: ${result.reason}`);
        return;
      }
      store.setDeviceName(deviceName);
      fill("enroll-code", "");
    } catch {
      setText("enroll-error", "Enrollment needs the home network — try again when online.");
      return;
    }
    render();
  });

  on("passcode-form", "submit", async (event) => {
    event.preventDefault();
    const passcode = val("passcode-input");
    fill("passcode-input", "");
    if (!passcode) return;
    try {
      const result = await sync.authenticate({ passcode });
      if (!result.ok) {
        setText("session-status", "Sign-in refused — check the family passcode.");
        return;
      }
      await syncNow();
    } catch {
      setSyncStatus("Offline — cached data is shown, sign-in will work when back online.");
      render();
    }
  });

  on("entry-form", "submit", async (event) => {
    event.preventDefault();
    const text = val("entry-text");
    const tripId = val("entry-trip");
    setText("entry-note", "");
    if (!text) {
      setText("entry-note", "Write something first.");
      return;
    }
    if (!tripId) {
      setText("entry-note", "Create a trip first.");
      return;
    }
    const record = buildRecord("journal-entry", { tripId, text, who: myName(), at: Date.now() }, null);
    fill("entry-text", "");
    await saveOfflineFirst(record, "entry-note");
    if (store.getRecord(record.id)) finishJob("💌 Postcard saved");
  });

  on("trip-form", "submit", async (event) => {
    event.preventDefault();
    setText("trip-note", "");
    const title = val("trip-title");
    if (!title) {
      setText("trip-note", "A trip needs a title.");
      return;
    }
    if (sync.sessionRole() !== "parent") {
      setText("trip-note", "Only a parent device can create trips.");
      return;
    }
    const existing = editing && editing.type === "trip" ? editing.record : null;
    const countryCode = normalizeCountryCode(
      field("trip-country", existing ? existing.fields.countryCode || "" : "")
    );
    const fields = {
      title,
      destination: val("trip-destination"),
      startDate: val("trip-start"),
      notes: existing ? existing.fields.notes || "" : "",
      timeZone: field("trip-timezone", existing ? existing.fields.timeZone || "" : ""),
      emergencyInstructions: field(
        "trip-emergency",
        existing ? existing.fields.emergencyInstructions || "" : ""
      ),
      countryCode: countryCode || "",
      uplink: normalizeUplinkKind(
        field("trip-uplink", existing ? existing.fields.uplink || "" : "")
      ) || "",
    };
    const record = buildRecord("trip", fields, existing);
    fill("trip-title", "");
    fill("trip-destination", "");
    fill("trip-start", "");
    fill("trip-timezone", "");
    fill("trip-emergency", "");
    fill("trip-uplink", "");
    if (editing && editing.type === "trip") editing = null;
    const saved = await saveOfflineFirst(record, "trip-note");
    if (saved) setText("trip-note", existing ? "Trip updated." : "Trip created.");
  });

  on("day-form", "submit", async (event) => {
    event.preventDefault();
    setText("day-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("day-note", "Only a parent device can edit the itinerary.");
      return;
    }
    const existing = editing && editing.type === "itinerary-day" ? editing.record : null;
    const tripId = val("day-trip") || (existing ? existing.fields.tripId : "");
    if (!tripId) {
      setText("day-note", "Create a trip first.");
      return;
    }
    const trip = store.getRecord(tripId);
    const date = val("day-date") || (existing ? existing.fields.date : "");
    const timeZone =
      val("day-timezone") ||
      (existing ? existing.fields.timeZone : "") ||
      (trip && trip.fields.timeZone) ||
      browserTimeZone();
    const fields = {
      tripId,
      date,
      timeZone,
      title: val("day-title"),
      notes: val("day-notes"),
    };
    const record = buildRecord("itinerary-day", fields, existing);
    fill("day-date", "");
    fill("day-title", "");
    fill("day-notes", "");
    if (editing && editing.type === "itinerary-day") editing = null;
    const saved = await saveOfflineFirst(record, "day-note");
    if (saved) setText("day-note", existing ? "Day updated." : "Day saved.");
  });

  on("activity-form", "submit", async (event) => {
    event.preventDefault();
    setText("activity-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("activity-note", "Only a parent device can edit the itinerary.");
      return;
    }
    const existing = editing && editing.type === "itinerary-activity" ? editing.record : null;
    const tripId = val("activity-trip") || (existing ? existing.fields.tripId : "");
    if (!tripId) {
      setText("activity-note", "Create a trip first.");
      return;
    }
    const trip = store.getRecord(tripId);
    const date = val("activity-date") || (existing ? existing.fields.date : "");
    const timeZone =
      val("activity-timezone") ||
      (existing ? existing.fields.timeZone : "") ||
      (trip && trip.fields.timeZone) ||
      browserTimeZone();
    const fields = {
      tripId,
      date,
      timeZone,
      title: val("activity-title"),
      startTime: val("activity-start"),
      endTime: val("activity-end"),
      location: val("activity-location"),
      address: val("activity-address"),
      notes: val("activity-notes"),
    };
    const record = buildRecord("itinerary-activity", fields, existing);
    fill("activity-title", "");
    fill("activity-date", "");
    fill("activity-start", "");
    fill("activity-end", "");
    fill("activity-location", "");
    fill("activity-address", "");
    fill("activity-notes", "");
    if (editing && editing.type === "itinerary-activity") editing = null;
    const saved = await saveOfflineFirst(record, "activity-note");
    if (saved) setText("activity-note", existing ? "Activity updated." : "Activity saved.");
  });

  on("meeting-form", "submit", async (event) => {
    event.preventDefault();
    setText("meeting-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("meeting-note", "Only a parent device can edit the itinerary.");
      return;
    }
    const existing = editing && editing.type === "meeting-point" ? editing.record : null;
    const tripId = val("meeting-trip") || (existing ? existing.fields.tripId : "");
    if (!tripId) {
      setText("meeting-note", "Create a trip first.");
      return;
    }
    const trip = store.getRecord(tripId);
    const timeZone =
      val("meeting-timezone") ||
      (existing ? existing.fields.timeZone : "") ||
      (trip && trip.fields.timeZone) ||
      browserTimeZone();
    const fields = {
      tripId,
      label: val("meeting-label"),
      date: val("meeting-date"),
      time: val("meeting-time"),
      timeZone,
      address: val("meeting-address"),
      instructions: val("meeting-instructions"),
      emergency: checked("meeting-emergency"),
    };
    const record = buildRecord("meeting-point", fields, existing);
    fill("meeting-label", "");
    fill("meeting-date", "");
    fill("meeting-time", "");
    fill("meeting-address", "");
    fill("meeting-instructions", "");
    fill("meeting-emergency", "");
    const emergency = el("meeting-emergency");
    if (emergency) emergency.checked = false;
    if (editing && editing.type === "meeting-point") editing = null;
    const saved = await saveOfflineFirst(record, "meeting-note");
    if (saved) setText("meeting-note", existing ? "Meeting point updated." : "Meeting point saved.");
  });

  // --- wallet handlers (WS3)------------------------------------------------

  on("ticket-form", "submit", async (event) => {
    event.preventDefault();
    setText("ticket-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("ticket-note", "Only a parent device can edit tickets.");
      return;
    }
    const existing = editing && editing.type === "ticket" ? editing.record : null;
    const tripId = val("ticket-trip") || (existing ? existing.fields.tripId : "");
    if (!tripId) {
      setText("ticket-note", "Create a trip first.");
      return;
    }
    const trip = store.getRecord(tripId);
    const fields = {
      tripId,
      kind: field("ticket-kind", existing ? existing.fields.kind : "flight"),
      title: val("ticket-title"),
      provider: field("ticket-provider", existing ? existing.fields.provider || "" : ""),
      confirmation: field("ticket-confirmation", existing ? existing.fields.confirmation || "" : ""),
      passenger: field("ticket-passenger", existing ? existing.fields.passenger || "" : ""),
      date: val("ticket-date") || (existing ? existing.fields.date : ""),
      time: field("ticket-time", existing ? existing.fields.time || "" : ""),
      timeZone:
        val("ticket-timezone") ||
        (existing ? existing.fields.timeZone : "") ||
        (trip && trip.fields.timeZone) ||
        browserTimeZone(),
      endDate: field("ticket-end-date", existing ? existing.fields.endDate || "" : ""),
      endTime: field("ticket-end-time", existing ? existing.fields.endTime || "" : ""),
      location: field("ticket-location", existing ? existing.fields.location || "" : ""),
      destination: field("ticket-destination", existing ? existing.fields.destination || "" : ""),
      seat: field("ticket-seat", existing ? existing.fields.seat || "" : ""),
      gate: field("ticket-gate", existing ? existing.fields.gate || "" : ""),
      notes: field("ticket-notes", existing ? existing.fields.notes || "" : ""),
    };
    if (!fields.title) {
      setText("ticket-note", "A ticket needs a title.");
      return;
    }
    if (!isValidCalendarDate(fields.date)) {
      setText("ticket-note", "Pick the travel date (YYYY-MM-DD).");
      return;
    }
    const record = buildRecord("ticket", fields, existing);
    for (const id of [
      "ticket-title",
      "ticket-provider",
      "ticket-confirmation",
      "ticket-passenger",
      "ticket-date",
      "ticket-time",
      "ticket-end-date",
      "ticket-end-time",
      "ticket-location",
      "ticket-destination",
      "ticket-seat",
      "ticket-gate",
      "ticket-notes",
    ]) {
      fill(id, "");
    }
    if (editing && editing.type === "ticket") editing = null;
    const saved = await saveOfflineFirst(record, "ticket-note");
    if (saved) setText("ticket-note", existing ? "Ticket updated." : "Ticket saved.");
  });

  on("reservation-form", "submit", async (event) => {
    event.preventDefault();
    setText("reservation-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("reservation-note", "Only a parent device can edit reservations.");
      return;
    }
    const existing = editing && editing.type === "reservation" ? editing.record : null;
    const tripId = val("reservation-trip") || (existing ? existing.fields.tripId : "");
    if (!tripId) {
      setText("reservation-note", "Create a trip first.");
      return;
    }
    const trip = store.getRecord(tripId);
    const fields = {
      tripId,
      kind: field("reservation-kind", existing ? existing.fields.kind : "lodging"),
      title: val("reservation-title"),
      provider: field("reservation-provider", existing ? existing.fields.provider || "" : ""),
      confirmation: field("reservation-confirmation", existing ? existing.fields.confirmation || "" : ""),
      date: val("reservation-date") || (existing ? existing.fields.date : ""),
      time: field("reservation-time", existing ? existing.fields.time || "" : ""),
      timeZone:
        val("reservation-timezone") ||
        (existing ? existing.fields.timeZone : "") ||
        (trip && trip.fields.timeZone) ||
        browserTimeZone(),
      endDate: field("reservation-end-date", existing ? existing.fields.endDate || "" : ""),
      address: field("reservation-address", existing ? existing.fields.address || "" : ""),
      phone: field("reservation-phone", existing ? existing.fields.phone || "" : ""),
      notes: field("reservation-notes", existing ? existing.fields.notes || "" : ""),
    };
    if (!fields.title) {
      setText("reservation-note", "A reservation needs a title.");
      return;
    }
    if (!isValidCalendarDate(fields.date)) {
      setText("reservation-note", "Pick the start date (YYYY-MM-DD).");
      return;
    }
    const record = buildRecord("reservation", fields, existing);
    for (const id of [
      "reservation-title",
      "reservation-provider",
      "reservation-confirmation",
      "reservation-date",
      "reservation-time",
      "reservation-end-date",
      "reservation-address",
      "reservation-phone",
      "reservation-notes",
    ]) {
      fill(id, "");
    }
    if (editing && editing.type === "reservation") editing = null;
    const saved = await saveOfflineFirst(record, "reservation-note");
    if (saved) setText("reservation-note", existing ? "Reservation updated." : "Reservation saved.");
  });

  on("document-form", "submit", async (event) => {
    event.preventDefault();
    setText("document-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("document-note", "Only a parent device can edit travel documents.");
      return;
    }
    const existing = editing && editing.type === "travel-document" ? editing.record : null;
    const fields = {
      kind: field("document-kind", existing ? existing.fields.kind : "passport"),
      title: val("document-title"),
      holder: field("document-holder", existing ? existing.fields.holder || "" : ""),
      number: field("document-number", existing ? existing.fields.number || "" : ""),
      issuingCountry: field("document-country", existing ? existing.fields.issuingCountry || "" : ""),
      issueDate: field("document-issue", existing ? existing.fields.issueDate || "" : ""),
      expiryDate: field("document-expiry", existing ? existing.fields.expiryDate || "" : ""),
      notes: field("document-notes", existing ? existing.fields.notes || "" : ""),
    };
    if (!fields.title) {
      setText("document-note", "A document needs a title.");
      return;
    }
    const record = buildRecord("travel-document", fields, existing);
    for (const id of [
      "document-title",
      "document-holder",
      "document-number",
      "document-country",
      "document-issue",
      "document-expiry",
      "document-notes",
    ]) {
      fill(id, "");
    }
    if (editing && editing.type === "travel-document") editing = null;
    const saved = await saveOfflineFirst(record, "document-note");
    if (saved) setText("document-note", existing ? "Document updated." : "Document saved.");
  });

  // --- safety center handlers (WS4) ----------------------------------------

  on("emergency-form", "submit", async (event) => {
    event.preventDefault();
    setText("emergency-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("emergency-note", "Only a parent device can edit emergency contacts.");
      return;
    }
    const existing = editing && editing.type === "emergency-contact" ? editing.record : null;
    const fields = {
      kind: field("emergency-kind", existing ? existing.fields.kind : "family"),
      name: val("emergency-name"),
      relationship: field("emergency-relationship", existing ? existing.fields.relationship || "" : ""),
      phone: field("emergency-phone", existing ? existing.fields.phone || "" : ""),
      notes: field("emergency-notes", existing ? existing.fields.notes || "" : ""),
      primary: checked("emergency-primary"),
    };
    if (!fields.name) {
      setText("emergency-note", "Give the contact a name.");
      return;
    }
    if (!isValidEmergencyPhone(fields.phone)) {
      setText("emergency-note", "Enter a dialable phone number (digits, spaces, +, - or parentheses).");
      return;
    }
    const record = buildRecord("emergency-contact", fields, existing);
    for (const id of ["emergency-name", "emergency-relationship", "emergency-phone", "emergency-notes"]) {
      fill(id, "");
    }
    const primary = el("emergency-primary");
    if (primary) primary.checked = false;
    if (editing && editing.type === "emergency-contact") editing = null;
    const saved = await saveOfflineFirst(record, "emergency-note");
    if (saved) setText("emergency-note", existing ? "Contact updated." : "Contact saved.");
  });

  // The country picker is a memory-only view switch: it never edits the trip
  // and never persists which card was read.
  on("safety-pick", "change", () => {
    const chosen = val("safety-pick");
    safetyCountryPick = countryReference(chosen) ? normalizeCountryCode(chosen) : null;
    renderSafety();
  });

  // --- family remote: sea chip, ship map, postcards, packing, cabin --------
  // Everything below renders with createElement/textContent only.

  const SHIP_PLACES = [
    "Deck 19 · Waterslides",
    "Deck 18 · Kids' & teens' clubs",
    "Deck 16 · Sports",
    "Deck 15 · Lido & pools",
    "Home base · our cabin",
    "Deck 7 · Promenade, casino, spa & Carousel Lounge",
    "Deck 6 · Promenade dining & shops",
    "Deck 5 · Lobby",
  ];
  // What is where, from published MSC Grandiosa deck plans (sources disagree on a few spots).
  // Keyed by the SHIP_PLACES labels, which are stored in check-ins and must not change.
  const DECK_INFO = {
    "Deck 19 · Waterslides": {
      blurb: "Top deck: slides, sun and the rope bridge.",
      venues: [["Wild Forest Aquapark", "Waterslides and splash zone"], ["Himalayan Bridge", "Rope walk high over the ship"], ["Top 19 Solarium", "Adults-only sun deck"], ["Yacht Club sundeck & pool", "Yacht Club guests only"]],
      tags: "water slide aquapark splash rope bridge sun solarium",
    },
    "Deck 18 · Kids' & teens' clubs": {
      blurb: "Kids' and teens' clubs, plus the Sky Lounge.",
      venues: [["Doremiland", "Kids' play area"], ["Baby Club Chicco & Mini Club Lego", "Little ones"], ["Young Club & Teen Club", "Older kids and teens"], ["Sky Lounge", "Bar with a view"], ["Yacht Club Restaurant", "Yacht Club guests only"]],
      tags: "kids club teens lego baby play lounge bar",
    },
    "Deck 16 · Sports": {
      blurb: "Games, sports and the gym.",
      venues: [["Sportplex", "Basketball, soccer and more"], ["Bowling & Sports Bar", "Bowling lanes"], ["F1 simulator, XD cinema & VR maze", "Arcade games"], ["Horizon Pool & Amphitheatre", "Pool with a stage"], ["MSC Gym", "Fitness"]],
      tags: "sports basketball soccer bowling arcade games f1 racing vr cinema gym pool",
    },
    "Deck 15 · Lido & pools": {
      blurb: "Pools and the buffet.",
      venues: [["Marketplace Buffet", "Breakfast, lunch, snacks"], ["Atmosphere Pool", "Main pool, mid-ship"], ["Pool bars & loungers", "Drinks by the water"]],
      tags: "pool swim buffet food lunch breakfast snack lido",
    },
    "Home base · our cabin": {
      blurb: "Our cabin and the travel router.",
      venues: [["Our cabin", "Meet-up spot when in doubt"], ["Beryl travel router", "Family Wi-Fi, this hub and the Cinema"]],
      tags: "cabin room home wifi router movie cinema",
    },
    "Deck 7 · Promenade, casino, spa & Carousel Lounge": {
      blurb: "Upper promenade, shows, spa and specialty dining.",
      venues: [["Galleria Grandiosa (upper level)", "Promenade under the LED sky"], ["Carousel Lounge", "Evening shows"], ["Le Grand Casino", "Adults"], ["Butcher's Cut, Kaito Teppanyaki & Sushi", "Specialty restaurants"], ["MSC Aurea Spa", "Spa and treatments"], ["Champagne Bar & TV Studio Bar", "Bars"]],
      tags: "promenade show casino spa steak sushi teppanyaki bar galleria",
    },
    "Deck 6 · Promenade dining & shops": {
      blurb: "Shops, sweets and the main restaurants.",
      venues: [["Galleria Grandiosa shops", "Promenade shopping"], ["Jean-Philippe Crêpes & Gelato", "Ice cream and crêpes"], ["Jean-Philippe Chocolat & Café", "Coffee and chocolate"], ["La Perla Grigia & La Loggia", "Main dining rooms"], ["Broadway Theatre (upper level)", "Main shows"], ["L'Atelier Bistrot & Edge Cocktail Bar", "Bars"], ["Photo shop", "Ship photos"]],
      tags: "gelato ice cream crepes coffee chocolate shops shopping dinner restaurant theatre theater show photo",
    },
    "Deck 5 · Lobby": {
      blurb: "Lobby, guest services and the way ashore.",
      venues: [["Infinity Atrium & Bar", "Three-deck lobby"], ["Reception", "Guest services, 24 hours"], ["Broadway Theatre (lower level)", "Main shows"], ["Purple Crab restaurant", "Breakfast, lunch, dinner"], ["MSC Excursions desk", "Shore trips"], ["Gangway", "Getting off in port"]],
      tags: "lobby reception help guest services theatre theater show excursions gangway port restaurant",
    },
  };
  let deckTarget = null;
  let trailPerson = null;
  const SHORE_PLACES = ["Port gate", "Beach", "Town", "Excursion", "Back on board"];
  const FADE_AFTER_MS = 3 * 60 * 60 * 1000;
  const PERSON_COLORS = 6;
  const CODE_VISIBLE_MS = 2 * 60 * 1000;
  const VIEWS = ["home", "map", "feed"];
  let shoreMode = null; // null = follow today's itinerary day
  let openSheetId = null;
  let lastFocus = null;
  let codeTimer = null;
  let toastTimer = null;

  function problemFrom(result) {
    if (!result) return "Sync stopped unexpectedly.";
    if (result.ok) {
      if (Array.isArray(result.rejected) && result.rejected.length > 0) {
        const reason = (result.rejected[0] && result.rejected[0].reason) || "invalid_record";
        return `The hub refused ${result.rejected.length} change(s) (${reason}).`;
      }
      return null;
    }
    if (result.offline || ["needs_session", "needs_passcode", "session_expired"].includes(result.reason)) return null;
    return errorText(result);
  }

  function myName() {
    return store.getDeviceName() || "Me";
  }

  function localIsoDate(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function currentTrip() {
    const trips = store.listRecords("trip");
    trips.sort(
      (a, b) => String(b.fields.startDate || "").localeCompare(String(a.fields.startDate || "")) || b.updatedAt - a.updatedAt
    );
    return trips[0] || null;
  }

  function dayNumber(trip, isoDate) {
    if (!trip || !isValidCalendarDate(trip.fields.startDate) || !isValidCalendarDate(isoDate)) return null;
    const n = Math.round((Date.parse(isoDate) - Date.parse(trip.fields.startDate)) / 86400000) + 1;
    return n >= 1 ? n : null;
  }

  function portFor(trip, isoDate) {
    if (!trip) return "";
    const day = store.listRecords("itinerary-day", { tripId: trip.id }).find((d) => d.fields.date === isoDate);
    return (day && day.fields.title) || "";
  }

  function people() {
    const ids = new Set();
    const me = store.getDeviceId();
    if (me) ids.add(me);
    for (const type of ["check-in", "journal-entry", "packing-item"]) {
      for (const record of store.listRecords(type)) ids.add(record.updatedBy);
    }
    for (const id of knownDevices.keys()) ids.add(id);
    return [...ids].sort();
  }

  function personClass(deviceId, everyone) {
    return `p${Math.max(0, everyone.indexOf(deviceId)) % PERSON_COLORS}`;
  }

  function nameFor(deviceId) {
    if (deviceId === store.getDeviceId()) return myName();
    let best = null;
    for (const type of ["check-in", "journal-entry"]) {
      for (const record of store.listRecords(type)) {
        if (record.updatedBy === deviceId && record.fields.who && (!best || record.fields.at > best.fields.at)) best = record;
      }
    }
    return best ? best.fields.who : knownDevices.get(deviceId) || "Family phone";
  }

  function ago(ms) {
    const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} hr${hours > 1 ? "s" : ""} ago`;
    const days = Math.round(hours / 24);
    return `${days} day${days > 1 ? "s" : ""} ago`;
  }

  function clockTime(ms) {
    try {
      return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
    } catch {
      return "";
    }
  }

  function latestCheckIns() {
    const latest = new Map();
    for (const record of store.listRecords("check-in")) {
      const prev = latest.get(record.updatedBy);
      if (!prev || record.fields.at > prev.fields.at) latest.set(record.updatedBy, record);
    }
    return [...latest.values()];
  }

  function makePin(record, everyone) {
    const old = Date.now() - record.fields.at > FADE_AFTER_MS;
    const pin = document.createElement("span");
    pin.className = `pin ${personClass(record.updatedBy, everyone)}${old ? " old" : ""}`;
    pin.textContent = `${nameFor(record.updatedBy)} · ${ago(record.fields.at)}`;
    return pin;
  }

  function placeButton(label, latest, everyone) {
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    button.className = label.startsWith("Home base") ? "deck home-base" : "deck";
    button.dataset.place = label;
    const here = latest.filter((record) => record.fields.place === label);
    const head = document.createElement("span");
    head.className = "deck-head";
    addText(head, "span", label, "deck-name");
    if (label.startsWith("Home base")) addText(head, "span", "📶 Wi-Fi zone", "tag");
    if (here.length > 0) addText(head, "span", `${here.length} here`, "tag");
    button.appendChild(head);
    const pins = document.createElement("span");
    pins.className = "pins";
    for (const record of here) pins.appendChild(makePin(record, everyone));
    if (pins.children.length === 0) addText(pins, "span", DECK_INFO[label] ? "What's here ›" : "Tap to pin", "tap");
    button.appendChild(pins);
    button.addEventListener("click", () => (DECK_INFO[label] ? openDeck(label) : checkIn(label)));
    return button;
  }

  // Where each ship place sits on the side-view drawing (viewBox 320x150).
  const SHIP_SPOTS = [[232, 46], [196, 46], [156, 46], [116, 46], [160, 84], [236, 63], [150, 63], [96, 63]];

  function renderShipPins(latest, everyone) {
    const layer = el("ship-pins");
    if (!layer) return;
    layer.replaceChildren();
    const used = new Map();
    for (const record of latest) {
      const index = SHIP_PLACES.indexOf(record.fields.place);
      if (index < 0) continue;
      const n = used.get(index) || 0;
      used.set(index, n + 1);
      const [x, y] = SHIP_SPOTS[index];
      const NS = "http://www.w3.org/2000/svg";
      const pin = document.createElementNS(NS, "circle");
      const old = Date.now() - record.fields.at > FADE_AFTER_MS;
      pin.setAttribute("class", `ship-pin ${personClass(record.updatedBy, everyone)}${old ? " old" : ""}`);
      pin.setAttribute("cx", String(x + [0, 12, -12, 24, -24, 36][n % 6])); // spread people on the same deck
      pin.setAttribute("cy", String(y));
      pin.setAttribute("r", "6");
      const title = document.createElementNS(NS, "title");
      title.textContent = `${nameFor(record.updatedBy)} · ${record.fields.place}`;
      pin.appendChild(title);
      layer.appendChild(pin);
    }
  }

  function renderShipStatus(trip, port, latest, everyone) {
    const today = localIsoDate(Date.now());
    const n = dayNumber(trip, today);
    const shipName = (trip && trip.fields.title) || "Our ship";
    setText("ship-day", n ? `${shipName} · Day ${n}` : shipName);
    const day = trip ? store.listRecords("itinerary-day", { tripId: trip.id }).find((d) => d.fields.date === today) : null;
    const where = port && !/sea/i.test(port) ? `In port: ${port}` : port || "At sea";
    setText("ship-where", day && day.fields.notes ? `${where} · ${day.fields.notes}` : where);
    const fresh = latest.filter((record) => Date.now() - record.fields.at <= FADE_AFTER_MS).length;
    setText("ship-count", `${fresh}/${everyone.length}`);
  }


  function openDeck(label) {
    const info = DECK_INFO[label];
    deckTarget = label;
    setText("deck-title", label);
    setText("deck-blurb", info.blurb);
    const list = el("deck-venues");
    if (list) {
      list.replaceChildren();
      for (const [name, note] of info.venues) {
        const li = document.createElement("li");
        addText(li, "strong", name);
        addText(li, "small", note);
        list.appendChild(li);
      }
    }
    const everyone = people();
    const here = latestCheckIns().filter((record) => record.fields.place === label);
    setText("deck-people-label", here.length ? "Here now:" : "Nobody's pinned here right now.");
    const box = el("deck-people");
    if (box) {
      box.replaceChildren();
      for (const record of here) box.appendChild(makePin(record, everyone));
    }
    openSheet("deck-sheet");
  }

  function findOnShip(query) {
    const box = el("find-results");
    if (!box) return;
    box.replaceChildren();
    const q = query.trim().toLowerCase();
    if (q.length < 2) return;
    for (const [label, info] of Object.entries(DECK_INFO)) {
      const venue = info.venues.find(([name, note]) => `${name} ${note}`.toLowerCase().includes(q));
      if (!venue && !info.tags.includes(q) && !label.toLowerCase().includes(q)) continue;
      const button = document.createElement("button");
      button.setAttribute("type", "button");
      addText(button, "strong", venue ? venue[0] : label.split(" · ")[1] || label);
      button.appendChild(document.createTextNode(` → ${label.split(" · ")[0]}`));
      button.addEventListener("click", () => openDeck(label));
      box.appendChild(button);
    }
    if (box.children.length === 0) addText(box, "p", 'Not found. Try "pool", "food" or "show".', "tap");
  }

  function todaysSteps(deviceId) {
    const today = localIsoDate(Date.now());
    return store
      .listRecords("check-in")
      .filter((record) => record.updatedBy === deviceId && localIsoDate(record.fields.at) === today)
      .sort((a, b) => a.fields.at - b.fields.at);
  }

  function openTrail(deviceId) {
    trailPerson = deviceId;
    const steps = todaysSteps(deviceId);
    setText("trail-title", `👣 ${nameFor(deviceId)}'s footsteps`);
    setText(
      "trail-sub",
      steps.length ? `${steps.length} stop${steps.length > 1 ? "s" : ""} today. The dotted line on the ship shows the route.` : "No footsteps yet today."
    );
    const list = el("trail-list");
    if (list) {
      list.replaceChildren();
      steps.forEach((record, index) => {
        if (index > 0) addText(list, "li", "👣 👣 👣", "step");
        const li = document.createElement("li");
        addText(li, "time", clockTime(record.fields.at));
        addText(li, "span", record.fields.place);
        list.appendChild(li);
      });
    }
    render();
    openSheet("trail-sheet");
  }

  function renderTrail() {
    const layer = el("ship-trail");
    if (!layer) return;
    layer.replaceChildren();
    if (!trailPerson) return;
    const points = todaysSteps(trailPerson)
      .map((record) => SHIP_SPOTS[SHIP_PLACES.indexOf(record.fields.place)])
      .filter(Boolean);
    if (points.length < 2) return;
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("class", "trail-line");
    line.setAttribute("points", points.map(([x, y]) => `${x},${y}`).join(" "));
    layer.appendChild(line);
  }

  function renderRoster(latest, everyone) {
    const box = el("roster");
    if (!box) return;
    box.replaceChildren();
    for (const id of everyone) {
      const record = latest.find((r) => r.updatedBy === id);
      const chip = document.createElement("button");
      chip.setAttribute("type", "button");
      const old = !record || Date.now() - record.fields.at > FADE_AFTER_MS;
      chip.className = `who ${personClass(id, everyone)}${old ? " old" : ""}`;
      const name = nameFor(id);
      addText(chip, "span", name.slice(0, 1).toUpperCase(), `avatar ${personClass(id, everyone)}`);
      const text = document.createElement("span");
      addText(text, "strong", name);
      addText(text, "small", record ? `${record.fields.place} · ${ago(record.fields.at)}` : "No pin yet");
      chip.appendChild(text);
      chip.addEventListener("click", () => openTrail(id));
      box.appendChild(chip);
    }
  }

  function renderMap(trip, everyone) {
    const latest = latestCheckIns();
    const port = portFor(trip, localIsoDate(Date.now()));
    const ashore = shoreMode === null ? Boolean(port) && !/sea/i.test(port) : shoreMode;
    setHidden("ship-view", ashore);
    setHidden("shore-view", !ashore);
    const shipBtn = el("mode-ship");
    const shoreBtn = el("mode-shore");
    if (shipBtn) shipBtn.setAttribute("aria-pressed", String(!ashore));
    if (shoreBtn) {
      shoreBtn.setAttribute("aria-pressed", String(ashore));
      shoreBtn.textContent = port && !/sea/i.test(port) ? `Ashore · ${port}` : "Ashore";
    }
    setText("port-name", port && !/sea/i.test(port) ? `In port: ${port}` : "In port");
    renderShipStatus(trip, port, latest, everyone);
    renderRoster(latest, everyone);
    renderShipPins(latest, everyone);
    renderTrail();
    for (const [id, places] of [
      ["ship-decks", SHIP_PLACES],
      ["shore-places", SHORE_PLACES],
    ]) {
      const box = el(id);
      if (!box) continue;
      box.replaceChildren();
      for (const label of places) box.appendChild(placeButton(label, latest, everyone));
    }
    const loose = el("elsewhere-pins");
    if (loose) {
      loose.replaceChildren();
      for (const record of latest) {
        if (SHIP_PLACES.includes(record.fields.place) || SHORE_PLACES.includes(record.fields.place)) continue;
        const pin = makePin(record, everyone);
        pin.textContent = `${nameFor(record.updatedBy)} · ${record.fields.place} · ${ago(record.fields.at)}`;
        loose.appendChild(pin);
      }
    }
  }

  function renderPostcards(everyone) {
    const box = el("postcards");
    if (!box) return;
    box.replaceChildren();
    const trips = new Map(store.listRecords("trip").map((trip) => [trip.id, trip]));
    const items = [...store.listRecords("check-in"), ...store.listRecords("journal-entry")].sort(
      (a, b) => b.fields.at - a.fields.at
    );
    if (items.length === 0) {
      addText(box, "p", "No postcards yet. Drop a pin or tell today's story.", "empty");
      return;
    }
    let currentDay = null;
    for (const record of items) {
      const date = localIsoDate(record.fields.at);
      const trip = trips.get(record.fields.tripId) || null;
      if (date !== currentDay) {
        currentDay = date;
        const n = dayNumber(trip, date);
        const port = portFor(trip, date) || (trip && trip.fields.destination) || "";
        const first = n ? `Day ${n}` : safeDateLabel(date);
        addText(box, "h3", port ? `${first} · ${port}` : first, "day-head");
      }
      const card = document.createElement("article");
      card.className = record.type === "check-in" ? "postcard" : "postcard story";
      const head = document.createElement("p");
      head.className = "pc-head";
      const dot = document.createElement("span");
      dot.className = `dot ${personClass(record.updatedBy, everyone)}`;
      head.appendChild(dot);
      const who = nameFor(record.updatedBy);
      addText(head, "strong", record.type === "check-in" ? `${who} headed to ${record.fields.place}` : `${who}'s story`);
      addText(head, "time", clockTime(record.fields.at));
      card.appendChild(head);
      if (record.type === "journal-entry") addText(card, "p", record.fields.text, "pc-body");
      box.appendChild(card);
    }
  }

  const ANNOUNCEMENT_RENDER_CAP = 20;

  function assigneeLabel(deviceId) {
    if (!deviceId) return "Anyone";
    return deviceId === store.getDeviceId() ? `${myName()} (you)` : nameFor(deviceId);
  }

  function makeOption(value, text) {
    const option = document.createElement("option");
    option.setAttribute("value", value);
    option.textContent = text;
    return option;
  }

  function assigneeOptions(everyone, current) {
    const rows = [["", "Anyone"], ...everyone.map((id) => [id, assigneeLabel(id)])];
    if (current && !everyone.includes(current)) rows.push([current, assigneeLabel(current)]);
    return rows.map(([value, text]) => makeOption(value, text));
  }

  function renderPacking(trip, canEdit, everyone) {
    const list = el("packing-list");
    const items = trip ? sortPackingItems(store.listRecords("packing-item", { tripId: trip.id })) : [];
    const packed = items.filter((item) => item.fields.packed).length;
    setText("packing-hint", items.length ? `${packed} of ${items.length} packed` : "Nothing on the list yet");
    const formAssign = el("packing-assignee");
    if (formAssign) {
      const current = formAssign.value;
      formAssign.replaceChildren(...assigneeOptions(everyone, current));
      formAssign.value = current;
    }
    if (!list) return;
    list.replaceChildren();
    if (!trip) {
      addText(list, "li", "A parent needs to set up the trip first.", "empty");
      return;
    }
    if (items.length === 0) {
      addText(list, "li", "Nothing on the list yet. Add the first item below.", "empty");
      return;
    }
    const me = store.getDeviceId();
    for (const item of items) {
      const li = document.createElement("li");
      li.className = item.fields.packed ? "packed" : "";
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.setAttribute("type", "checkbox");
      box.setAttribute("data-record-id", item.id);
      box.setAttribute("data-record-type", "packing-item");
      box.setAttribute("data-action", "toggle");
      box.checked = item.fields.packed === true;
      // A child may tick an item they added or one assigned to them. The hub
      // enforces the same rule; the disabled state is only a convenience.
      const assignedToMe = item.fields.assignedTo === me;
      box.disabled = !canEdit && item.updatedBy !== me && !assignedToMe;
      box.addEventListener("change", () =>
        saveOfflineFirst(buildRecord("packing-item", { ...item.fields, packed: !item.fields.packed }, item), "packing-note")
      );
      label.appendChild(box);
      addText(label, "span", item.fields.label, "packing-label");
      if (item.fields.category) addText(label, "span", packingCategoryLabel(item.fields.category), "tag");
      if (item.fields.assignedTo) addText(label, "span", `For ${assigneeLabel(item.fields.assignedTo)}`, "assignee");
      li.appendChild(label);
      if (canEdit) {
        const assign = document.createElement("select");
        assign.className = "assign-select";
        assign.setAttribute("data-record-id", item.id);
        assign.setAttribute("data-record-type", "packing-item");
        assign.setAttribute("data-action", "assign");
        assign.setAttribute("aria-label", `Assign ${item.fields.label}`);
        assign.replaceChildren(...assigneeOptions(everyone, item.fields.assignedTo || ""));
        assign.value = item.fields.assignedTo || "";
        assign.addEventListener("change", () =>
          saveOfflineFirst(buildRecord("packing-item", { ...item.fields, assignedTo: assign.value || "" }, item), "packing-note")
        );
        li.appendChild(assign);
        const remove = makeButton("Remove", () => deleteRecord(item, "packing-note"), item, "delete");
        remove.className = "link-btn";
        remove.setAttribute("aria-label", `Remove ${item.fields.label}`);
        li.appendChild(remove);
      }
      list.appendChild(li);
    }
  }

  // Notices are one-way trip updates, not messaging. This view shows exactly
  // what this phone has cached and never suggests a notice was delivered or
  // seen by anyone else.
  function announcementsModeText(state, enrolled) {
    const base = "One-way notices — no replies. This app cannot confirm delivery.";
    if (!enrolled) return base;
    if (state.last === null) return `Showing saved notices; this phone has not synced yet. ${base}`;
    if (state.queued > 0) return `${state.queued} unsynced change(s) — showing the last saved notices. ${base}`;
    if (!state.online) return `Offline — showing the last saved notices. ${base}`;
    if (!state.signedIn) return `Showing saved notices — sign in to refresh. ${base}`;
    return `Saved notices, last synced ${formatSyncedAt(state.last)}. ${base}`;
  }

  function renderAnnouncements(trip) {
    const box = el("announcements-list");
    const state = scheduleState();
    setText("announcements-mode", announcementsModeText(state, Boolean(store.getDeviceId())));
    if (!box) return;
    box.replaceChildren();
    const notices = trip ? sortAnnouncements(store.listRecords("announcement", { tripId: trip.id })) : [];
    if (notices.length === 0) {
      addText(box, "p", "No family notices yet. A parent can post one in the Captain's cabin.", "empty");
      return;
    }
    for (const notice of notices.slice(0, ANNOUNCEMENT_RENDER_CAP)) {
      const article = document.createElement("article");
      article.className = "notice";
      article.setAttribute("data-record-id", notice.id);
      const head = document.createElement("p");
      head.className = "notice-head";
      addText(head, "strong", notice.fields.who || nameFor(notice.updatedBy));
      addText(head, "time", clockTime(notice.fields.at));
      article.appendChild(head);
      addText(article, "p", notice.fields.text, "notice-body");
      addText(article, "p", "Saved notice — not live. It shows here until a newer notice syncs.", "note small");
      box.appendChild(article);
    }
    if (notices.length > ANNOUNCEMENT_RENDER_CAP) {
      addText(box, "p", `Showing ${ANNOUNCEMENT_RENDER_CAP} of ${notices.length} notices.`, "note");
    }
  }

  function renderCabin(canEdit, everyone) {
    const list = el("cabin-devices");
    if (!list || !canEdit) return;
    list.replaceChildren();
    const me = store.getDeviceId();
    for (const id of everyone) {
      const li = document.createElement("li");
      const dot = document.createElement("span");
      dot.className = `dot ${personClass(id, everyone)}`;
      li.appendChild(dot);
      addText(li, "span", id === me ? `${nameFor(id)} (this phone)` : nameFor(id), "device-name");
      if (id !== me) {
        const remove = makeButton("Remove", () => removeDevice(id), null, null);
        remove.className = "link-btn bad";
        remove.setAttribute("aria-label", `Remove ${nameFor(id)}`);
        li.appendChild(remove);
      }
      list.appendChild(li);
    }
  }

  function renderSea() {
    const s = scheduleState();
    const enrolled = Boolean(store.getDeviceId());
    let level = "calm";
    let text;
    if (!enrolled) text = viewing ? "Viewing the family. Join with a code to add your pin." : "Not set up yet. Enter this phone's one-time code.";
    else if (problem) {
      level = "stormy";
      text = problem;
    } else if (s.queued > 0) {
      level = "choppy";
      text = `${s.queued} change${s.queued > 1 ? "s" : ""} waiting. They share when you're back near the cabin Wi-Fi.`;
    } else if (!s.online) {
      level = "choppy";
      text = "Out of Wi-Fi range. Showing what this phone already has.";
    } else if (!s.signedIn) {
      level = "choppy";
      text = "Not signed in. Enter the family passcode to share.";
    } else if (s.stale) {
      level = "choppy";
      text = "Not synced lately. Tap the chip to sync.";
    } else text = `Everything's shared. Last synced ${formatSyncedAt(s.last)}.`;
    const word = { calm: "Calm", choppy: "Choppy", stormy: "Stormy" }[level];
    const chip = el("sea-chip");
    if (chip) {
      chip.className = `sea-chip ${level}`;
      chip.setAttribute("aria-label", `Sea conditions: ${word}`);
    }
    setText("sea-word", word);
    setText("sea-note", text);
  }

  function renderFamily(canEdit) {
    const trip = currentTrip();
    const everyone = people();
    const today = localIsoDate(Date.now());
    const n = dayNumber(trip, today);
    setText("trip-line", trip ? `${trip.fields.title}${n ? ` · Day ${n}` : ""}` : "No trip yet");
    setText("me-badge", myName().slice(0, 1).toUpperCase());
    const badge = el("me-badge");
    if (badge) badge.className = `avatar ${personClass(store.getDeviceId(), everyone)}`;
    const port = portFor(trip, today);
    setText("story-hint", port && !/sea/i.test(port) ? `Add a ${port} moment` : "Add a moment from today");
    setText(
      "wifi-text",
      canEdit
        ? "Open Captain's cabin on the router's page and tap Show Wi-Fi QR. Print the door sheet so everyone can scan it."
        : "Ask Mom or Dad to show the Wi-Fi QR. It stays on the parents' page so the password never sits on a screen."
    );
    renderSea();
    renderMap(trip, everyone);
    renderPostcards(everyone);
    renderPacking(trip, canEdit, everyone);
    renderAnnouncements(trip);
    renderCabin(canEdit, everyone);
  }

  function showToast(text) {
    setText("toast", text);
    setHidden("toast", false);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setHidden("toast", true), 3500);
  }

  function reducedMotion() {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function markTab(name) {
    for (const view of VIEWS) {
      const tab = el(`tab-${view}`);
      if (!tab) continue;
      if (view === name) tab.setAttribute("aria-current", "page");
      else if (typeof tab.removeAttribute === "function") tab.removeAttribute("aria-current");
    }
  }

  function goView(name) {
    const target = el(name);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest", inline: "start" });
    }
    markTab(name);
  }

  function hideCode() {
    if (codeTimer) clearTimeout(codeTimer);
    codeTimer = null;
    setText("cabin-code", "");
    setHidden("cabin-code", true);
    setHidden("hide-code", true);
  }

  function openSheet(id) {
    if (id === "cabin-sheet" && sync.sessionRole() !== "parent") return;
    if (openSheetId) closeSheet();
    if (id === "sea-sheet" && sync.hasSession()) syncNow();
    if (id === "connection-sheet") refreshConnectivity();
    const sheet = el(id);
    if (!sheet) return;
    lastFocus = typeof document.activeElement === "object" ? document.activeElement : null;
    sheet.hidden = false;
    openSheetId = id;
    // Focus the title, not a field: no keyboard pop-up, and screen readers announce the sheet.
    const title = typeof sheet.querySelector === "function" ? sheet.querySelector("h2") : null;
    if (title && typeof title.focus === "function") {
      title.setAttribute("tabindex", "-1");
      title.focus();
    }
  }

  function closeSheet() {
    if (!openSheetId) return;
    if (openSheetId === "cabin-sheet") hideCode();
    setHidden(openSheetId, true);
    openSheetId = null;
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
  }

  function finishJob(message) {
    closeSheet();
    goView("home");
    showToast(message);
  }

  async function checkIn(place) {
    setText("checkin-note", "");
    const trip = currentTrip();
    if (!trip) {
      showToast("A parent needs to set up the trip first.");
      return;
    }
    const record = buildRecord("check-in", { tripId: trip.id, place, who: myName(), at: Date.now() }, null);
    await saveOfflineFirst(record, "checkin-note");
    if (store.getDeviceId() && store.getRecord(record.id)) finishJob(`📍 Pinned: ${place}`);
  }

  on("deck-go", "click", () => {
    if (deckTarget) checkIn(deckTarget);
  });
  on("ship-find", "input", (event) => findOnShip(event.target.value));

  async function removeDevice(deviceId) {
    const name = nameFor(deviceId);
    if (typeof window.confirm === "function" && !window.confirm(`Remove ${name} from the family? It will need a new code to rejoin.`)) return;
    try {
      const result = await sync.revokeDevice(deviceId);
      setText("cabin-note", result.ok ? `${name} removed.` : `Couldn't remove ${name} (${result.reason}).`);
    } catch {
      setText("cabin-note", "Not available right now. Try again near the cabin Wi-Fi.");
    }
  }

  async function mintCode(role) {
    hideCode();
    try {
      const result = await sync.mintEnrollCode(role);
      if (!result.ok) {
        setText("cabin-note", result.reason === "needs_session" ? "Sign in first." : `Couldn't make a code (${result.reason}).`);
        return;
      }
      const who = role === "child" ? "kid" : "parent";
      setText("cabin-code", result.code);
      setHidden("cabin-code", false);
      setHidden("hide-code", false);
      setText("cabin-note", `One-time ${who} code. Type it on the new phone. It hides itself in 2 minutes.`);
      codeTimer = setTimeout(hideCode, CODE_VISIBLE_MS);
    } catch {
      setText("cabin-note", "Not available right now. Try again near the cabin Wi-Fi.");
    }
  }

  on("checkin-form", "submit", async (event) => {
    event.preventDefault();
    const place = val("checkin-place");
    if (!place) {
      setText("checkin-note", "Type where you're heading.");
      return;
    }
    fill("checkin-place", "");
    await checkIn(place);
  });

  on("packing-form", "submit", async (event) => {
    event.preventDefault();
    setText("packing-note", "");
    const label = val("packing-label");
    const trip = currentTrip();
    if (!label) return;
    if (!trip) {
      setText("packing-note", "A parent needs to set up the trip first.");
      return;
    }
    const category = field("packing-category", "other") || "other";
    const assignedTo = field("packing-assignee", "");
    if (sync.sessionRole() !== "parent" && assignedTo && assignedTo !== store.getDeviceId()) {
      setText("packing-note", "Ask a parent to assign items to someone else.");
      return;
    }
    fill("packing-label", "");
    const fields = { tripId: trip.id, label, packed: false, category, assignedTo };
    const saved = await saveOfflineFirst(buildRecord("packing-item", fields, null), "packing-note");
    if (saved) setText("packing-note", "Item added — it shares with the family when phones sync.");
  });

  on("announcement-form", "submit", async (event) => {
    event.preventDefault();
    setText("announcement-note", "");
    if (sync.sessionRole() !== "parent") {
      setText("announcement-note", "Only a parent device can post family notices.");
      return;
    }
    const text = val("announcement-text");
    const trip = currentTrip();
    if (!text) {
      setText("announcement-note", "Write a short notice first.");
      return;
    }
    if (!trip) {
      setText("announcement-note", "Create a trip first.");
      return;
    }
    fill("announcement-text", "");
    const record = buildRecord(
      "announcement",
      { tripId: trip.id, text, who: myName(), at: Date.now() },
      null
    );
    const saved = await saveOfflineFirst(record, "announcement-note");
    if (saved) setText("announcement-note", "Notice saved — it shows after each phone syncs. No delivery receipt.");
  });

  on("mode-ship", "click", () => {
    shoreMode = false;
    render();
  });
  on("mode-shore", "click", () => {
    shoreMode = true;
    render();
  });
  on("mint-child", "click", () => mintCode("child"));
  on("mint-parent", "click", () => mintCode("parent"));
  on("hide-code", "click", hideCode);
  on("views", "scroll", () => {
    const views = el("views");
    if (!views || !views.clientWidth) return;
    markTab(VIEWS[Math.min(VIEWS.length - 1, Math.round(views.scrollLeft / views.clientWidth))]);
  });

  if (typeof document.addEventListener === "function") {
    document.addEventListener("click", (event) => {
      const node = event.target;
      if (node && node.classList && node.classList.contains("sheet")) {
        closeSheet(); // tap on the backdrop
        return;
      }
      const target = node && typeof node.closest === "function" ? node.closest("[data-open],[data-close],[data-go]") : null;
      if (!target) return;
      if (target.hasAttribute("data-open")) openSheet(target.getAttribute("data-open"));
      else if (target.hasAttribute("data-close")) closeSheet();
      else {
        closeSheet();
        goView(target.getAttribute("data-go"));
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeSheet();
    });
  }

  on("sync-now", "click", async () => {
    await syncNow();
  });

  on("connection-refresh", "click", () => refreshConnectivity());

  // Keep the online/offline label, stale banner and connection sheet live
  // without requiring a reload. The Node DOM harness has no
  // window.addEventListener, so guard it.
  if (typeof window.addEventListener === "function") {
    window.addEventListener("online", () => {
      setNetStatus();
      render();
      refreshConnectivity();
    });
    window.addEventListener("offline", () => {
      connectivity.hub = "down";
      connectivity.checkedAt = Date.now();
      connectivity.checking = false;
      setNetStatus();
      render();
    });
  }

  // Open viewing: a phone that has not joined still sees the family if the hub allows it.
  async function refreshView() {
    if (store.getDeviceId()) return;
    const result = await sync.viewOnce();
    if (result.ok) {
      viewing = true;
      render();
    }
  }
  refreshView();
  // Real browsers only: the Node DOM harness has neither event target nor a
  // window timer, and a stray interval would keep the test process alive.
  if (typeof window.addEventListener === "function" && typeof window.setInterval === "function") {
    window.setInterval(refreshView, 30000);
  }

  // Country lists are built from the bundled reference once per boot; no
  // network request and no shared state outside this closure.
  populateCountryOptions();
  populateUplinkOptions();
  populatePackingOptions();
  render();

  // Probe once on launch so the Connection card and sheet tell the truth
  // before the traveller opens them. An offline cold start skips the request
  // and renders cached tools immediately; the probe never writes to storage.
  if (window.navigator.onLine !== false) refreshConnectivity();
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__dfhTravelBooted) {
  window.__dfhTravelBooted = true;
  boot();
}

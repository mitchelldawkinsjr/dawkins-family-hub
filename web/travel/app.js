// Dawkins Family Hub — travel companion browser entry.
// Rendering builds elements and sets textContent only — no raw HTML
// assignment anywhere — so trip and journal content is always inert
// (see docs/travel/threat-model.md).
// Offline: trips render from the local cache, new entries queue in the
// outbox, and the session token is intentionally absent (it was memory
// only), so the app comes up read-only until the family passcode is
// re-entered.

import { ENROLL_CODE_RE, newRecord, RecordError } from "./lib/core.js";
import { createLocalStore, OutboxFullError, StorageFullError } from "./lib/store.js";
import { createSyncClient } from "./lib/sync-client.js";

function errorText(err) {
  if (err instanceof OutboxFullError) return err.message;
  if (err instanceof StorageFullError) return "Device storage is full — free space before saving more.";
  if (err instanceof RecordError) return `Rejected: ${err.reason}`;
  if (err && err.reason) return `Sync problem: ${err.reason}`;
  return "Something went wrong.";
}

export function boot() {
  const el = (id) => document.getElementById(id);

  const store = createLocalStore({ storage: window.localStorage });
  const sync = createSyncClient({
    store,
    fetchImpl: (input, init) => fetch(input, init),
    baseUrl: typeof location !== "undefined" ? location.origin : "",
  });

  // Service worker registration is only possible in a secure context
  // (trusted HTTPS, or loopback during development). On plain LAN HTTP we
  // show the documented explanation instead of pretending offline works.
  if (window.isSecureContext && "serviceWorker" in window.navigator) {
    window.navigator.serviceWorker.register("./sw.js", { type: "module" }).catch(() => {});
    el("offline-note").hidden = true;
  } else {
    el("offline-note").hidden = false;
    el("offline-note").textContent =
      "Offline install is unavailable on this origin. A progressive web app needs a trusted HTTPS origin (see docs/travel/pwa-offline-deployment.md).";
  }

  function setNetStatus() {
    const online = window.navigator.onLine === true;
    el("net-status").textContent = online ? "Online" : "Offline — changes are queued";
  }

  function setSyncStatus(text) {
    el("sync-status").textContent = text;
  }

  // A rejected write is permanent for this build (role, cap, schema or size).
  // Surface it instead of letting the optimistic local copy look synced.
  function reportSyncResult(result) {
    render();
    if (!result.ok) {
      setSyncStatus(result.offline ? "Offline — change queued" : errorText(result));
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

  function render() {
    const deviceId = store.getDeviceId();
    el("enroll-section").hidden = Boolean(deviceId);
    el("passcode-section").hidden = !deviceId || sync.hasSession();
    el("trips-section").hidden = !deviceId;
    el("compose-section").hidden = !deviceId;
    el("session-status").textContent = sessionStatusText();
    setNetStatus();

    const trips = store.listRecords("trip");
    const container = el("trips");
    container.replaceChildren();
    if (trips.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = deviceId ? "No trips yet." : "";
      container.appendChild(empty);
    }
    const tripSelect = el("entry-trip");
    tripSelect.replaceChildren();
    for (const trip of trips) {
      const section = document.createElement("section");
      section.className = "trip";

      const title = document.createElement("h3");
      title.textContent = trip.fields.title;
      section.appendChild(title);

      const meta = document.createElement("p");
      meta.className = "trip-meta";
      const parts = [];
      if (trip.fields.destination) parts.push(trip.fields.destination);
      if (trip.fields.startDate) parts.push(trip.fields.startDate);
      meta.textContent = parts.join(" · ");
      section.appendChild(meta);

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
      section.appendChild(list);
      container.appendChild(section);

      const option = document.createElement("option");
      option.setAttribute("value", trip.id);
      option.textContent = trip.fields.title;
      tripSelect.appendChild(option);
    }
    const queued = store.outbox().length;
    if (queued > 0) setSyncStatus(`${queued} change(s) queued for sync`);
    else setSyncStatus(sync.hasSession() ? "All changes synced" : "");
  }

  function makeRecord(type, fields, existing) {
    return newRecord({
      type,
      id: crypto.randomUUID(),
      fields,
      version: (existing ? existing.version : 0) + 1,
      updatedAt: Date.now(),
      updatedBy: store.getDeviceId(),
      deleted: false,
    });
  }

  // Save locally (cache + offline outbox), then sync if we have a session.
  async function saveOfflineFirst(record, noteId) {
    try {
      store.upsert(record);
      store.enqueue(record);
    } catch (err) {
      el(noteId).textContent = errorText(err);
      render();
      return;
    }
    render();
    if (sync.hasSession()) {
      try {
        const result = await sync.syncOnce();
        reportSyncResult(result);
      } catch (err) {
        setSyncStatus(errorText(err));
      }
    } else {
      el(noteId).textContent = "Saved offline — sign in to sync";
      setSyncStatus(window.navigator.onLine === false ? "Offline — change queued" : "Saved locally — sign in to sync");
    }
  }

  el("enroll-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = el("enroll-code").value.trim();
    const deviceName = el("device-name").value.trim();
    el("enroll-error").textContent = "";
    if (!ENROLL_CODE_RE.test(code)) {
      el("enroll-error").textContent = "Enrollment code looks wrong — it starts with TRV-.";
      return;
    }
    if (deviceName.length < 1 || deviceName.length > 60) {
      el("enroll-error").textContent = "Pick a device name (1-60 characters).";
      return;
    }
    try {
      const result = await sync.enrollDevice({ code, deviceName });
      if (!result.ok) {
        el("enroll-error").textContent = `Enrollment refused: ${result.reason}`;
        return;
      }
    } catch {
      el("enroll-error").textContent = "Enrollment needs the home network — try again when online.";
      return;
    }
    render();
  });

  el("passcode-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const passcode = el("passcode-input").value;
    el("passcode-input").value = "";
    if (!passcode) return;
    try {
      const result = await sync.authenticate({ passcode });
      if (!result.ok) {
        el("session-status").textContent = "Sign-in refused — check the family passcode.";
        return;
      }
      const synced = await sync.syncOnce();
      reportSyncResult(synced);
    } catch {
      setSyncStatus("Offline — cached data is shown, sign-in will work when back online.");
      render();
    }
  });

  el("entry-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = el("entry-text").value.trim();
    const tripId = el("entry-trip").value;
    el("entry-note").textContent = "";
    if (!text) {
      el("entry-note").textContent = "Write something first.";
      return;
    }
    if (!tripId) {
      el("entry-note").textContent = "Create a trip first.";
      return;
    }
    const record = makeRecord("journal-entry", { tripId, text, at: Date.now() }, null);
    el("entry-text").value = "";
    await saveOfflineFirst(record, "entry-note");
  });

  el("trip-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = el("trip-title").value.trim();
    el("trip-note").textContent = "";
    if (!title) {
      el("trip-note").textContent = "A trip needs a title.";
      return;
    }
    if (sync.sessionRole() !== "parent") {
      el("trip-note").textContent = "Only a parent device can create trips.";
      return;
    }
    const record = makeRecord("trip", {
      title,
      destination: el("trip-destination").value.trim(),
      startDate: el("trip-start").value.trim(),
      notes: "",
    }, null);
    el("trip-title").value = "";
    await saveOfflineFirst(record, "trip-note");
  });

  render();
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__dfhTravelBooted) {
  window.__dfhTravelBooted = true;
  boot();
}

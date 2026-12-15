// Ship planner photos: snap the ship's daily planner and keep it on the router's hard drive.
// Browser JS only. Talks to the router's own /cgi-bin/hub-photo over the family Wi-Fi, so it works with no internet.
// Anyone on the Wi-Fi can add and see photos: being on the router's network is the access.
import { TRIP } from "./trip.js";

export const PHOTO_URL = "/cgi-bin/hub-photo";
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

const pad = (n) => String(n).padStart(2, "0");
const isoDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// Day numbers the router accepts (1-14), labelled from the trip plan.
export function dayChoices(trip) {
  return trip.days.slice(0, 14).map((d, i) => ({ day: i + 1, label: `Day ${i + 1} · ${d.title}` }));
}

// Today's trip day; before the trip day 1, after it the last day.
export function defaultDay(trip, now = Date.now()) {
  const days = trip.days.slice(0, 14);
  const today = isoDay(now);
  const index = days.findIndex((d) => d.date === today);
  if (index >= 0) return index + 1;
  return days.length && today > days.at(-1).date ? days.length : 1;
}

// "day4-20261222-091500-123.jpg" -> 4. Only names the router makes count.
const NAME = /^day([1-9]|1[0-4])-\d{8}-\d{6}-\d+\.(jpg|png)$/;
export function photoDayOf(name) {
  const m = NAME.exec(String(name));
  return m ? Number(m[1]) : null;
}

// Photos grouped by day, day 1 first, newest photo first within a day.
export function groupPhotos(names, trip) {
  const choices = dayChoices(trip);
  const byDay = new Map();
  for (const name of names) {
    const day = photoDayOf(name);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(name);
  }
  return [...byDay.keys()].sort((a, b) => a - b).map((day) => ({
    day,
    label: choices.find((c) => c.day === day)?.label || `Day ${day}`,
    names: byDay.get(day).sort().reverse(),
  }));
}

export const photoSrc = (name) => `${PHOTO_URL}?photo=${encodeURIComponent(name)}`;

// The kernel makes the drive read-only when it finds a file system error.
export const READ_ONLY_NOTE = "The router's hard drive is read-only right now, so new photos can't be saved. Repair it with First Aid in Disk Utility on a Mac.";

// What to tell the family after an upload.
export function uploadMessage(status, error) {
  if (status === 201) return "Saved to the router's hard drive.";
  if (error === "no-drive") return "The router's hard drive isn't plugged in, so the photo wasn't saved. Plug it in and try again.";
  if (error === "read-only") return READ_ONLY_NOTE + " The photo wasn't saved.";
  if (error === "not-a-photo") return "That file isn't a JPEG or PNG photo, so it wasn't saved.";
  if (error === "too-big") return "That photo is over 25 MB, so it wasn't saved.";
  return "The photo wasn't saved. Check you're on the family Wi-Fi and try again.";
}

function boot() {
  const $ = (id) => document.getElementById(id);
  const select = $("photo-day");
  const input = $("photo-file");
  const status = $("photo-status");
  const list = $("photo-days");

  for (const { day, label } of dayChoices(TRIP)) {
    const option = document.createElement("option");
    option.value = String(day);
    option.textContent = label;
    select.append(option);
  }
  select.value = String(defaultDay(TRIP));

  async function load() {
    list.replaceChildren();
    let data;
    try {
      const res = await fetch(`${PHOTO_URL}?list`, { cache: "no-store" });
      data = await res.json();
    } catch {
      status.textContent = "Can't reach the router. Check you're on the family Wi-Fi.";
      return;
    }
    if (!data.drive) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = "The router's hard drive isn't plugged in, so there are no photos to show.";
      list.append(p);
      return;
    }
    if (data.readOnly) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = READ_ONLY_NOTE;
      list.append(p);
    }
    const groups = groupPhotos(data.photos || [], TRIP);
    if (!groups.length) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = "No photos yet. Snap the ship's planner to add one.";
      list.append(p);
    }
    for (const group of groups) {
      const h = document.createElement("h3");
      h.className = "day-head";
      h.textContent = group.label;
      const grid = document.createElement("div");
      grid.className = "photo-grid";
      for (const name of group.names) {
        const link = document.createElement("a");
        link.href = photoSrc(name);
        const img = document.createElement("img");
        img.src = photoSrc(name);
        img.loading = "lazy";
        img.alt = `${group.label} photo`;
        link.append(img);
        grid.append(link);
      }
      list.append(h, grid);
    }
  }

  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) {
      status.textContent = uploadMessage(413, "too-big");
      input.value = "";
      return;
    }
    status.textContent = "Saving…";
    try {
      const res = await fetch(`${PHOTO_URL}?day=${encodeURIComponent(select.value)}`, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      status.textContent = uploadMessage(res.status, data.error);
    } catch {
      status.textContent = uploadMessage(0);
    }
    input.value = "";
    load();
  });

  const refresh = () => {
    if (location.hash === "#photos") load();
  };
  window.addEventListener("hashchange", refresh);
  refresh();
}

if (typeof document !== "undefined" && document.getElementById("photos")) boot();

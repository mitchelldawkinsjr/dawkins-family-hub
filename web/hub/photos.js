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

// The family wall: wall posts (kept apart from planner snaps), newest first, by the router's clock in the name.
const STAMP = /-(\d{8})-(\d{6})-(\d+)\.(jpg|png)$/;
const WALL_NAME = /^wall-\d{8}-\d{6}-\d+\.(jpg|png)$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MAX_CAPTION_CHARS = 140;
const MAX_CAPTION_BYTES = 600; // what the router stores; emoji take up to 12 encoded bytes each

export function postedAt(name) {
  const m = STAMP.exec(String(name));
  if (!m) return "";
  const [, d, t] = m;
  const h = Number(t.slice(0, 2));
  return `${MONTHS[Number(d.slice(4, 6)) - 1]} ${Number(d.slice(6))} · ${h % 12 || 12}:${t.slice(2, 4)} ${h < 12 ? "am" : "pm"}`;
}

// The caption as the router accepts it: percent-encoded with only letters, digits and %._~- left,
// cut (never mid-emoji) to fit both limits. Empty text gives "".
export function encodeCaption(text) {
  const chars = [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, MAX_CAPTION_CHARS);
  const enc = (list) => encodeURIComponent(list.join("")).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  while (chars.length && enc(chars).length > MAX_CAPTION_BYTES) chars.pop();
  return enc(chars);
}
export function decodeCaption(value) {
  try {
    return decodeURIComponent(String(value ?? ""));
  } catch {
    return "";
  }
}

// {name, caption} rows from the router -> newest first, each with its caption, time and trip day (if any).
export function wallPosts(posts, trip) {
  return (posts || [])
    .filter((p) => p && WALL_NAME.test(String(p.name)))
    .map((p) => {
      const [, d, t, pid] = STAMP.exec(p.name);
      const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
      const index = trip.days.findIndex((day) => day.date === date);
      return {
        name: p.name,
        caption: decodeCaption(p.caption),
        when: postedAt(p.name),
        label: index >= 0 ? `Day ${index + 1} · ${trip.days[index].title}` : "",
        key: `${d}${t}${pid.padStart(10, "0")}`,
      };
    })
    .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

// What to tell the family after an upload.
export function uploadMessage(status, error) {
  if (status === 201) return "Saved to the router's hard drive.";
  if (error === "no-drive") return "The router's hard drive isn't plugged in, so the photo wasn't saved. Plug it in and try again.";
  if (error === "not-a-photo") return "That file isn't a JPEG or PNG photo, so it wasn't saved.";
  if (error === "too-big") return "That photo is over 25 MB, so it wasn't saved.";
  return "The photo wasn't saved. Check you're on the family Wi-Fi and try again.";
}

// Sends one photo to the router (query "day=N" for the planner, "wall" for the wall); returns what to tell the family.
async function postPhoto(file, query, caption = "") {
  if (file.size > MAX_PHOTO_BYTES) return uploadMessage(413, "too-big");
  const headers = { "Content-Type": file.type || "application/octet-stream" };
  if (caption) headers["X-Caption"] = caption;
  try {
    const res = await fetch(`${PHOTO_URL}?${query}`, { method: "POST", headers, body: file });
    const data = await res.json().catch(() => ({}));
    return uploadMessage(res.status, data.error);
  } catch {
    return uploadMessage(0);
  }
}

async function fetchList(query = "list") {
  const res = await fetch(`${PHOTO_URL}?${query}`, { cache: "no-store" });
  return res.json();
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
      data = await fetchList();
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
    status.textContent = "Saving…";
    status.textContent = await postPhoto(file, `day=${encodeURIComponent(select.value)}`);
    input.value = "";
    load();
  });

  const refresh = () => {
    if (location.hash === "#photos") load();
  };
  window.addEventListener("hashchange", refresh);
  refresh();
}

const STAMPS = ["🌴", "🐠", "🌺", "🐚", "☀️", "🦜"];

function bootBoard() {
  const $ = (id) => document.getElementById(id);
  const board = $("postcard-board");
  const input = $("board-file");
  const status = $("board-status");
  const captionBox = $("board-caption");
  const note = (text) => {
    const p = document.createElement("p");
    p.className = "note board-empty";
    p.textContent = text;
    board.append(p);
  };

  async function load() {
    let data;
    try {
      data = await fetchList("wall-list");
    } catch {
      board.replaceChildren();
      note("Can't reach the router. Check you're on the family Wi-Fi.");
      return;
    }
    board.replaceChildren();
    if (!data.drive) return note("The router's hard drive isn't plugged in, so there are no photos to show.");
    const photos = wallPosts(data.posts, TRIP);
    if (!photos.length) return note("Nothing on the wall yet. Be the first: tap \"Post a photo\".");
    // Two columns filled alternately, so reading across a row stays newest first.
    const cols = [0, 1].map(() => {
      const col = document.createElement("div");
      col.className = "board-col";
      board.append(col);
      return col;
    });
    photos.forEach((p, i) => {
      const card = document.createElement("figure");
      card.className = `pin tint-${i % 4}`;
      const link = document.createElement("a");
      link.href = photoSrc(p.name);
      const img = document.createElement("img");
      img.src = photoSrc(p.name);
      img.loading = "lazy";
      img.alt = p.caption ? `Photo: ${p.caption}` : `Photo posted ${p.when}`;
      link.append(img);
      const stamp = document.createElement("span");
      stamp.className = "stamp";
      stamp.setAttribute("aria-hidden", "true");
      stamp.textContent = STAMPS[i % STAMPS.length];
      const cap = document.createElement("figcaption");
      if (p.caption) {
        const words = document.createElement("p");
        words.className = "pin-caption";
        words.textContent = p.caption;
        cap.append(words);
      }
      const when = document.createElement("time");
      when.textContent = p.label ? `${p.when} · ${p.label}` : p.when;
      cap.append(when);
      card.append(link, stamp, cap);
      cols[i % 2].append(card);
    });
  }

  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    status.textContent = "Posting…";
    const message = await postPhoto(file, "wall", encodeCaption(captionBox.value));
    status.textContent = message;
    if (message === uploadMessage(201)) captionBox.value = "";
    input.value = "";
    load();
  });

  const refresh = () => {
    if (location.hash === "#postcards") load();
  };
  window.addEventListener("hashchange", refresh);
  refresh();
}

if (typeof document !== "undefined" && document.getElementById("photos")) boot();
if (typeof document !== "undefined" && document.getElementById("postcard-board")) bootBoard();

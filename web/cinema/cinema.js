// Family Cinema page. Static: library.js (built on the Mac) sets window.CINEMA; everything else happens here.
// Saved in this browser only: where each video stopped, and playlists.
import {
  addToPlaylist, buildIndex, canPlay, cleanPlaylists, continueWatching, encodePath, familyLists, filterTitles,
  pickRandom, progressOf, resumePoint, searchEpisodes, seasons,
} from "./cinema-core.js";

const PROGRESS_KEY = "cinema.progress.v1";
const LISTS_KEY = "cinema.playlists.v1";
const UP_NEXT_SECONDS = 8;

const index = buildIndex(window.CINEMA || { titles: [] });
const family = familyLists(window.CINEMA, index); // the family's playlists, made with the library (read-only here)
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: playing still works, it just won't remember */
  }
};
const progress = () => {
  const p = read(PROGRESS_KEY, {});
  return p && typeof p === "object" ? p : {};
};
const playlists = () => cleanPlaylists(read(LISTS_KEY, []));

const mediaUrl = (file) => `media/${encodePath(file)}`;
const absMedia = (file) => new URL(mediaUrl(file), location.href).href;
const posterUrl = (t) => (t.poster ? (t.poster.startsWith("media/") ? `media/${encodePath(t.poster.slice(6))}` : encodePath(t.poster)) : "");

function poster(t, cls = "poster") {
  const src = posterUrl(t);
  if (!src) return el("div", `${cls} noimg`, t.title.slice(0, 1));
  const img = el("img", cls);
  img.loading = "lazy";
  img.alt = "";
  img.src = src;
  return img;
}
function bar(pct, done) {
  const b = el("div", done ? "bar done" : "bar");
  const fill = el("span");
  fill.style.width = `${Math.round((done ? 1 : pct) * 100)}%`;
  b.append(fill);
  return b;
}
function button(text, cls, onClick, label) {
  const b = el("button", cls, text);
  b.type = "button";
  if (label) b.setAttribute("aria-label", label);
  b.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick(event);
  });
  return b;
}
function otherApps(file) {
  const box = el("span", "apps");
  const vlc = el("a", "", "VLC");
  vlc.href = `vlc://${absMedia(file)}`;
  const smb = el("a", "", "Kodi / SMB");
  smb.href = `smb://${location.hostname}/Movies/${encodePath(file)}`;
  box.append(vlc, smb);
  return box;
}

// ---- Views: #/ (home), #show/<id>, #lists.
let filterType = "all";
function route() {
  const [view, arg] = location.hash.replace(/^#\/?/, "").split("/");
  for (const id of ["home", "show", "lists"]) $(id).hidden = true;
  if (view === "show" && index.titles[Number(arg)]) renderShow(index.titles[Number(arg)]);
  else if (view === "lists") renderLists(arg);
  else renderHome();
  for (const a of document.querySelectorAll("nav a")) a.toggleAttribute("aria-current", a.getAttribute("href") === `#${view || "/"}` || (view === "show" && a.getAttribute("href") === "#/"));
}

function tile(t) {
  const card = el("article", "tile");
  card.tabIndex = 0;
  card.append(poster(t));
  const h = el("h3", "", t.title);
  if (t.year) h.append(" ", el("small", "", t.year));
  card.append(h);
  const many = t.episodes.length > 1;
  if (many) card.append(el("p", "meta", `${t.episodes.length} episodes`));
  else {
    const p = progressOf(progress()[t.episodes[0].file]);
    if (p.started || p.done) card.append(bar(p.pct, p.done));
  }
  const open = () => (many ? (location.hash = `#show/${t.id}`) : play(t.episodes[0], []));
  card.addEventListener("click", open);
  card.addEventListener("keydown", (e) => e.key === "Enter" && open());
  if (!many) {
    const row = el("div", "tile-actions");
    row.append(button("＋ List", "small", () => pickList(t.episodes[0].file), `Add ${t.title} to a playlist`), otherApps(t.episodes[0].file));
    card.append(row);
  }
  return card;
}

function renderHome() {
  $("home").hidden = false;
  const q = $("q").value;
  // Continue watching
  const cont = continueWatching(progress(), index);
  $("continue").hidden = !cont.length || !!q;
  const row = $("continue-row");
  row.replaceChildren();
  for (const c of cont) {
    const card = el("article", "cont");
    card.tabIndex = 0;
    card.append(poster(c.title, "thumb"));
    const text = el("div", "cont-text");
    text.append(el("strong", "", c.title.title));
    if (c.title.episodes.length > 1) text.append(el("small", "", c.ep.label));
    text.append(bar(c.pct, false));
    card.append(text);
    const go = () => play(c.ep, queueFrom(c.title, c.ep));
    card.addEventListener("click", go);
    card.addEventListener("keydown", (e) => e.key === "Enter" && go());
    row.append(card);
  }
  // Family playlists: one chip each, opens the list
  $("family-lists").hidden = !family.length || !!q;
  $("family-row").replaceChildren(...family.map((l, i) => {
    const a = el("a", "chip", `${l.name} · ${l.items.length}`);
    a.href = `#lists/${i}`;
    return a;
  }));
  // Episode hits for the search
  const hits = searchEpisodes(index, q);
  $("ep-results").hidden = !hits.length;
  const list = $("ep-list");
  list.replaceChildren();
  for (const h of hits) list.append(episodeRow(h.title, h.ep, `${h.title.title} · `));
  // The grid
  const titles = filterTitles(index.titles, { type: filterType, q });
  $("count").textContent = `${titles.length} title${titles.length === 1 ? "" : "s"}`;
  const grid = $("grid");
  grid.replaceChildren(...titles.map(tile));
  $("empty").hidden = titles.length > 0 || hits.length > 0;
}

function queueFrom(title, ep) {
  return title.episodes.length > 1 ? title.episodes.slice(ep.i + 1) : [];
}

function episodeRow(title, ep, prefix = "") {
  const li = el("li", "ep");
  const p = progressOf(progress()[ep.file]);
  const main = el("button", "ep-play");
  main.type = "button";
  main.append(el("span", "ep-label", `${p.done ? "✓ " : "▶ "}${prefix}${ep.label}`));
  if (p.started || p.done) main.append(bar(p.pct, p.done));
  main.addEventListener("click", () => play(ep, queueFrom(title, ep)));
  li.append(main, button("＋", "small", () => pickList(ep.file), `Add ${ep.label} to a playlist`), otherApps(ep.file));
  return li;
}

let showSeason = new Map();
function renderShow(t) {
  $("show").hidden = false;
  const saved = progress();
  const next = resumePoint(t, saved);
  const head = $("show-head");
  head.replaceChildren(poster(t, "show-poster"));
  const info = el("div", "show-info");
  const h = el("h2", "", t.title);
  if (t.year) h.append(" ", el("small", "", t.year));
  const started = t.episodes.some((e) => saved[e.file]);
  info.append(h, el("p", "meta", `${t.episodes.length} episodes`),
    button(`▶ ${started ? "Continue" : "Play"} · ${next.label}`, "primary", () => play(next, queueFrom(t, next))));
  head.append(info);
  const groups = seasons(t);
  const pick = showSeason.get(t.id) ?? next.season;
  const current = groups.find((g) => g.season === pick) || groups[0];
  const tabs = $("season-tabs");
  tabs.replaceChildren();
  tabs.hidden = groups.length < 2;
  for (const g of groups) {
    const b = button(g.season ? `Season ${g.season}` : "Other", g === current ? "tab on" : "tab", () => {
      showSeason.set(t.id, g.season);
      renderShow(t);
    });
    b.setAttribute("aria-pressed", String(g === current));
    tabs.append(b);
  }
  $("episodes").replaceChildren(...current.eps.map((e) => episodeRow(t, e)));
}

const itemName = (hit) => (hit.title.episodes.length > 1 ? `${hit.title.title} · ${hit.ep.label}` : hit.title.title);

function familyCard(list, i) {
  const card = el("section", "plist family");
  card.id = `family-${i}`;
  const head = el("div", "plist-head");
  head.append(
    el("h3", "", `${list.name} · ${list.items.length}`),
    button("▶ Play all", "primary small", () => play(list.items[0].ep, list.items.slice(1).map((x) => x.ep))),
  );
  const ul = el("ul", "plist-items");
  list.items.forEach((hit, n) => {
    const row = el("li", "");
    row.append(button(`▶ ${itemName(hit)}`, "ep-play", () => play(hit.ep, list.items.slice(n + 1).map((x) => x.ep))));
    ul.append(row);
  });
  card.append(head, ul);
  return card;
}

function renderLists(focus) {
  $("lists").hidden = false;
  const box = $("list-box");
  box.replaceChildren();
  if (family.length) {
    box.append(el("h3", "lists-head", "Family playlists"), ...family.map(familyCard), el("h3", "lists-head", "My playlists"));
  }
  const lists = playlists();
  if (!lists.length) box.append(el("p", "meta", "No playlists yet. Tap ＋ List on a movie or ＋ on an episode to start one."));
  lists.forEach((list, li) => {
    const card = el("section", "plist");
    const head = el("div", "plist-head");
    head.append(el("h3", "", `${list.name} · ${list.files.length}`));
    const items = list.files.map((f) => index.byFile.get(f)).filter(Boolean);
    head.append(
      button("▶ Play all", "primary small", () => items.length && play(items[0].ep, items.slice(1).map((x) => x.ep))),
      button("Delete", "small ghost", () => {
        if (!confirm(`Delete the playlist "${list.name}"?`)) return;
        write(LISTS_KEY, lists.filter((_, i) => i !== li));
        renderLists();
      }),
    );
    card.append(head);
    const ul = el("ul", "plist-items");
    list.files.forEach((f, fi) => {
      const hit = index.byFile.get(f);
      if (!hit) return;
      const row = el("li", "");
      const name = hit.title.episodes.length > 1 ? `${hit.title.title} · ${hit.ep.label}` : hit.title.title;
      row.append(
        button(`▶ ${name}`, "ep-play", () => play(hit.ep, items.slice(items.indexOf(hit) + 1).map((x) => x.ep))),
        button("✕", "small ghost", () => {
          lists[li].files.splice(fi, 1);
          write(LISTS_KEY, lists);
          renderLists();
        }, `Remove ${name}`),
      );
      ul.append(row);
    });
    card.append(ul);
    box.append(card);
  });
  const target = focus != null && $(`family-${Number(focus)}`);
  if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
}

// ---- Playlist picker.
let pickFile = null;
function pickList(file) {
  pickFile = file;
  const box = $("pick-lists");
  box.replaceChildren();
  for (const list of playlists()) box.append(button(`＋ ${list.name}`, "", () => saveTo(list.name)));
  $("pick-name").value = "";
  $("pick").showModal();
}
function saveTo(name) {
  write(LISTS_KEY, addToPlaylist(playlists(), name, pickFile));
  $("pick").close();
  toast(`Added to ${String(name).trim() || "My list"}`);
  route();
}
$("pick-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.submitter?.value === "cancel") return $("pick").close();
  saveTo($("pick-name").value);
});

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2200);
}

// ---- The player: resumes where it stopped, saves as it plays, and offers the next episode.
const video = $("video");
let playing = null;
let queue = [];
let lastSave = 0;
let upNextTimer = null;

function saveProgress(force) {
  if (!playing || !(video.duration > 0)) return;
  const now = Date.now();
  if (!force && now - lastSave < 4000) return;
  lastSave = now;
  const all = progress();
  all[playing.file] = { t: Math.floor(video.currentTime), d: Math.floor(video.duration), at: now };
  write(PROGRESS_KEY, all);
}

function play(ep, rest) {
  cancelUpNext();
  if (!canPlay(ep.file)) {
    location.href = `vlc://${absMedia(ep.file)}`; // MKV and friends: hand over to VLC
    return;
  }
  playing = ep;
  queue = rest || [];
  const hit = index.byFile.get(ep.file);
  $("now-title").textContent = hit && hit.title.episodes.length > 1 ? `${hit.title.title} · ${ep.label}` : hit?.title.title || ep.label;
  const saved = progress()[ep.file];
  const state = progressOf(saved);
  video.src = mediaUrl(ep.file);
  video.addEventListener("loadedmetadata", () => {
    if (state.started && !state.done) video.currentTime = saved.t;
  }, { once: true });
  if (!$("player").open) $("player").showModal();
  video.play().catch(() => { /* the browser wants a tap on play: the controls are there */ });
}

function closePlayer() {
  saveProgress(true);
  cancelUpNext();
  video.pause();
  video.removeAttribute("src");
  video.load();
  playing = null;
  if ($("player").open) $("player").close();
  route();
}

function cancelUpNext() {
  clearInterval(upNextTimer);
  upNextTimer = null;
  $("up-next").hidden = true;
}

video.addEventListener("timeupdate", () => saveProgress(false));
video.addEventListener("pause", () => saveProgress(true));
video.addEventListener("ended", () => {
  saveProgress(true);
  const next = queue[0];
  if (!next) return;
  const hit = index.byFile.get(next.file);
  let left = UP_NEXT_SECONDS;
  $("up-next-title").textContent = hit && hit.title.episodes.length > 1 ? `${hit.title.title} · ${next.label}` : hit?.title.title || next.label;
  $("up-next-count").textContent = `in ${left}s`;
  $("up-next").hidden = false;
  upNextTimer = setInterval(() => {
    left -= 1;
    $("up-next-count").textContent = `in ${left}s`;
    if (left <= 0) play(next, queue.slice(1));
  }, 1000);
});
$("up-next-now").addEventListener("click", () => queue[0] && play(queue[0], queue.slice(1)));
$("up-next-cancel").addEventListener("click", cancelUpNext);
$("close-player").addEventListener("click", closePlayer);
$("player").addEventListener("cancel", (e) => {
  e.preventDefault();
  closePlayer();
});
addEventListener("pagehide", () => saveProgress(true));

// ---- Filters, show picker and search.
for (const chip of document.querySelectorAll("[data-type]")) {
  chip.addEventListener("click", () => {
    filterType = chip.dataset.type;
    for (const c of document.querySelectorAll("[data-type]")) c.setAttribute("aria-pressed", String(c === chip));
    if (location.hash.startsWith("#show") || location.hash.startsWith("#lists")) location.hash = "#/";
    else renderHome();
  });
}
const showPick = $("show-pick");
for (const t of index.titles.filter((x) => x.episodes.length > 1).sort((a, b) => a.title.localeCompare(b.title))) {
  const o = el("option", "", t.title);
  o.value = String(t.id);
  showPick.append(o);
}
showPick.addEventListener("change", () => {
  if (showPick.value) location.hash = `#show/${showPick.value}`;
  showPick.value = "";
});
$("q").addEventListener("input", () => {
  if (location.hash.startsWith("#show") || location.hash.startsWith("#lists")) location.hash = "#/";
  else renderHome();
});
// Back goes back in this page's history when we came from inside it, else to the home grid.
let movedInApp = false;
$("back").addEventListener("click", () => (movedInApp ? history.back() : (location.hash = "#/")));

// Surprise me: a show page picks one of its episodes; otherwise pick from the tiles that are showing.
$("surprise").addEventListener("click", () => {
  const [view, arg] = location.hash.replace(/^#\/?/, "").split("/");
  const shown = view === "show" && index.titles[Number(arg)]
    ? [index.titles[Number(arg)]]
    : filterTitles(index.titles, { type: filterType, q: $("q").value });
  const pick = pickRandom(shown);
  if (!pick) return toast("Nothing to pick from");
  toast(`🎲 ${pick.title.episodes.length > 1 ? `${pick.title.title} · ${pick.ep.label}` : pick.title.title}`);
  play(pick.ep, queueFrom(pick.title, pick.ep));
});

addEventListener("hashchange", () => {
  movedInApp = true;
  route();
  scrollTo(0, 0);
});
$("generated").textContent = window.CINEMA?.generated || "";
route();

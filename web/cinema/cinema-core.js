// Family Cinema: the logic with no page in it, shared by cinema.js (browser) and the tests (Node).
// Static files only: the router serves these, the browser does everything, state lives in localStorage.

/** "Show (2001) S01E03.mp4" -> { season: 1, episode: 3, label: "S1 · E3" }. Falls back to a "Season 02" folder. */
export function parseEpisode(file) {
  const name = String(file).split("/").pop().replace(/\.[^.]+$/, "");
  const m = name.match(/\bS(\d{1,2})\s*E(\d{1,3})(?:\s*[-–]?\s*E?\d{1,3})?\b(.*)$/i);
  if (m) {
    const extra = m[3].replace(/^[\s._-]+/, "").replace(/[._]+/g, " ").trim();
    const season = Number(m[1]);
    const episode = Number(m[2]);
    return { season, episode, label: `S${season} · E${episode}${extra ? ` · ${extra}` : ""}` };
  }
  const folder = String(file).match(/\/Season[ ._-]*(\d{1,2})\//i);
  return { season: folder ? Number(folder[1]) : 0, episode: 0, label: name.replace(/[._]+/g, " ").trim() };
}

/** The library from library.js, with per-title episodes worked out once. */
export function buildIndex(lib) {
  const titles = lib.titles.map((t, id) => {
    const many = t.f.length > 1;
    const episodes = t.f.map((file, i) => ({ file, i, ...(many ? parseEpisode(file) : { season: 0, episode: 0, label: t.t }) }));
    return { id, title: t.t, year: t.y || "", kind: t.k, section: t.s, poster: t.p || "", episodes };
  });
  const byFile = new Map();
  for (const t of titles) for (const e of t.episodes) byFile.set(e.file, { title: t, ep: e });
  return { titles, byFile };
}

/** Group a show's episodes by season, in order. Season 0 = no season in the names. */
export function seasons(title) {
  const groups = new Map();
  for (const e of title.episodes) {
    if (!groups.has(e.season)) groups.set(e.season, []);
    groups.get(e.season).push(e);
  }
  return [...groups].sort((a, b) => a[0] - b[0]).map(([season, eps]) => ({ season, eps }));
}

export const RESUME_MIN = 20;    // seconds in before a video counts as started
export const DONE_AT = 0.95;     // this far through counts as watched

/** { pct, done, started } for one saved progress record { t, d }. */
export function progressOf(p) {
  if (!p || !(p.d > 0)) return { pct: 0, done: false, started: false };
  const pct = Math.min(1, Math.max(0, p.t / p.d));
  return { pct, done: pct >= DONE_AT, started: p.t >= RESUME_MIN };
}

/** Continue watching: started and not finished, newest first, one entry per title (its latest episode). */
export function continueWatching(progress, index, limit = 12) {
  const seen = new Set();
  const out = [];
  for (const [file, p] of Object.entries(progress).sort((a, b) => (b[1].at || 0) - (a[1].at || 0))) {
    const hit = index.byFile.get(file);
    const state = progressOf(p);
    if (!hit || seen.has(hit.title.id)) continue;
    seen.add(hit.title.id);
    if (!state.started || state.done) continue;
    out.push({ ...hit, pct: state.pct, t: p.t });
    if (out.length >= limit) break;
  }
  return out;
}

/** The episode to resume or start in a show: the latest one touched (or the one after it if finished), else the first. */
export function resumePoint(title, progress) {
  let best = null;
  for (const e of title.episodes) {
    const p = progress[e.file];
    if (p && (!best || (p.at || 0) > (progress[best.file].at || 0))) best = e;
  }
  if (!best) return title.episodes[0];
  return progressOf(progress[best.file]).done ? title.episodes[best.i + 1] || best : best;
}

/** Filter the home grid: type is all | movie | show | home; q matches titles. */
export function filterTitles(titles, { type = "all", q = "" } = {}) {
  const query = q.trim().toLowerCase();
  return titles.filter((t) => (type === "all" || t.kind === type) && (!query || t.title.toLowerCase().includes(query)));
}

/** Episodes whose name matches q (2+ letters), with their show, for search. */
export function searchEpisodes(index, q, limit = 60) {
  const query = q.trim().toLowerCase();
  if (query.length < 2) return [];
  const out = [];
  for (const t of index.titles) {
    if (t.episodes.length < 2) continue;
    for (const e of t.episodes) {
      if (`${t.title} ${e.label} ${e.file.split("/").pop()}`.toLowerCase().includes(query) && !t.title.toLowerCase().includes(query)) {
        out.push({ title: t, ep: e });
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

/** Browsers play these without transcoding (assuming H.264/AAC inside; HEVC may still fail). */
export const canPlay = (file) => /\.(mp4|m4v|webm)$/i.test(file);

/** Percent-encode each path segment for a media URL. */
export const encodePath = (rel) => String(rel).split("/").map(encodeURIComponent).join("/");

/** Playlists [{ name, files }]: add a file (no duplicates), cleaned of anything malformed. */
export function addToPlaylist(lists, name, file) {
  const clean = cleanPlaylists(lists);
  const n = String(name).trim().slice(0, 60) || "My list";
  let list = clean.find((l) => l.name === n);
  if (!list) clean.push((list = { name: n, files: [] }));
  if (!list.files.includes(file)) list.files.push(file);
  return clean;
}

/** Family playlists baked into library.js ({ n, f }): [{ name, items: [{ title, ep }] }], unknown files dropped. */
export function familyLists(lib, index) {
  const raw = Array.isArray(lib?.lists) ? lib.lists : [];
  return raw
    .filter((l) => l && typeof l.n === "string" && Array.isArray(l.f))
    .map((l) => ({ name: l.n, items: l.f.map((f) => index.byFile.get(f)).filter(Boolean) }))
    .filter((l) => l.items.length);
}

export function cleanPlaylists(lists) {
  return Array.isArray(lists)
    ? lists.filter((l) => l && typeof l.name === "string" && Array.isArray(l.files))
        .map((l) => ({ name: l.name, files: l.files.filter((f) => typeof f === "string").slice(0, 500) })).slice(0, 50)
    : [];
}

/** Surprise me: a random title from what's showing, then a random episode of it. rnd() is in [0, 1). */
export function pickRandom(titles, rnd = Math.random) {
  const list = titles.filter((t) => t.episodes.length);
  if (!list.length) return null;
  const title = list[Math.floor(rnd() * list.length)];
  return { title, ep: title.episodes[Math.floor(rnd() * title.episodes.length)] };
}

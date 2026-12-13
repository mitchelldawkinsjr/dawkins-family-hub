#!/usr/bin/env node
/**
 * WS5 cinema: scan the movie drive once (at home) and write static files for the router to serve:
 * index.html (shell), library.js (the titles as data) and the client from web/cinema/. No runtime code on the router.
 *
 * Usage:
 *   node scripts/build-cinema.mjs --root <share mount> --out <dir>
 *     [--library jellyfin-media] [--posters <out>/posters.json] [--thumbs] [--playlists <file>]...
 *   node scripts/build-cinema.mjs --from <old library.js> --out <dir> [--playlists <file>]...
 *
 * --from: rebuild from a library.js already made (no drive needed); the blocklist is applied again.
 * Family playlists from data/cinema-playlists.json are baked into library.js; --playlists adds more
 * definition files (repeatable), e.g. one kept off git for folders with names in them. See docs/CINEMA.md.
 *
 * --posters: { "<drive path>": { poster, title, year } } from export-jellyfin-posters.mjs (Jellyfin's clean names);
 * matched on the title's folder, then its first file. Otherwise poster.jpg/folder.jpg on the drive is used.
 * --thumbs: for titles still without a poster, grab a frame with ffmpeg into <out>/posters/ (made here, not on the router).
 * Media links are page-relative (media/...), so the page works at whatever address serves it.
 */
import { readdir, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, extname, basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const execFileP = promisify(execFile);

export const VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".mkv", ".avi", ".mov", ".ts", ".wmv"]);
const POSTERS = ["poster.jpg", "folder.jpg", "cover.jpg", "poster.png"];
const SKIP = /^(\.|\$RECYCLE\.BIN$|System Volume Information$|extrafanart$|metadata$)|sample/i;
/** Folders kept out of the cinema on purpose (private family videos). The files stay on the drive. */
export const BLOCKED = ["jellyfin-media/home-videos/MDII Birth VIdeos/"];
export const isBlocked = (rel) => BLOCKED.some((p) => `${rel}/`.startsWith(p) || rel.startsWith(p));

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Relative path -> URL path with every segment percent-encoded (no traversal survives). */
export function encodePath(rel) {
  return rel.split("/").map(encodeURIComponent).join("/");
}

/** "The.Matrix.1999.1080p.mkv" / "Moana (2016)" -> { title, year } */
export function parseTitle(name) {
  let s = name.replace(/\.[^.]+$/, "").replace(/\[[^\]]*\]/g, " ").replace(/[._]+/g, " ");
  // Last year with a title before it, so "2012 (2009)" keeps 2012 as the title.
  const m = [...s.matchAll(/[\s(]+((?:19|20)\d{2})\b/g)].filter((x) => s.slice(0, x.index).trim()).pop();
  const year = m ? m[1] : "";
  if (m) s = s.slice(0, m.index);
  s = s.replace(/\b(1080p|720p|2160p|4k|x26[45]|hevc|bluray|web-?dl|hdr)\b.*$/i, "");
  return { title: s.replace(/[\s()-]+$/, "").replace(/\s+/g, " ").trim() || name, year };
}

async function walk(abs, rel, out) {
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return; // unreadable folder: skip, keep the rest of the list
  }
  for (const e of entries) {
    if (SKIP.test(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (isBlocked(r)) continue;
    if (e.isDirectory()) await walk(join(abs, e.name), r, out);
    else if (VIDEO_EXTS.has(extname(e.name).toLowerCase())) out.videos.push(r);
    else if (POSTERS.includes(e.name.toLowerCase())) out.posters.set(rel, r);
  }
}

/** Returns sections: [{ name, items: [{ title, year, files: [rel], poster }] }] */
export async function scanLibrary(root, library) {
  const libAbs = join(root, library);
  const sections = [];
  for (const e of await readdir(libAbs, { withFileTypes: true })) {
    if (!e.isDirectory() || SKIP.test(e.name)) continue;
    const found = { videos: [], posters: new Map() };
    const base = library ? `${library}/${e.name}` : e.name;
    await walk(join(libAbs, e.name), base, found);
    const groups = new Map();
    for (const v of found.videos.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) { // E9 before E10
      // Group by the first folder under the section (a movie folder or a TV show); loose files stand alone.
      const parts = v.slice(base.length + 1).split("/");
      const key = parts.length > 1 ? `${base}/${parts[0]}` : v;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    }
    const items = [...groups].map(([key, files]) => {
      const poster = found.posters.get(key) ?? found.posters.get(dirname(files[0]));
      return { ...parseTitle(basename(key)), key, files, poster };
    });
    items.sort((a, b) => a.title.localeCompare(b.title));
    if (items.length) sections.push({ name: e.name, items });
  }
  return sections;
}

/** Attach page-relative posters and Jellyfin titles from a posters.json map. */
export function applyPosterMap(sections, map) {
  for (const sec of sections) {
    for (const it of sec.items) {
      const meta = map[it.key] ?? map[it.files[0]];
      if (!meta) continue;
      if (meta.poster) it.posterUrl = meta.poster;
      if (meta.title) Object.assign(it, { title: meta.title, year: meta.year || it.year });
    }
  }
  return sections;
}

const KIND = { movies: "movie", tv: "show" };

/** The library as plain data for library.js: [{ t, y, k, s, p, f }]. Client code lives in web/cinema/. */
export function libraryData(sections, generated) {
  const titles = sections.flatMap((sec) => sec.items.map((it) => ({
    t: it.title,
    y: it.year,
    k: KIND[sec.name] ?? "home",
    s: sec.name,
    p: it.posterUrl || (it.poster ? `media/${it.poster}` : ""),
    f: it.files,
  })));
  return { generated, titles };
}

/** Read the data back out of a library.js made by renderLibrary. */
export function parseLibrary(js) {
  const m = String(js).match(/^\s*window\.CINEMA\s*=\s*([\s\S]*?);?\s*$/);
  if (!m) throw new Error("not a library.js made by build-cinema");
  const data = JSON.parse(m[1]);
  if (!data || !Array.isArray(data.titles)) throw new Error("library.js has no titles");
  return data;
}

/** A library.js rebuilt without the drive: blocked files (and their posters) dropped, titles left empty removed. */
export function filterLibraryTitles(titles) {
  return titles
    .map((t) => ({ ...t, f: (t.f || []).filter((f) => typeof f === "string" && !isBlocked(f)) }))
    .filter((t) => t.f.length)
    .map((t) => (t.p && t.p.startsWith("media/") && isBlocked(t.p.slice(6)) ? { ...t, p: "" } : t));
}

const norm = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Family playlists from definition files: { playlists: [{ name, items: [...] }] }.
 * An item with a "/" is a drive folder or file: every file under it. Otherwise it is a title
 * ("Moana", or "Moana (2016)" to pin the year), all of its episodes in order.
 * Returns { lists: [{ n, f }], missing: [{ list, item }] }. Blocked files can never get in.
 */
export function resolvePlaylists(titles, defs) {
  const lists = [];
  const missing = [];
  for (const def of defs) {
    const name = String(def?.name ?? "").trim().slice(0, 60);
    if (!name || !Array.isArray(def.items)) continue;
    const files = [];
    const add = (f) => !files.includes(f) && !isBlocked(f) && files.push(f);
    for (const raw of def.items) {
      const item = String(raw).trim();
      let hits = [];
      if (item.includes("/")) {
        const prefix = item.replace(/\/+$/, "");
        hits = titles.flatMap((t) => t.f.filter((f) => f === prefix || f.startsWith(`${prefix}/`)));
      } else {
        const m = item.match(/^(.*?)\s*\((\d{4})\)$/);
        const want = norm(m ? m[1] : item);
        const year = m ? m[2] : "";
        hits = titles.filter((t) => norm(t.t) === want && (!year || t.y === year)).flatMap((t) => t.f);
      }
      if (!hits.length) missing.push({ list: name, item });
      hits.forEach(add);
    }
    const existing = lists.find((l) => l.n === name);
    if (existing) files.forEach((f) => !existing.f.includes(f) && existing.f.push(f));
    else if (files.length) lists.push({ n: name, f: files });
  }
  return { lists, missing };
}

/** Playlist definitions from JSON files, in order. A missing default file means no playlists. */
export async function loadPlaylistDefs(paths) {
  const defs = [];
  for (const p of paths) {
    let text;
    try {
      text = await readFile(p, "utf8");
    } catch (e) {
      if (e.code === "ENOENT" && p === DEFAULT_PLAYLISTS) continue;
      throw e;
    }
    const data = JSON.parse(text);
    defs.push(...(Array.isArray(data) ? data : data.playlists || []));
  }
  return defs;
}

/** window.CINEMA = {...}; with "<" escaped so no name can close a script tag or start HTML. */
export function renderLibrary(data) {
  return `window.CINEMA = ${JSON.stringify(data).replace(/</g, "\\u003c")};\n`;
}

const ASSETS = ["cinema.css", "cinema-core.js", "cinema.js"];
const DEFAULT_PLAYLISTS = fileURLToPath(new URL("../data/cinema-playlists.json", import.meta.url));

/** Lite page for old iPads (iOS 9-12): same library.js and media, ES5 script, no modules or <dialog>. */
export function renderLitePage({ v = {}, generatedAt = "" } = {}) {
  const tag = (name) => `${name}?v=${escapeHtml(v[name] ?? "1")}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'">
<title>Family Cinema Lite</title>
<link rel="stylesheet" href="${tag("lite.css")}">
</head><body id="lite">
<div class="top"><h1>🎬 Family Cinema <small>Lite</small></h1>
  <a href="/hub/index.html">← Hub</a><a href="index.html">Full cinema page</a></div>
<div id="player" hidden>
  <p id="now"></p>
  <video id="video" controls playsinline webkit-playsinline preload="none"></video>
  <div class="controls"><button id="next" type="button" class="big" hidden>▶ Next: <span id="next-name"></span></button><button id="stop" type="button" class="big ghost">✕ Stop</button></div>
</div>
<div id="home">
  <input id="q" type="search" placeholder="Search titles" autocomplete="off" aria-label="Search titles">
  <div id="playlists" hidden><h2>Playlists</h2><ul id="playlist-list" class="list"></ul></div>
  <div id="filters"></div>
  <div id="continue" hidden><h2>Continue watching</h2><ul id="continue-list" class="list"></ul></div>
  <h2>Library <small id="count"></small></h2>
  <div id="grid"></div>
  <p id="empty" hidden>Nothing matches.</p>
  <button id="more" type="button" class="big" hidden>Show more</button>
</div>
<div id="title" hidden>
  <button id="back" type="button" class="big ghost">← Back</button>
  <div id="title-head"></div>
  <div id="episodes"></div>
</div>
<div id="plist" hidden>
  <button id="plist-back" type="button" class="big ghost">← Back</button>
  <h2 id="plist-name"></h2>
  <button id="plist-play" type="button" class="big">▶ Play all</button>
  <div id="plist-items"></div>
</div>
<footer>Plays MP4 here and remembers where you stopped (shared with the full cinema page on this device). Other files open in VLC. Updated <span id="generated">${escapeHtml(generatedAt)}</span>.</footer>
<script src="${tag("library.js")}"></script>
<script src="${tag("lite.js")}"></script>
</body></html>
`;
}

/** The page shell. Everything is drawn by cinema.js from library.js; v = cache tags per file. */
export function renderPage({ v = {}, generatedAt = "" } = {}) {
  const tag = (name) => `${name}?v=${escapeHtml(v[name] ?? "1")}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'">
<title>Family Cinema</title>
<link rel="stylesheet" href="${tag("cinema.css")}">
</head><body>
<header>
  <div class="top"><h1>🎬 Family Cinema</h1>
    <nav><a href="#/">Home</a><a href="#lists">Playlists</a></nav>
    <button id="surprise" type="button" title="Play something random from what's showing">🎲 Surprise me</button></div>
  <label>Search <input id="q" type="search" placeholder="Search titles and episodes" autocomplete="off"></label>
  <div class="filters" role="group" aria-label="Filter">
    <button type="button" data-type="all" aria-pressed="true">All</button>
    <button type="button" data-type="movie" aria-pressed="false">Movies</button>
    <button type="button" data-type="show" aria-pressed="false">Shows</button>
    <button type="button" data-type="home" aria-pressed="false">Home videos</button>
    <select id="show-pick" aria-label="Go to a show"><option value="">Pick a show…</option></select>
  </div>
</header>
<main>
  <div id="home">
    <section id="continue" hidden><h2>Continue watching</h2><div id="continue-row" class="row"></div></section>
    <section id="family-lists" hidden><h2>Playlists</h2><div id="family-row" class="chips"></div></section>
    <section id="ep-results" hidden><h2>Episodes</h2><ul id="ep-list"></ul></section>
    <section><h2>Library <small id="count"></small></h2><div id="grid" class="grid"></div>
      <p id="empty" hidden>Nothing matches.</p></section>
  </div>
  <div id="show" hidden>
    <div class="show-top"><button id="back" type="button">← Back</button></div>
    <div id="show-head"></div>
    <div id="season-tabs" role="group" aria-label="Seasons"></div>
    <ul id="episodes"></ul>
  </div>
  <div id="lists" hidden><h2>Playlists</h2><div id="list-box"></div></div>
</main>
<dialog id="pick"><form id="pick-form" method="dialog">
  <h3>Add to a playlist</h3><div id="pick-lists"></div>
  <label>New playlist <input id="pick-name" maxlength="60" placeholder="e.g. Movie night"></label>
  <div><button value="cancel" type="submit" class="ghost">Cancel</button><button value="new" type="submit" class="primary">Add</button></div>
</form></dialog>
<dialog id="player">
  <div class="player-bar"><p id="now-title"></p><button id="close-player" type="button">✕ Close</button></div>
  <video id="video" controls playsinline preload="metadata"></video>
  <div id="up-next" hidden><strong>Up next</strong><span id="up-next-title"></span><span id="up-next-count"></span>
    <div><button id="up-next-now" type="button" class="primary">▶ Play now</button><button id="up-next-cancel" type="button">Cancel</button></div></div>
</dialog>
<div id="toast" role="status" hidden></div>
<footer>Plays MP4 in the browser and remembers where you stopped (on this device only). VLC and Kodi / SMB links work for everything. Updated <span id="generated">${escapeHtml(generatedAt)}</span>.</footer>
<script src="${tag("library.js")}"></script>
<script type="module" src="${tag("cinema.js")}"></script>
</body></html>
`;
}

/** A frame grab for titles with no poster, made here with ffmpeg (never on the router). Returns how many were made. */
export async function makeThumbs(sections, root, outDir, run = defaultFfmpeg) {
  await mkdir(join(outDir, "posters"), { recursive: true });
  let made = 0;
  for (const sec of sections) {
    for (const it of sec.items) {
      if (it.posterUrl || it.poster) continue;
      const rel = `posters/thumb-${createHash("sha1").update(it.key).digest("hex").slice(0, 12)}.jpg`;
      const out = join(outDir, rel);
      const have = await stat(out).catch(() => null);
      if (!have) {
        // 60 s in skips most black intros; short clips fall back to the first second.
        const ok = (await run(join(root, it.files[0]), out, 60)) || (await run(join(root, it.files[0]), out, 1));
        if (!ok) continue;
        made++;
      }
      it.posterUrl = rel;
    }
  }
  return made;
}

async function defaultFfmpeg(input, output, at) {
  try {
    await execFileP("ffmpeg", ["-v", "error", "-y", "-ss", String(at), "-i", input, "-frames:v", "1",
      "-vf", "scale=200:300:force_original_aspect_ratio=increase,crop=200:300", "-q:v", "4", output], { timeout: 60000 });
    return (await stat(output).catch(() => null))?.size > 0;
  } catch {
    return false;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      out: { type: "string" },
      library: { type: "string", default: "jellyfin-media" },
      posters: { type: "string" },
      thumbs: { type: "boolean", default: false },
      from: { type: "string" },
      playlists: { type: "string", multiple: true },
    },
  });
  if ((!values.root && !values.from) || !values.out) {
    console.error("usage: build-cinema.mjs (--root <share mount> | --from <library.js>) --out <dir> [--library ...] [--posters <out>/posters.json] [--thumbs] [--playlists <file>]...");
    process.exit(2);
  }
  await mkdir(values.out, { recursive: true });
  const generatedAt = new Date().toISOString().slice(0, 16).replace("T", " ");
  let data;
  if (values.from) {
    data = { generated: generatedAt, titles: filterLibraryTitles(parseLibrary(await readFile(values.from, "utf8")).titles) };
  } else {
    const sections = await scanLibrary(values.root, values.library);
    if (values.posters) applyPosterMap(sections, JSON.parse(await readFile(values.posters, "utf8")));
    for (const sec of sections) sec.items.sort((x, y) => x.title.localeCompare(y.title));
    if (values.thumbs) console.log(`Thumbnails made: ${await makeThumbs(sections, values.root, values.out)}`);
    data = libraryData(sections, generatedAt);
  }
  const { lists, missing } = resolvePlaylists(data.titles, await loadPlaylistDefs([DEFAULT_PLAYLISTS, ...(values.playlists ?? [])]));
  if (lists.length) data.lists = lists;
  for (const l of lists) console.log(`Playlist "${l.n}": ${l.f.length} videos`);
  for (const m of missing) console.warn(`Playlist "${m.list}": nothing matches "${m.item}"`);
  const v = {};
  const put = async (name, text) => {
    v[name] = createHash("sha1").update(text).digest("hex").slice(0, 10);
    await writeFile(join(values.out, name), text);
  };
  await put("library.js", renderLibrary(data));
  await put("cinema-core.js", await readFile(new URL("../web/cinema/cinema-core.js", import.meta.url), "utf8"));
  await put("cinema.css", await readFile(new URL("../web/cinema/cinema.css", import.meta.url), "utf8"));
  // Tag the core import too, so a new core is never mixed with a cached old one.
  const app = await readFile(new URL("../web/cinema/cinema.js", import.meta.url), "utf8");
  await put("cinema.js", app.replace('"./cinema-core.js"', `"./cinema-core.js?v=${v["cinema-core.js"]}"`));
  await writeFile(join(values.out, "index.html"), renderPage({ v, generatedAt }));
  await put("lite.css", await readFile(new URL("../web/cinema/lite.css", import.meta.url), "utf8"));
  await put("lite.js", await readFile(new URL("../web/cinema/lite.js", import.meta.url), "utf8"));
  await writeFile(join(values.out, "lite.html"), renderLitePage({ v, generatedAt }));
  const secs = [...new Set(data.titles.map((t) => t.s))];
  console.log(`Wrote ${values.out}: index.html, lite.html, library.js, lite.js, lite.css, ${ASSETS.join(", ")}; ${data.titles.length} titles in ${secs.join(", ")}; ${lists.length} playlists`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

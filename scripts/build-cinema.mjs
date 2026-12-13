#!/usr/bin/env node
/**
 * WS5 cinema list: scan the movie drive once (at home) and write one static,
 * self-contained index.html. No runtime code on the router: it only serves the file.
 *
 * Usage:
 *   node scripts/build-cinema.mjs --root <share mount> --out <dir>
 *     [--library jellyfin-media] [--media-base http://192.168.8.1/cinema/media/]
 *     [--smb-base smb://192.168.8.1/Movies/] [--posters <out>/posters.json]
 *
 * --posters: { "<drive path>": { poster, title, year } } from export-jellyfin-posters.mjs (Jellyfin's clean names);
 * matched on the title's folder, then its first file. Otherwise poster.jpg/folder.jpg on the drive is used.
 */
import { readdir, mkdir, writeFile, readFile } from "node:fs/promises";
import { join, extname, basename, dirname } from "node:path";
import { parseArgs } from "node:util";

export const VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".mkv", ".avi", ".mov", ".ts", ".wmv"]);
// Browsers play these without transcoding (assuming H.264/AAC inside; HEVC may still fail).
export const BROWSER_EXTS = new Set([".mp4", ".m4v", ".webm"]);
const POSTERS = ["poster.jpg", "folder.jpg", "cover.jpg", "poster.png"];
const SKIP = /^(\.|\$RECYCLE\.BIN$|System Volume Information$|extrafanart$|metadata$)|sample/i;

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
    for (const v of found.videos.sort()) {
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

function fileLinks(rel, mediaBase, smbBase, label) {
  const http = mediaBase + encodePath(rel);
  const ext = extname(rel).toLowerCase();
  const play = BROWSER_EXTS.has(ext) ? `<a class="play" href="${escapeHtml(http)}">▶ Play</a>` : "";
  return `<li>${label ? `<span class="ep">${escapeHtml(label)}</span>` : ""}${play}` +
    `<a href="${escapeHtml("vlc://" + http)}">VLC</a>` +
    `<a href="${escapeHtml(smbBase + encodePath(rel))}">Kodi / SMB</a>` +
    `<span class="ext">${escapeHtml(ext.slice(1))}</span></li>`;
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

export function renderPage(sections, { mediaBase, smbBase, generatedAt }) {
  const body = sections.map((sec) => {
    const cards = sec.items.map((it) => {
      const src = it.posterUrl ? encodePath(it.posterUrl) : it.poster && mediaBase + encodePath(it.poster);
      const img = src
        ? `<img loading="lazy" alt="" src="${escapeHtml(src)}">`
        : `<div class="noimg">${escapeHtml(it.title.slice(0, 1))}</div>`;
      const links = it.files.length === 1
        ? `<ul>${fileLinks(it.files[0], mediaBase, smbBase)}</ul>`
        : `<details><summary>${it.files.length} episodes</summary><ul>${it.files
            .map((f) => fileLinks(f, mediaBase, smbBase, parseTitle(basename(f)).title)).join("")}</ul></details>`;
      return `<article data-t="${escapeHtml(it.title.toLowerCase())}">${img}<h3>${escapeHtml(it.title)}` +
        `${it.year ? ` <small>${escapeHtml(it.year)}</small>` : ""}</h3>${links}</article>`;
    }).join("");
    return `<section><h2>${escapeHtml(sec.name)} <small>${sec.items.length}</small></h2><div class="grid">${cards}</div></section>`;
  }).join("");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Family Cinema</title>
<style>
body{margin:0;font:16px system-ui,sans-serif;background:#0b1530;color:#eef}
header{padding:16px;background:#12224a;position:sticky;top:0;z-index:1}
h1{margin:0 0 8px;font-size:22px}input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:8px;border:0}
section{padding:8px 16px}h2{text-transform:capitalize}h2 small,h3 small{opacity:.6;font-weight:400}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
article{background:#16285a;border-radius:10px;overflow:hidden;padding-bottom:8px}
article img,.noimg{width:100%;aspect-ratio:2/3;object-fit:cover;display:block;background:#223}
.noimg{display:flex;align-items:center;justify-content:center;font-size:48px;opacity:.5}
h3{font-size:15px;margin:8px}ul{list-style:none;margin:0;padding:0 8px}li{margin:4px 0;font-size:14px}
a{display:inline-block;color:#9cf;margin-right:8px;padding:6px 0;min-height:24px}a.play{color:#7f7;font-weight:600}
.ext,.ep{opacity:.6;font-size:12px;margin-right:6px}details summary{margin:0 8px;cursor:pointer}
footer{padding:16px;opacity:.6;font-size:13px}
</style></head><body>
<header><h1>🎬 Family Cinema</h1><label>Search <input id="q" type="search" placeholder="Search titles" autocomplete="off"></label></header>
<main>${body || "<p style=\"padding:16px\">No videos found.</p>"}</main>
<footer>▶ Play works for MP4 in the browser. For MKV and others tap VLC, or open the Movies share in Kodi. Updated ${escapeHtml(generatedAt)}.</footer>
<script>
document.getElementById("q").addEventListener("input",e=>{const q=e.target.value.toLowerCase();
for(const a of document.querySelectorAll("article"))a.hidden=!a.dataset.t.includes(q);});
</script>
</body></html>
`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      out: { type: "string" },
      library: { type: "string", default: "jellyfin-media" },
      "media-base": { type: "string", default: "http://192.168.8.1/cinema/media/" },
      "smb-base": { type: "string", default: "smb://192.168.8.1/Movies/" },
      posters: { type: "string" },
    },
  });
  if (!values.root || !values.out) {
    console.error("usage: build-cinema.mjs --root <share mount> --out <dir> [--library ...] [--media-base URL] [--smb-base URL]");
    process.exit(2);
  }
  const sections = await scanLibrary(values.root, values.library);
  if (values.posters) {
    applyPosterMap(sections, JSON.parse(await readFile(values.posters, "utf8")));
    for (const sec of sections) sec.items.sort((x, y) => x.title.localeCompare(y.title));
  }
  const html = renderPage(sections, {
    mediaBase: values["media-base"],
    smbBase: values["smb-base"],
    generatedAt: new Date().toISOString().slice(0, 16).replace("T", " "),
  });
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "index.html"), html);
  const n = sections.reduce((t, s) => t + s.items.length, 0);
  console.log(`Wrote ${join(values.out, "index.html")}: ${n} titles in ${sections.map((s) => s.name).join(", ")}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

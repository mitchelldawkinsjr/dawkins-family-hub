import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { renderLitePage } from "../scripts/build-cinema.mjs";

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

/** Code with comments and string literals blanked, so the syntax checks only see code. */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

test("lite.js is ES5 only: nothing iOS 9 to 12 Safari can't run", async () => {
  const code = codeOnly(await read("../web/cinema/lite.js"));
  const banned = {
    "arrow function": /=>/,
    "template string": /`/,
    "let/const/class": /\b(let|const|class)\s/,
    "async/await/modules": /\b(async|await|import|export)\b/,
    "for...of": /for\s*\([^)]*\bof\b/,
    "spread/rest": /\.\.\./,
    "ES6+ globals": /\b(Map|Set|WeakMap|Promise|Symbol|fetch|Proxy|Reflect)\b/,
    "ES6+ methods": /\.(includes|startsWith|endsWith|find|findIndex|padStart|padEnd|assign|from|entries|values)\(/,
    "optional chaining / ??": /\?\.|\?\?/,
    "default parameters": /function\s*\w*\([^)]*=/,
  };
  for (const [name, re] of Object.entries(banned)) assert.doesNotMatch(code, re, name);
  new vm.Script(await read("../web/cinema/lite.js")); // and it parses
});

test("lite.css avoids what old Safari lacks", async () => {
  const css = (await read("../web/cinema/lite.css")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /display:\s*grid|(^|[\s;{])(row-|column-)?gap\s*:|var\(|:is\(|:where\(|(^|[\s;{])inset\s*:|aspect-ratio/m);
});

test("lite page: same library.js, classic scripts, no remote assets, nothing from the trip", () => {
  const html = renderLitePage({ v: { "library.js": "abc", "lite.js": "def" }, generatedAt: "2026-12-13 05:00" });
  assert.match(html, /<script src="library\.js\?v=abc"><\/script>/);
  assert.match(html, /<script src="lite\.js\?v=def"><\/script>/);
  assert.doesNotMatch(html, /type="module"|<dialog|https?:\/\/|trip\.js/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /<body id="lite">/);
});

test("the hub links to the lite page and still to the full one", async () => {
  const hub = await read("../web/hub/index.html");
  assert.match(hub, /href="\/cinema\/lite\.html"/);
  assert.match(hub, /href="\/cinema\/index\.html"/);
});

test("lite helpers read the library the way the main page does", async () => {
  const ctx = { CINEMA: { titles: [
    { t: "Show", y: "2001", k: "show", s: "tv", p: "media/jellyfin-media/tv/Show/poster.jpg",
      f: ["jellyfin-media/tv/Show/Show S02E01.mp4", "jellyfin-media/tv/Show/Show S01E02 Pilot part 2.mp4", "jellyfin-media/tv/Show/Show S01E01.mkv"] },
    { t: "Film #1", y: "", k: "movie", s: "movies", p: "posters/a b.jpg", f: ["jellyfin-media/movies/Film #1.mp4"] },
  ] } };
  vm.runInNewContext(await read("../web/cinema/lite.js"), ctx);
  const L = ctx.CinemaLite;
  const plain = (x) => JSON.parse(JSON.stringify(x)); // objects from the vm realm have other prototypes
  const titles = L.buildTitles(ctx.CINEMA);
  assert.equal(titles[0].episodes[1].label, "S1 · E2 · Pilot part 2");
  assert.deepEqual(plain(L.seasons(titles[0]).map((g) => [g.season, g.eps.map((e) => e.episode)])), [[1, [2, 1]], [2, [1]]]);
  assert.equal(titles[1].episodes[0].label, "Film #1");
  assert.deepEqual(plain(L.filterTitles(titles, "movie", "").map((t) => t.title)), ["Film #1"]);
  assert.deepEqual(plain(L.filterTitles(titles, "all", " sho ").map((t) => t.title)), ["Show"]);
  assert.equal(L.mediaUrl("jellyfin-media/movies/Film #1.mp4"), "media/jellyfin-media/movies/Film%20%231.mp4");
  assert.equal(L.posterUrl("media/jellyfin-media/tv/Show/poster.jpg"), "media/jellyfin-media/tv/Show/poster.jpg");
  assert.equal(L.posterUrl("posters/a b.jpg"), "posters/a%20b.jpg");
  assert.equal(L.canPlay("x.mp4"), true);
  assert.equal(L.canPlay("x.mkv"), false);
  assert.deepEqual(plain(L.progressOf({ t: 30, d: 100 })), { pct: 0.3, done: false, started: true });
  assert.equal(L.progressOf({ t: 96, d: 100 }).done, true);
  assert.equal(L.clock(3725), "1:02:05");
  assert.equal(L.clock(65), "1:05");
});

test("lite reads the family playlists from library.js and drops what it can't find", async () => {
  const ctx = { CINEMA: { titles: [
    { t: "Show", y: "", k: "show", s: "tv", p: "", f: ["tv/Show/Show S01E01.mp4", "tv/Show/Show S01E02.mkv"] },
    { t: "Film", y: "", k: "movie", s: "movies", p: "", f: ["movies/Film.mp4"] },
  ], lists: [{ n: "Kids", f: ["movies/Film.mp4", "missing.mp4", "tv/Show/Show S01E02.mkv"] }, { n: "Gone", f: ["x.mp4"] }, { n: 1, f: [] }] } };
  vm.runInNewContext(await read("../web/cinema/lite.js"), ctx);
  const L = ctx.CinemaLite;
  const titles = L.buildTitles(ctx.CINEMA);
  const lists = L.buildLists(ctx.CINEMA, L.indexFiles(titles));
  assert.equal(lists.length, 1);
  assert.equal(lists[0].name, "Kids");
  assert.deepEqual(JSON.parse(JSON.stringify(lists[0].items.map((x) => x.ep.file))), ["movies/Film.mp4", "tv/Show/Show S01E02.mkv"]);
  assert.equal(L.buildLists({ titles: [] }, {}).length, 0);
  assert.equal(L.buildLists({ titles: [], lists: "nope" }, {}).length, 0);
});

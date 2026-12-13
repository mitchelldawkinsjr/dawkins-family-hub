import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTitle, encodePath, scanLibrary, renderPage, libraryData, renderLibrary, makeThumbs } from "../scripts/build-cinema.mjs";
import { mediaPath, parseRange, createCinemaServer } from "../scripts/serve-cinema.mjs";

test("parseTitle handles Jellyfin folders and scene names", () => {
  assert.deepEqual(parseTitle("Moana (2016)"), { title: "Moana", year: "2016" });
  assert.deepEqual(parseTitle("The.Matrix.1999.1080p.BluRay.x264.mkv"), { title: "The Matrix", year: "1999" });
  assert.deepEqual(parseTitle("Bluey"), { title: "Bluey", year: "" });
  assert.deepEqual(parseTitle("2012 (2009).mp4"), { title: "2012", year: "2009" });
});

test("encodePath percent-encodes each segment", () => {
  assert.equal(encodePath("a b/c#d/../e?.mp4"), "a%20b/c%23d/../e%3F.mp4");
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "cinema-"));
  const lib = join(root, "jellyfin-media");
  await mkdir(join(lib, "movies", "Moana (2016)"), { recursive: true });
  await writeFile(join(lib, "movies", "Moana (2016)", "Moana (2016).mp4"), "0123456789");
  await writeFile(join(lib, "movies", "Moana (2016)", "poster.jpg"), "img");
  await writeFile(join(lib, "movies", `<img src=x onerror=alert(1)>.mkv`), "x");
  await mkdir(join(lib, "tv", "Bluey", "Season 01"), { recursive: true });
  await writeFile(join(lib, "tv", "Bluey", "Season 01", "Bluey S01E01.mkv"), "x");
  await writeFile(join(lib, "tv", "Bluey", "Season 01", "Bluey S01E02.mkv"), "x");
  await writeFile(join(lib, "tv", "Bluey", "notes.txt"), "x");
  await mkdir(join(lib, "$RECYCLE.BIN"), { recursive: true });
  return root;
}

test("scanLibrary groups movies and shows, finds posters, skips non-video", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sections = await scanLibrary(root, "jellyfin-media");
  assert.deepEqual(sections.map((s) => s.name).sort(), ["movies", "tv"]);
  const movies = sections.find((s) => s.name === "movies").items;
  const moana = movies.find((i) => i.title === "Moana");
  assert.equal(moana.poster, "jellyfin-media/movies/Moana (2016)/poster.jpg");
  assert.deepEqual(moana.files, ["jellyfin-media/movies/Moana (2016)/Moana (2016).mp4"]);
  const bluey = sections.find((s) => s.name === "tv").items[0];
  assert.equal(bluey.title, "Bluey");
  assert.equal(bluey.files.length, 2);
});

test("library.js carries every title as data and cannot break out of its script", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = libraryData(await scanLibrary(root, "jellyfin-media"), "now");
  const moana = data.titles.find((x) => x.t === "Moana");
  assert.deepEqual(moana, {
    t: "Moana", y: "2016", k: "movie", s: "movies",
    p: "media/jellyfin-media/movies/Moana (2016)/poster.jpg", f: ["jellyfin-media/movies/Moana (2016)/Moana (2016).mp4"],
  });
  assert.equal(data.titles.find((x) => x.t === "Bluey").k, "show");
  const js = renderLibrary(data);
  assert.ok(!js.includes("<"), "no raw < anywhere, so no </script> or <img> survives");
  const window = {};
  new Function("window", js)(window); // it is plain data that parses back to the same thing
  assert.deepEqual(window.CINEMA, data);
});

test("renderPage is a shell with cache-tagged assets, a strict CSP and no inline script", () => {
  const html = renderPage({ v: { "cinema.js": "abc", "library.js": "def" }, generatedAt: "<now>" });
  assert.ok(html.includes('src="cinema.js?v=abc"') && html.includes('src="library.js?v=def"'));
  assert.ok(html.includes("script-src 'self'"));
  assert.doesNotMatch(html, /<script>(?!<)/);
  assert.doesNotMatch(html, /https?:\/\//, "no absolute URLs: works at any address");
  assert.ok(html.includes("&lt;now&gt;"));
  for (const id of ["surprise", "q", "grid", "continue-row", "show-head", "season-tabs", "episodes", "player", "video", "up-next", "pick"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});

test("makeThumbs only grabs frames for titles with no poster, and skips failures", async (t) => {
  const root = await fixture();
  const out = await mkdtemp(join(tmpdir(), "cinema-out-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const sections = await scanLibrary(root, "jellyfin-media");
  const calls = [];
  const made = await makeThumbs(sections, root, out, async (input, output, at) => {
    calls.push([input.slice(root.length), at]);
    if (input.includes("onerror")) return false; // pretend this file has no video stream
    await writeFile(output, "jpg");
    return true;
  });
  assert.equal(made, 1); // Bluey; Moana has a poster; the hostile name fails both tries
  const bluey = sections.find((s) => s.name === "tv").items[0];
  assert.match(bluey.posterUrl, /^posters\/thumb-[0-9a-f]{12}\.jpg$/);
  assert.equal(calls.filter(([f]) => f.includes("onerror")).length, 2);
  assert.ok(!sections.find((s) => s.name === "movies").items.find((i) => i.title === "Moana").posterUrl);
  const again = [];
  assert.equal(await makeThumbs(sections, root, out, async (input) => (again.push(input), false)), 0);
  assert.ok(again.every((f) => f.includes("onerror")), "titles that got a thumb are not redone; failures retry");
});

test("mediaPath confines requests to the root", () => {
  assert.equal(mediaPath("/srv/m", "/media/a%20b.mp4"), "/srv/m/a b.mp4");
  assert.equal(mediaPath("/srv/m", "/media/../etc/passwd"), null);
  assert.equal(mediaPath("/srv/m", "/media/%2e%2e%2fetc%2fpasswd"), null);
  assert.equal(mediaPath("/srv/m", "/media/%E0%A4%A"), null);
  assert.equal(mediaPath("/srv/m", "/media/"), null);
});

test("parseRange handles open, suffix and bad ranges", () => {
  assert.deepEqual(parseRange("bytes=0-", 10), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=2-4", 10), { start: 2, end: 4 });
  assert.deepEqual(parseRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.equal(parseRange("bytes=20-", 10), null);
  assert.equal(parseRange("items=0-1", 10), null);
});

test("server serves the page and byte ranges to LAN clients", async (t) => {
  const root = await fixture();
  const page = join(root, "page");
  await mkdir(page);
  await writeFile(join(page, "index.html"), "<p>hi</p>");
  await writeFile(join(page, "cinema.js"), "app();");
  await writeFile(join(page, "posters.json"), "{}");
  const server = createCinemaServer({ pageDir: page, root });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(base + "/")).text(), "<p>hi</p>");
  const r = await fetch(base + "/media/jellyfin-media/movies/Moana%20(2016)/Moana%20(2016).mp4", { headers: { range: "bytes=2-4" } });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), "234");
  assert.equal((await fetch(base + "/media/..%2f..%2fetc/passwd")).status, 404);
  assert.equal((await fetch(base + "/", { method: "POST" })).status, 405);
  const app = await fetch(base + "/cinema.js");
  assert.equal(app.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(await app.text(), "app();");
  assert.equal((await fetch(base + "/posters.json")).status, 404); // only the page's own files
});

test("mapRows maps Jellyfin paths onto drive paths and drops unsafe rows", async () => {
  const { mapRows } = await import("../scripts/export-jellyfin-posters.mjs");
  const rows = [
    { ItemId: "abc123", ItemPath: "/media-t480v2/tv/Bluey", ImagePath: "/config/metadata/library/ab/abc123/poster.jpg", Name: "Bluey", ProductionYear: 2018 },
    { ItemId: "def", ItemPath: "/media-pro4/other.mp4", ImagePath: "/config/x.jpg" },
    { ItemId: "bad", ItemPath: "/media-t480v2/m.mp4", ImagePath: "/config/../etc/passwd" },
    { ItemId: "../", ItemPath: "/media-t480v2/o.mp4", ImagePath: "/config/o.jpg" },
    { ItemId: "../evil", ItemPath: "/media-t480v2/n.mp4", ImagePath: "/config/n.jpg" },
  ];
  assert.deepEqual(mapRows(rows, { mediaPrefix: "/media-t480v2/", library: "jellyfin-media" }), [
    { rel: "jellyfin-media/tv/Bluey", src: "metadata/library/ab/abc123/poster.jpg", name: "abc123.jpg", title: "Bluey", year: "2018" },
    { rel: "jellyfin-media/n.mp4", src: "n.jpg", name: "e.jpg", title: "", year: "" },
  ]);
});

test("applyPosterMap prefers the folder, falls back to the first file, and stays page-relative", async (t) => {
  const { applyPosterMap } = await import("../scripts/build-cinema.mjs");
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sections = applyPosterMap(await scanLibrary(root, "jellyfin-media"), {
    "jellyfin-media/tv/Bluey": { poster: "posters/b.jpg", title: "Bluey <3", year: "2018" },
    "jellyfin-media/movies/Moana (2016)/Moana (2016).mp4": { poster: "posters/m.jpg", title: "", year: "" },
  });
  const js = renderLibrary(libraryData(sections, "now"));
  assert.ok(js.includes('"p":"posters/b.jpg"'));
  assert.ok(js.includes('"p":"posters/m.jpg"'));
  assert.ok(js.includes('"t":"Bluey \\u003c3","y":"2018"')); // Jellyfin names are escaped too
  assert.ok(js.includes('"t":"Moana","y":"2016"')); // empty Jellyfin title keeps the parsed one
});

test("blocked folders (the birth videos) never reach the cinema; look-alike names do", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cinema-block-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (rel) => { await mkdir(join(root, rel, ".."), { recursive: true }); await writeFile(join(root, rel), "x"); };
  await put("jellyfin-media/home-videos/MDII Birth VIdeos/VID00015.MP4");
  await put("jellyfin-media/home-videos/MDII Birth VIdeos/poster.jpg");
  await put("jellyfin-media/home-videos/Beach Day/clip.mp4");
  await put("jellyfin-media/movies/Jurassic World Rebirth (2025)/Jurassic World Rebirth (2025).mp4");
  const data = libraryData(await scanLibrary(root, "jellyfin-media"), "now");
  const files = data.titles.flatMap((x) => x.f);
  assert.ok(!files.some((f) => /Birth VIdeos/.test(f)), "birth videos left out");
  assert.ok(!data.titles.some((x) => x.t === "MDII Birth VIdeos"));
  assert.ok(files.includes("jellyfin-media/home-videos/Beach Day/clip.mp4"));
  assert.ok(files.some((f) => /Jurassic World Rebirth/.test(f)), "a title that only contains 'birth' stays");
});

test("family playlists: titles in order with all episodes, folders, pinned years, never blocked files", async () => {
  const { resolvePlaylists } = await import("../scripts/build-cinema.mjs");
  const titles = [
    { t: "Bluey", y: "2018", k: "show", s: "tv", f: ["jellyfin-media/tv/Bluey/Bluey S01E01.mp4", "jellyfin-media/tv/Bluey/Bluey S01E02.mp4"] },
    { t: "Moana", y: "2016", k: "movie", s: "movies", f: ["jellyfin-media/movies/Moana (2016)/Moana.mp4"] },
    { t: "Moana", y: "2024", k: "movie", s: "movies", f: ["jellyfin-media/movies/Moana 2 (2024)/Moana 2.mp4"] },
    { t: "Pokémon Detective Pikachu", y: "2019", k: "movie", s: "movies", f: ["jellyfin-media/movies/pika.mp4"] },
    { t: "Beach day", y: "", k: "home", s: "home-videos", f: ["jellyfin-media/home-videos/Kids/beach.mp4", "jellyfin-media/home-videos/Kids/Park/park.mp4"] },
    { t: "Birth", y: "", k: "home", s: "home-videos", f: ["jellyfin-media/home-videos/MDII Birth VIdeos/VID00015.MP4"] },
  ];
  const { lists, missing } = resolvePlaylists(titles, [
    { name: "Movie night", items: ["Moana (2016)", "pokemon detective pikachu", "Frozen"] },
    { name: "Shows", items: ["bluey"] },
    { name: "Our videos", items: ["jellyfin-media/home-videos/Kids/", "jellyfin-media/home-videos/MDII Birth VIdeos", "jellyfin-media/home-videos"] },
    { name: "Shows", items: ["Bluey", "Moana (2024)"] },
    { name: "Empty", items: ["Nope"] },
    { name: " ", items: ["Bluey"] },
    { items: ["Bluey"] },
  ]);
  assert.deepEqual(lists, [
    { n: "Movie night", f: ["jellyfin-media/movies/Moana (2016)/Moana.mp4", "jellyfin-media/movies/pika.mp4"] },
    { n: "Shows", f: ["jellyfin-media/tv/Bluey/Bluey S01E01.mp4", "jellyfin-media/tv/Bluey/Bluey S01E02.mp4", "jellyfin-media/movies/Moana 2 (2024)/Moana 2.mp4"] },
    { n: "Our videos", f: ["jellyfin-media/home-videos/Kids/beach.mp4", "jellyfin-media/home-videos/Kids/Park/park.mp4"] },
  ]);
  assert.deepEqual(missing, [
    { list: "Movie night", item: "Frozen" },
    { list: "Empty", item: "Nope" },
  ]);
  assert.ok(!JSON.stringify(lists).includes("Birth VIdeos"), "the birth videos never get into a playlist, even by a parent folder");
});

test("rebuild from an old library.js: same data back, blocklist applied again, playlists kept as data", async () => {
  const { parseLibrary, filterLibraryTitles, renderLibrary, resolvePlaylists } = await import("../scripts/build-cinema.mjs");
  const old = {
    generated: "then",
    titles: [
      { t: "A <b>", y: "", k: "movie", s: "movies", p: "", f: ["jellyfin-media/movies/a.mp4"] },
      { t: "Birth", y: "", k: "home", s: "home-videos", p: "media/jellyfin-media/home-videos/MDII Birth VIdeos/poster.jpg", f: ["jellyfin-media/home-videos/MDII Birth VIdeos/VID00015.MP4"] },
      { t: "Mixed", y: "", k: "home", s: "home-videos", p: "media/jellyfin-media/home-videos/MDII Birth VIdeos/x.jpg", f: ["jellyfin-media/home-videos/MDII Birth VIdeos/VID00016.MP4", "jellyfin-media/home-videos/ok.mp4"] },
    ],
  };
  const back = parseLibrary(renderLibrary(old));
  assert.deepEqual(back, old);
  const titles = filterLibraryTitles(back.titles);
  assert.deepEqual(titles.map((t) => [t.t, t.p, t.f]), [
    ["A <b>", "", ["jellyfin-media/movies/a.mp4"]],
    ["Mixed", "", ["jellyfin-media/home-videos/ok.mp4"]],
  ]);
  const data = { generated: "now", titles, lists: resolvePlaylists(titles, [{ name: "L", items: ["a <b>"] }]).lists };
  const js = renderLibrary(data);
  assert.ok(!js.includes("<"));
  assert.deepEqual(parseLibrary(js).lists, [{ n: "L", f: ["jellyfin-media/movies/a.mp4"] }]);
  assert.throws(() => parseLibrary("alert(1)"), /not a library\.js/);
});

test("the playlist definitions in the repo parse and stay inside the library", async () => {
  const { loadPlaylistDefs } = await import("../scripts/build-cinema.mjs");
  const { fileURLToPath } = await import("node:url");
  const defs = await loadPlaylistDefs([fileURLToPath(new URL("../data/cinema-playlists.json", import.meta.url))]);
  assert.ok(Array.isArray(defs));
  for (const d of defs) {
    assert.equal(typeof d.name, "string");
    assert.ok(d.name.trim() && d.name.length <= 60, d.name);
    assert.ok(Array.isArray(d.items) && d.items.length, d.name);
    for (const item of d.items) {
      assert.equal(typeof item, "string");
      assert.ok(!/MDII Birth VIdeos/i.test(item), "no birth videos in a playlist");
      assert.ok(!item.includes("..") && !item.startsWith("/"), item);
      // The repo is public: home videos and imports (family names) go in a private --playlists file.
      assert.ok(!item.includes("/") || /^jellyfin-media\/(movies|tv)\//.test(item), `only movies and shows here: ${item}`);
      // Files checked by eye that hold a different (older-rated) film than their library title says.
      assert.ok(!/Deathly Hallows|Chronicles of Riddick|Next Karate Kid/.test(item), `mislabeled file: ${item}`);
      // Kept out on owner request (The Goonies file has ads recorded in; it stays in the library).
      assert.ok(!/The Goonies/.test(item), `kept out of playlists: ${item}`);
    }
  }
  assert.equal(new Set(defs.map((d) => d.name)).size, defs.length, "playlist names are unique");
});

test("both pages have a place for the family playlists", async () => {
  const { renderLitePage } = await import("../scripts/build-cinema.mjs");
  const full = renderPage({});
  for (const id of ["family-lists", "family-row", "list-box"]) assert.ok(full.includes(`id="${id}"`), id);
  const lite = renderLitePage({});
  for (const id of ["playlists", "playlist-list", "plist", "plist-name", "plist-play", "plist-items", "plist-back"]) assert.ok(lite.includes(`id="${id}"`), id);
});

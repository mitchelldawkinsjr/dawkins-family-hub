import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTitle, encodePath, scanLibrary, renderPage } from "../scripts/build-cinema.mjs";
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

test("renderPage escapes hostile file names and only offers browser play for mp4", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = renderPage(await scanLibrary(root, "jellyfin-media"), {
    mediaBase: "http://192.168.8.1/cinema/media/", smbBase: "smb://192.168.8.1/Movies/", generatedAt: "now",
  });
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes('href="http://192.168.8.1/cinema/media/jellyfin-media/movies/Moana%20(2016)/Moana%20(2016).mp4"'));
  assert.equal((html.match(/▶ Play<\/a>/g) ?? []).length, 1);
  assert.ok(html.includes("2 episodes"));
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

test("applyPosterMap prefers the folder, falls back to the first file, and renders page-relative", async (t) => {
  const { applyPosterMap } = await import("../scripts/build-cinema.mjs");
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sections = applyPosterMap(await scanLibrary(root, "jellyfin-media"), {
    "jellyfin-media/tv/Bluey": { poster: "posters/b.jpg", title: "Bluey <3", year: "2018" },
    "jellyfin-media/movies/Moana (2016)/Moana (2016).mp4": { poster: "posters/m.jpg", title: "", year: "" },
  });
  const html = renderPage(sections, { mediaBase: "http://h/media/", smbBase: "smb://h/M/", generatedAt: "now" });
  assert.ok(html.includes('src="posters/b.jpg"'));
  assert.ok(html.includes('src="posters/m.jpg"'));
  assert.ok(html.includes("Bluey &lt;3 <small>2018</small>")); // Jellyfin names are escaped too
  assert.ok(html.includes("Moana <small>2016</small>")); // empty Jellyfin title keeps the parsed one
});

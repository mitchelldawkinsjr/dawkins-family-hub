// Planner photos: the router's CGI script (run here with sh) and the hub page's helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dayChoices, defaultDay, photoDayOf, groupPhotos, uploadMessage, photoSrc } from "../web/hub/photos.js";

const SCRIPT = fileURLToPath(new URL("../web/cgi-bin/hub-photo", import.meta.url));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function rig({ mounted = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hub-photo-"));
  const mounts = join(root, "mountd");
  const drive = join(mounts, "disk1_part1");
  mkdirSync(drive, { recursive: true });
  const mountsFile = join(root, "mounts");
  writeFileSync(mountsFile, mounted ? `/dev/sda1 ${drive} exfat rw 0 0\n` : "");
  return { drive, folder: join(drive, "cruise-photos"), env: { HUB_PHOTO_MOUNTS: mounts, HUB_PHOTO_MOUNTS_FILE: mountsFile } };
}

function cgi(env, method, query, body = Buffer.alloc(0), length = body.length) {
  const out = spawnSync("sh", [SCRIPT], {
    input: body,
    env: { PATH: env.PATH || process.env.PATH, REQUEST_METHOD: method, QUERY_STRING: query, CONTENT_LENGTH: String(length), ...env },
  });
  const raw = out.stdout;
  const split = raw.indexOf("\r\n\r\n");
  const head = raw.subarray(0, split).toString();
  const bodyOut = raw.subarray(split + 4);
  const status = Number(/^Status: (\d+)/.exec(head)[1]);
  let json = null;
  if (/application\/json/.test(head)) json = JSON.parse(bodyOut.toString());
  return { status, head, body: bodyOut, json };
}

test("upload saves a JPEG or PNG on the drive under a name the router picks", () => {
  const r = rig();
  const a = cgi(r.env, "POST", "day=4", JPEG);
  assert.equal(a.status, 201);
  assert.match(a.json.name, /^day4-\d{8}-\d{6}-\d+\.jpg$/);
  const b = cgi(r.env, "POST", "day=12", PNG);
  assert.equal(b.status, 201);
  assert.match(b.json.name, /^day12-.*\.png$/);
  const files = readdirSync(r.folder).sort();
  assert.deepEqual(files, [a.json.name, b.json.name].sort());
  assert.deepEqual(readFileSync(join(r.folder, a.json.name)), JPEG);
});

// The router's BusyBox has hexdump but no od; and a box with od but no hexdump still works.
function toolsWithout(missing) {
  const dir = mkdtempSync(join(tmpdir(), "hub-photo-bin-"));
  const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`]).stdout.toString().trim();
  for (const tool of ["sh", "head", "wc", "tr", "date", "mv", "mkdir", "rm", "cat", "hexdump", "od"]) {
    if (tool === missing) continue;
    const path = which(tool);
    if (path) symlinkSync(path, join(dir, tool));
  }
  return dir;
}

test("the photo check works with only hexdump (the router) or only od", (t) => {
  if (!spawnSync("sh", ["-c", "command -v hexdump"]).stdout.length) return t.skip("no hexdump on this machine");
  for (const missing of ["od", "hexdump"]) {
    const r = rig();
    const env = { ...r.env, PATH: toolsWithout(missing) };
    assert.equal(cgi(env, "POST", "day=3", JPEG).status, 201, `without ${missing}`);
    assert.equal(cgi(env, "POST", "day=3", PNG).status, 201, `without ${missing}`);
    assert.equal(cgi(env, "POST", "day=3", Buffer.from("GIF89a")).json.error, "not-a-photo", `without ${missing}`);
    assert.equal(readdirSync(r.folder).length, 2, `without ${missing}: no leftover temp file`);
  }
});

test("list and view return only the router's own photo names", () => {
  const r = rig();
  const { json } = cgi(r.env, "POST", "day=2", JPEG);
  writeFileSync(join(r.folder, "notes.txt"), "x");
  const list = cgi(r.env, "GET", "list");
  assert.deepEqual(list.json, { ok: true, drive: true, photos: [json.name] });
  const view = cgi(r.env, "GET", `photo=${json.name}`);
  assert.equal(view.status, 200);
  assert.match(view.head, /Content-Type: image\/jpeg/);
  assert.deepEqual(view.body, JPEG);
});

test("no hard drive: nothing is written, and the hub is told why", () => {
  const r = rig({ mounted: false });
  const up = cgi(r.env, "POST", "day=4", JPEG);
  assert.equal(up.status, 503);
  assert.equal(up.json.error, "no-drive");
  assert.throws(() => statSync(r.folder));
  assert.deepEqual(cgi(r.env, "GET", "list").json, { ok: true, drive: false, photos: [] });
});

test("refuses anything else: bad day, not a photo, too big, empty, odd names, other methods", () => {
  const r = rig();
  for (const q of ["day=0", "day=15", "day=4x", "day=", "day=4&day=5", "day=../4"]) {
    assert.equal(cgi(r.env, "POST", q, JPEG).json.error, "bad-day", q);
  }
  assert.equal(cgi(r.env, "POST", "day=4", Buffer.from("<html>")).json.error, "not-a-photo");
  assert.equal(cgi(r.env, "POST", "day=4", JPEG, 26214401).json.error, "too-big");
  assert.equal(cgi(r.env, "POST", "day=4", Buffer.alloc(0)).json.error, "too-big");
  assert.equal(cgi(r.env, "POST", "day=4", JPEG, JPEG.length + 10).json.error, "short-upload");
  for (const name of ["../../etc/passwd", "day4-1-1-1.jpg/../../x", "day4-20261213-120000-1.sh", ".upload-1", "day4-..-1-1.jpg"]) {
    assert.equal(cgi(r.env, "GET", `photo=${name}`).json.error, "bad-name", name);
  }
  assert.equal(cgi(r.env, "GET", "photo=day4-20261213-120000-1.jpg").status, 404);
  assert.equal(cgi(r.env, "DELETE", "list").status, 405);
  assert.equal(cgi(r.env, "GET", "day=4").status, 405);
  assert.deepEqual(readdirSync(r.folder), []);
});

test("the script stays plain sh with no eval and no paths from the request", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.match(source, /^#!\/bin\/sh\n/);
  const code = source.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
  assert.doesNotMatch(code, /\beval\b|\bsource\b|\bbash\b|\$\(\s*\$/);
  assert.ok((statSync(SCRIPT).mode & 0o111) !== 0, "script must be executable");
});

const TRIP = { days: [
  { date: "2026-12-19", title: "Port Canaveral" },
  { date: "2026-12-20", title: "Nassau" },
  { date: "2026-12-21", title: "Ocean Cay" },
] };

test("hub helpers: day choices, today's day, grouping and messages", () => {
  assert.deepEqual(dayChoices(TRIP).map((c) => c.label), ["Day 1 · Port Canaveral", "Day 2 · Nassau", "Day 3 · Ocean Cay"]);
  assert.equal(defaultDay(TRIP, new Date(2026, 11, 20, 9).getTime()), 2);
  assert.equal(defaultDay(TRIP, new Date(2026, 11, 1, 9).getTime()), 1);
  assert.equal(defaultDay(TRIP, new Date(2027, 0, 1, 9).getTime()), 3);
  assert.equal(photoDayOf("day12-20261222-091500-7.png"), 12);
  assert.equal(photoDayOf("day4-x.jpg"), null);
  const groups = groupPhotos(["day2-20261220-090000-1.jpg", "day1-20261219-150000-2.jpg", "day2-20261220-180000-3.jpg", "junk"], TRIP);
  assert.deepEqual(groups.map((g) => [g.day, g.names]), [
    [1, ["day1-20261219-150000-2.jpg"]],
    [2, ["day2-20261220-180000-3.jpg", "day2-20261220-090000-1.jpg"]],
  ]);
  assert.match(uploadMessage(201), /Saved/);
  assert.match(uploadMessage(503, "no-drive"), /hard drive isn't plugged in/);
  assert.equal(photoSrc("day1-20261219-150000-2.jpg"), "/cgi-bin/hub-photo?photo=day1-20261219-150000-2.jpg");
});

test("the photos page only talks to the router's own script", () => {
  const js = readFileSync(fileURLToPath(new URL("../web/hub/photos.js", import.meta.url)), "utf8");
  assert.doesNotMatch(js, /https?:\/\/|XMLHttpRequest|WebSocket|innerHTML|\beval\b/);
  const fetches = [...js.matchAll(/fetch\(([^,)]+)/g)].map((m) => m[1]);
  assert.ok(fetches.length >= 2);
  for (const target of fetches) assert.match(target, /^`\$\{PHOTO_URL\}\?/);
  const html = readFileSync(fileURLToPath(new URL("../web/hub/index.html", import.meta.url)), "utf8");
  assert.match(html, /id="photos"/);
  assert.match(html, /src="\.\/photos\.js"/);
});

import { wallPosts, postedAt, encodeCaption, decodeCaption } from "../web/hub/photos.js";
import { TRIP as WALL_TRIP } from "../web/hub/trip.js";

test("family wall: posts go to their own folder with an optional caption, apart from planner snaps", () => {
  const r = rig();
  const caption = encodeCaption("Sunset from deck 16 🌅 'best' (yes!)");
  const a = cgi({ ...r.env, HTTP_X_CAPTION: caption }, "POST", "wall", JPEG);
  assert.equal(a.status, 201);
  assert.match(a.json.name, /^wall-\d{8}-\d{6}-\d+\.jpg$/);
  const b = cgi(r.env, "POST", "wall", PNG);
  assert.equal(b.status, 201);
  const planner = cgi(r.env, "POST", "day=3", JPEG);
  assert.equal(planner.status, 201);

  const wallDir = join(r.drive, "family-wall");
  assert.deepEqual(readdirSync(wallDir).sort(), [a.json.name, `${a.json.name}.txt`, b.json.name].sort());
  assert.equal(readFileSync(join(wallDir, `${a.json.name}.txt`), "utf8"), caption);
  assert.deepEqual(readdirSync(r.folder), [planner.json.name]);

  const wall = cgi(r.env, "GET", "wall-list");
  assert.equal(wall.json.drive, true);
  assert.deepEqual(wall.json.posts.map((p) => p.name).sort(), [a.json.name, b.json.name].sort());
  assert.equal(decodeCaption(wall.json.posts.find((p) => p.name === a.json.name).caption), "Sunset from deck 16 🌅 'best' (yes!)");
  assert.equal(wall.json.posts.find((p) => p.name === b.json.name).caption, "");
  assert.deepEqual(cgi(r.env, "GET", "list").json.photos, [planner.json.name]);

  const img = cgi(r.env, "GET", `photo=${a.json.name}`);
  assert.equal(img.status, 200);
  assert.deepEqual(img.body, JPEG);
});

test("family wall: unsafe or oversized captions are refused and nothing is written", () => {
  const r = rig();
  for (const bad of ['"><script>', "a b", "a\\b", "x".repeat(601), "a;rm", "%22,%22x"]) {
    const res = cgi({ ...r.env, HTTP_X_CAPTION: bad }, "POST", "wall", JPEG);
    assert.equal(res.status, 400, bad);
    assert.equal(res.json.error, "bad-caption");
  }
  const wallDir = join(r.drive, "family-wall");
  const left = (() => { try { return readdirSync(wallDir); } catch { return []; } })();
  assert.ok(left.every((n) => !n.startsWith(".upload")));
  assert.equal(left.filter((n) => n.endsWith(".jpg")).length, 0);
  // Quotes arrive percent-encoded, so they are stored as text and never break the list's JSON.
  assert.equal(cgi({ ...r.env, HTTP_X_CAPTION: encodeCaption('say "hi", ok') }, "POST", "wall", JPEG).status, 201);
  assert.equal(decodeCaption(cgi(r.env, "GET", "wall-list").json.posts[0].caption), 'say "hi", ok');
  assert.equal(cgi(r.env, "GET", "photo=wall-1.jpg").status, 400);
  assert.equal(cgi(r.env, "GET", "photo=wall-20261222-091500-1.jpg.txt").status, 400);
});

test("family wall: an empty drive lists no posts; no drive says so", () => {
  assert.deepEqual(cgi(rig().env, "GET", "wall-list").json, { ok: true, drive: true, posts: [] });
  assert.deepEqual(cgi(rig({ mounted: false }).env, "GET", "wall-list").json, { ok: true, drive: false, posts: [] });
  assert.equal(cgi(rig({ mounted: false }).env, "POST", "wall", JPEG).json.error, "no-drive");
});

test("family wall page helpers: newest first, captions decoded, sizes capped", () => {
  const day = WALL_TRIP.days[3];
  const d = day.date.replaceAll("-", "");
  const posts = wallPosts([
    { name: `wall-${d}-091500-12.jpg`, caption: encodeCaption("Morning!") },
    { name: "wall-20991230-180501-7.png", caption: "" },
    { name: `wall-${d}-091500-130.jpg`, caption: "%E0%A4" },
    { name: "day4-20261222-091500-1.jpg", caption: "" },
    { name: "../etc/passwd", caption: "" },
  ], WALL_TRIP);
  assert.deepEqual(posts.map((p) => p.name), ["wall-20991230-180501-7.png", `wall-${d}-091500-130.jpg`, `wall-${d}-091500-12.jpg`]);
  assert.equal(posts[2].caption, "Morning!");
  assert.equal(posts[1].caption, ""); // broken encoding shows nothing rather than failing
  assert.equal(posts[2].label, `Day 4 · ${day.title}`);
  assert.equal(posts[0].label, "");
  assert.equal(postedAt("wall-20261222-091500-12.jpg"), "Dec 22 · 9:15 am");
  assert.equal(postedAt("wall-20261230-180501-7.png"), "Dec 30 · 6:05 pm");
  assert.equal(postedAt("wall-20261220-000100-5.jpg"), "Dec 20 · 12:01 am");

  assert.equal(encodeCaption("  "), "");
  assert.match(encodeCaption("it's (fun)!*"), /^[A-Za-z0-9%._~-]+$/);
  assert.equal(decodeCaption(encodeCaption("it's (fun)!*")), "it's (fun)!*");
  assert.equal([...decodeCaption(encodeCaption("x".repeat(500)))].length, 140);
  const emoji = encodeCaption("🌴".repeat(140));
  assert.ok(emoji.length <= 600);
  assert.equal(decodeCaption(emoji), "🌴".repeat(50)); // cut on whole emoji, never mid-character
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  addToPlaylist, buildIndex, canPlay, cleanPlaylists, continueWatching, familyLists, filterTitles, parseEpisode,
  pickRandom, progressOf, resumePoint, searchEpisodes, seasons,
} from "../web/cinema/cinema-core.js";

const lib = {
  titles: [
    { t: "Moana", y: "2016", k: "movie", s: "movies", p: "posters/m.jpg", f: ["m/Moana (2016).mp4"] },
    { t: "24", y: "2001", k: "show", s: "tv", p: "", f: [
      "tv/24 (2001)/Season 01/24 (2001) S01E01.mp4",
      "tv/24 (2001)/Season 01/24 (2001) S01E02.mp4",
      "tv/24 (2001)/Season 02/24 (2001) S02E01 - Day Two.mp4",
    ] },
    { t: "Holiday", y: "", k: "home", s: "home-videos", p: "", f: ["h/Holiday/beach.mp4", "h/Holiday/pool.mp4"] },
  ],
};
const index = buildIndex(lib);
const [moana, show, home] = index.titles;

test("parseEpisode reads SxxEyy, keeps a trailing name, and falls back to the Season folder", () => {
  assert.deepEqual(parseEpisode("tv/24 (2001)/Season 01/24 (2001) S01E03.mp4"), { season: 1, episode: 3, label: "S1 · E3" });
  assert.equal(parseEpisode("x/Show S02E01 - Day Two.mp4").label, "S2 · E1 · Day Two");
  assert.deepEqual(parseEpisode("x/Season 3/pilot.mp4"), { season: 3, episode: 0, label: "pilot" });
  assert.deepEqual(parseEpisode("h/beach_day.mp4"), { season: 0, episode: 0, label: "beach day" });
});

test("buildIndex makes one entry per title and finds any file", () => {
  assert.equal(index.titles.length, 3);
  assert.equal(moana.episodes[0].label, "Moana"); // a movie's only "episode" is the movie itself
  assert.equal(index.byFile.get(show.episodes[2].file).title, show);
  assert.deepEqual(seasons(show).map((g) => [g.season, g.eps.length]), [[1, 2], [2, 1]]);
  assert.deepEqual(seasons(home).map((g) => g.season), [0]);
});

test("progressOf: started after 20 s, watched at 95%", () => {
  assert.deepEqual(progressOf(undefined), { pct: 0, done: false, started: false });
  assert.equal(progressOf({ t: 10, d: 100 }).started, false);
  assert.equal(progressOf({ t: 50, d: 100 }).started, true);
  assert.equal(progressOf({ t: 96, d: 100 }).done, true);
  assert.equal(progressOf({ t: 5, d: 0 }).started, false); // no duration yet: ignore
});

test("continueWatching: newest first, one per title, skips finished and unknown files", () => {
  const p = {
    [show.episodes[0].file]: { t: 500, d: 1000, at: 1 },
    [show.episodes[1].file]: { t: 600, d: 1000, at: 3 },
    [moana.episodes[0].file]: { t: 990, d: 1000, at: 4 }, // finished
    "gone.mp4": { t: 100, d: 1000, at: 5 },
    [home.episodes[0].file]: { t: 30, d: 100, at: 2 },
  };
  const rows = continueWatching(p, index);
  assert.deepEqual(rows.map((r) => [r.title.title, r.ep.file]), [["24", show.episodes[1].file], ["Holiday", home.episodes[0].file]]);
  assert.equal(rows[0].pct, 0.6);
});

test("resumePoint: latest touched episode, or the next one once it is finished, else the first", () => {
  assert.equal(resumePoint(show, {}), show.episodes[0]);
  assert.equal(resumePoint(show, { [show.episodes[1].file]: { t: 100, d: 1000, at: 2 } }), show.episodes[1]);
  assert.equal(resumePoint(show, { [show.episodes[1].file]: { t: 990, d: 1000, at: 2 } }), show.episodes[2]);
  assert.equal(resumePoint(show, { [show.episodes[2].file]: { t: 990, d: 1000, at: 2 } }), show.episodes[2]); // last one stays
});

test("filterTitles by type and title; searchEpisodes finds episodes, not titles already shown", () => {
  assert.deepEqual(filterTitles(index.titles, { type: "movie" }), [moana]);
  assert.deepEqual(filterTitles(index.titles, { type: "show" }), [show]);
  assert.deepEqual(filterTitles(index.titles, { q: "moa" }), [moana]);
  assert.deepEqual(searchEpisodes(index, "day two").map((h) => h.ep), [show.episodes[2]]);
  assert.deepEqual(searchEpisodes(index, "pool").map((h) => h.ep), [home.episodes[1]]);
  assert.deepEqual(searchEpisodes(index, "24"), []); // the show tile already matches
  assert.deepEqual(searchEpisodes(index, "s"), []); // one letter: too many hits
});

test("pickRandom picks from what's shown, then an episode of it", () => {
  const seq = (...xs) => () => xs.shift();
  assert.deepEqual(pickRandom([moana, show], seq(0.9, 0.99)), { title: show, ep: show.episodes[2] });
  assert.deepEqual(pickRandom([show], seq(0, 0.4)), { title: show, ep: show.episodes[1] });
  assert.equal(pickRandom([]), null);
  for (let i = 0; i < 50; i++) assert.ok([moana, home].includes(pickRandom([moana, home]).title));
});

test("playlists: add without duplicates, default name, junk from storage is dropped", () => {
  let lists = addToPlaylist([], "  Movie night ", "a.mp4");
  lists = addToPlaylist(lists, "Movie night", "a.mp4");
  lists = addToPlaylist(lists, "Movie night", "b.mp4");
  lists = addToPlaylist(lists, "", "c.mp4");
  assert.deepEqual(lists, [{ name: "Movie night", files: ["a.mp4", "b.mp4"] }, { name: "My list", files: ["c.mp4"] }]);
  assert.deepEqual(cleanPlaylists("nope"), []);
  assert.deepEqual(cleanPlaylists([null, { name: 1 }, { name: "x", files: ["a", 2] }]), [{ name: "x", files: ["a"] }]);
});

test("canPlay: only formats a browser plays without transcoding", () => {
  assert.ok(canPlay("a/b.MP4") && canPlay("x.webm") && canPlay("x.m4v"));
  assert.ok(!canPlay("x.mkv") && !canPlay("x.avi"));
});

test("familyLists: playlists from library.js, in order, unknown files and junk dropped", () => {
  const withLists = { ...lib, lists: [
    { n: "Kids", f: ["h/Holiday/pool.mp4", "gone.mp4", "m/Moana (2016).mp4"] },
    { n: "Nothing here", f: ["gone.mp4"] },
    { n: 5, f: [] }, null, { n: "x", f: "nope" },
  ] };
  const lists = familyLists(withLists, buildIndex(withLists));
  assert.deepEqual(lists.map((l) => [l.name, l.items.map((x) => x.ep.file)]), [["Kids", ["h/Holiday/pool.mp4", "m/Moana (2016).mp4"]]]);
  assert.deepEqual(familyLists(lib, index), []);
  assert.deepEqual(familyLists(undefined, index), []);
});

// Static Family Hub: search and footsteps logic, plus the "plain static page" rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DECKS, findPlaces, todaysSteps } from "../web/hub/hub.js";

test("search finds venues by name, note or tag", () => {
  assert.deepEqual(findPlaces("gelato").map((h) => h.deck.name), ["Deck 6 · Dining & shops"]);
  assert.ok(findPlaces("show").length >= 2);
  assert.ok(findPlaces("swim").some((h) => h.deck.name.startsWith("Deck 15")));
  assert.deepEqual(findPlaces("x"), []);
  assert.deepEqual(findPlaces("zzzz"), []);
});

test("every deck has a spot on the drawing and venues", () => {
  for (const deck of DECKS) {
    assert.equal(deck.spot.length, 2, deck.name);
    assert.ok(deck.venues.length > 0, deck.name);
  }
});

test("footsteps keep only today, oldest first", () => {
  const now = new Date(2026, 6, 4, 18, 0).getTime();
  const steps = [
    { place: "B", at: new Date(2026, 6, 4, 15, 0).getTime() },
    { place: "old", at: new Date(2026, 6, 3, 15, 0).getTime() },
    { place: "A", at: new Date(2026, 6, 4, 9, 0).getTime() },
  ];
  assert.deepEqual(todaysSteps(steps, now).map((s) => s.place), ["A", "B"]);
});

test("the hub is plain HTML, CSS and browser JS with no remote assets", async () => {
  const html = await readFile(new URL("../web/hub/index.html", import.meta.url), "utf8");
  const js = await readFile(new URL("../web/hub/hub.js", import.meta.url), "utf8");
  assert.doesNotMatch(html + js, /https?:\/\//);
  assert.doesNotMatch(js, /\bfetch\(|XMLHttpRequest|WebSocket/);
});

import { todayPlan, formatLeft } from "../web/hub/hub.js";
import { TRIP } from "../web/hub/trip.js";
import { buildWifiPayload, createQrMatrix } from "../web/hub/wifi-qr.js";

test("all-aboard countdown: ok, soon, late, sea day, and before the trip", () => {
  const trip = { days: [
    { date: "2026-07-04", title: "Port", allAboard: "17:30", events: [["12:00", "Lunch"], ["18:30", "Dinner"]] },
    { date: "2026-07-05", title: "At sea", events: [] },
  ] };
  const at = (d, h, m) => new Date(2026, 6, d, h, m).getTime();
  assert.equal(todayPlan(trip, at(4, 14, 0)).status, "ok");
  assert.equal(todayPlan(trip, at(4, 14, 0)).left, 210);
  assert.deepEqual(todayPlan(trip, at(4, 14, 0)).nextEvent, ["18:30", "Dinner"]);
  assert.equal(todayPlan(trip, at(4, 17, 0)).status, "soon");
  assert.equal(todayPlan(trip, at(4, 18, 0)).status, "late");
  assert.equal(todayPlan(trip, at(5, 9, 0)).status, "sea");
  const before = todayPlan(trip, at(1, 9, 0));
  assert.equal(before.day, null);
  assert.equal(before.upcoming.title, "Port");
  assert.equal(formatLeft(210), "3h 30m");
  assert.equal(formatLeft(45), "45 min");
});

test("trip.js is well formed and its Wi-Fi details make a QR code", () => {
  for (const day of TRIP.days) {
    assert.match(day.date, /^\d{4}-\d{2}-\d{2}$/);
    if (day.allAboard) assert.match(day.allAboard, /^\d{2}:\d{2}$/);
    for (const [time] of day.events) assert.match(time, /^\d{2}:\d{2}$/);
  }
  assert.ok(createQrMatrix(buildWifiPayload(TRIP.wifi)).size > 20);
});

import { clock, NO_ALL_ABOARD } from "../web/hub/hub.js";

test("a port day with no known all-aboard time says to check the daily program, not a made-up time", () => {
  const trip = { days: [{ date: "2026-12-20", title: "Nassau", depart: "18:00", events: [["09:00", "Arrive"], ["18:00", "Ship departs"]] }] };
  const plan = todayPlan(trip, new Date(2026, 11, 20, 10, 0).getTime());
  assert.equal(plan.status, "port");
  assert.equal(plan.left, null);
  assert.deepEqual(plan.nextEvent, ["18:00", "Ship departs"]);
  assert.match(NO_ALL_ABOARD, /daily program/);
  assert.equal(clock("16:00"), "4:00 PM");
  assert.equal(clock("07:00"), "7:00 AM");
  assert.equal(clock("00:30"), "12:30 AM");
  assert.equal(clock("12:00"), "12:00 PM");
});

test("trip.js holds the real Grandiosa sailing, Dec 19 to 26, with no invented all-aboard times or private details", async () => {
  assert.equal(TRIP.sample, false);
  assert.equal(TRIP.ship, "MSC Grandiosa");
  assert.deepEqual(TRIP.days.map((d) => d.date), ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
  assert.ok(TRIP.days.every((d) => !d.allAboard), "all-aboard comes from the ship's daily program");
  assert.deepEqual(TRIP.days.filter((d) => d.depart).map((d) => d.depart), ["16:00", "18:00", "18:00", "17:00"]);
  const text = await readFile(new URL("../web/hub/trip.js", import.meta.url), "utf8");
  assert.doesNotMatch(text, /\$\s?\d/, "no prices");
  assert.doesNotMatch(text, /\d{6,}/, "no booking or confirmation numbers");
});

import { postcardDays, portName, tripDayLabel, PACK_ITEMS } from "../web/hub/hub.js";

test("header day label, port names and the Postcards feed", () => {
  const at = (d, h) => new Date(2026, 11, d, h, 0).getTime();
  assert.equal(tripDayLabel(TRIP, at(12, 9)), "MSC Grandiosa · 7 days to go");
  assert.equal(tripDayLabel(TRIP, at(21, 9)), "MSC Grandiosa · Day 3");
  assert.equal(portName(TRIP.days[1]), "Nassau");
  assert.equal(portName(TRIP.days[3]), null);
  const days = postcardDays(
    [{ title: "Turtles", text: "We saw three", at: at(20, 11) }],
    [{ place: "Deck 19 · Waterslides", at: at(20, 14) }, { place: "Deck 6 · Dining & shops", at: at(19, 19) }],
    TRIP,
  );
  assert.deepEqual(days.map((d) => d.label), ["Day 2 · Nassau, Bahamas", "Day 1 · Port Canaveral, FL · embark"]);
  assert.deepEqual(days[0].items.map((i) => i.title), ["Headed to Deck 19 · Waterslides", "Turtles"]);
  assert.equal(new Set(PACK_ITEMS).size, PACK_ITEMS.length);
});

test("the hub's fonts are bundled, not fetched", async () => {
  const css = await readFile(new URL("../web/hub/hub.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /https?:\/\/|@import/);
  for (const font of ["Boogaloo", "Capriola"]) await readFile(new URL(`../web/hub/fonts/${font}.woff2`, import.meta.url));
});

test("the hub can be added to a home screen: manifest, icons at their real sizes, iOS tags, no service worker", async () => {
  const hub = new URL("../web/hub/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("manifest.webmanifest", hub), "utf8"));
  assert.equal(manifest.start_url, "/hub/");
  assert.equal(manifest.scope, "/hub/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.short_name.length <= 12, "short name fits under an icon");
  const pngSize = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  for (const icon of manifest.icons) {
    const [w, h] = pngSize(await readFile(new URL(icon.src, hub)));
    assert.equal(`${w}x${h}`, icon.sizes, icon.src);
  }
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));
  const html = await readFile(new URL("index.html", hub), "utf8");
  for (const tag of ['rel="manifest" href="manifest.webmanifest"', 'rel="apple-touch-icon" sizes="180x180" href="icons/apple-touch-icon.png"', 'name="apple-mobile-web-app-capable" content="yes"']) assert.ok(html.includes(tag), tag);
  assert.deepEqual(pngSize(await readFile(new URL("icons/apple-touch-icon.png", hub))), [180, 180]);
  const js = await readFile(new URL("hub.js", hub), "utf8");
  assert.doesNotMatch(js, /serviceWorker/, "the router serves plain http, where a service worker cannot register");
});

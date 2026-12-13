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

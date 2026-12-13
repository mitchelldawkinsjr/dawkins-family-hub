import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { renderPortPage, weatherFor, portDays, FORECAST_DAYS, etTime, minutesOf } from "../scripts/build-port-pages.mjs";
import { TRIP } from "../web/hub/trip.js";

const PORT = {
  slug: "nassau", port: "Nassau", country: "The Bahamas", flagCountry: "Bahamas", intro: "Hi <there>",
  dock: { name: "Nassau Cruise Port", whereShipDocks: "Prince George Wharf", walkToTown: "5 min" },
  basics: [{ label: "Currency", text: "BSD = USD" }], popularFor: ["Beaches"], funFacts: ["Pigs swim"],
  nearDock: [{ name: "Straw Market", distance: "5-min walk", what: "Crafts", kids: "Busy" }],
  sights: [], familyBeaches: [{ name: "Junkanoo Beach", distance: "10-min walk", what: "Calm", kids: "Shallow" }],
  withLittleOnes: ["Bring sun hats"],
  mscExcursions: [{ name: "Atlantis Aquaventure", duration: "6h", what: "Water park", kidFit: "great", kidNote: "Height limits on slides" },
    { name: "Jet ski", what: "Fast", kidFit: "no", kidNote: "16+" }],
  mscExcursionsNote: "From MSC", weatherTypical: { month: "December", highF: 79, lowF: 68, highC: 26, lowC: 20 },
  sources: ["https://example.com/a"], researched: "2026-12-13",
};
const DAY = TRIP.days.find((d) => d.port === "nassau");

test("every port day in the trip plan names a page, and each page is in the repo", async () => {
  const slugs = [...new Set(TRIP.days.filter((d) => d.port).map((d) => d.port))].sort();
  assert.deepEqual(slugs, ["nassau", "ocean-cay", "port-canaveral", "puerto-plata"]);
  const pages = (await readdir(new URL("../web/hub/ports/", import.meta.url))).filter((f) => f.endsWith(".html")).sort();
  assert.deepEqual(pages, slugs.map((s) => `${s}.html`));
  assert.equal(portDays(TRIP, "port-canaveral").length, 2, "embark and disembark");
  for (const d of TRIP.days) if (/at sea/i.test(d.title)) assert.equal(d.port, undefined);
});

test("a forecast shows only when taken close enough to the day; otherwise typical weather, labelled", () => {
  const close = { nassau: { asOf: "2026-12-13", days: { [DAY.date]: { hiF: 79, loF: 70, rainPct: 15, wind: 20, uv: 4, sky: "Sunny", sunrise: "6:49 AM", sunset: "5:24 PM" } } } };
  assert.equal(weatherFor(PORT, DAY, close).kind, "forecast");
  const far = { nassau: { asOf: "2026-12-01", days: close.nassau.days } };
  assert.ok(FORECAST_DAYS < 19);
  assert.equal(weatherFor(PORT, DAY, far).kind, "typical");
  assert.match(renderPortPage(PORT, TRIP, close), /Weather forecast[\s\S]*taken Sunday, December 13/);
  assert.match(renderPortPage(PORT, TRIP, {}), /Typical weather[\s\S]*not a forecast/);
});

test("port page: escaped, local flag, kid-fit badges, back to the trip plan, nothing remote", () => {
  const html = renderPortPage(PORT, TRIP, {});
  assert.match(html, /Hi &lt;there&gt;/);
  assert.match(html, /<img class="flag" src="flags\/bs\.svg"/);
  assert.match(html, /fit-great">👍 Great for little kids · Height limits on slides/);
  assert.match(html, /fit-no">✋ Not for little kids · 16\+/);
  assert.match(html, /href="\.\.\/index\.html#plan"/);
  assert.doesNotMatch(html, /(src|href)="https?:/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.match(html, /<details class="sources"><summary>Sources<\/summary>[\s\S]*example\.com\/a[\s\S]*<\/details>/, "sources tucked in a closed accordion");
  assert.doesNotMatch(html, /<details class="sources" open/);
});

test("built port pages: local assets only, flags present, no booking details", async () => {
  const dir = new URL("../web/hub/ports/", import.meta.url);
  for (const f of (await readdir(dir)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(new URL(f, dir), "utf8");
    assert.doesNotMatch(html, /(src|href)="https?:/, f);
    assert.doesNotMatch(html, /booking (number|no\.?|ref)|reservation number|Cabin \d/i, f);
    for (const [, src] of html.matchAll(/src="(flags\/[a-z]+\.svg)"/g)) await readFile(new URL(src, dir));
    assert.match(html, /Typical weather|Weather forecast/, f);
  }
});

test("times: Eastern, 24-hour; ports ahead of Eastern also show local time and say so", async () => {
  assert.equal(minutesOf("7:13 AM"), 433);
  assert.equal(minutesOf("12:05 AM"), 5);
  assert.equal(minutesOf("12:30 PM"), 750);
  assert.equal(minutesOf("18:10"), 1090);
  assert.equal(etTime({}, "09:00"), "09:00 ET");
  assert.equal(etTime({}, "5:24 PM"), "17:24 ET");
  assert.equal(etTime({ hoursAheadOfEastern: 1 }, "08:00"), "07:00 ET (08:00 local)");
  assert.equal(etTime({ hoursAheadOfEastern: 1 }, "00:30"), "23:30 ET (00:30 local)");
  const dir = new URL("../web/hub/ports/", import.meta.url);
  const pp = await readFile(new URL("puerto-plata.html", dir), "utf8");
  assert.match(pp, /Local time in Puerto Plata is one hour ahead of Eastern/);
  assert.match(pp, /07:00 ET \(08:00 local\) Arrive Puerto Plata/);
  assert.match(pp, /16:00 ET \(17:00 local\) Ship departs Puerto Plata/);
  assert.match(pp, /Sunrise 06:13 ET \(07:13 local\) · sunset 17:10 ET \(18:10 local\)/);
  const nassau = await readFile(new URL("nassau.html", dir), "utf8");
  assert.match(nassau, /Times are Eastern \(ET\), 24-hour/);
  assert.match(nassau, /09:00 ET Arrive Nassau/);
  for (const f of (await readdir(dir)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(new URL(f, dir), "utf8");
    assert.doesNotMatch(html.replace(/<details class="sources">[\s\S]*<\/details>/, ""), /(Sunrise|sunset|Arrive|departs)[^<]{0,20}\b\d{1,2}:\d{2} ?[AP]M/i, f);
  }
});

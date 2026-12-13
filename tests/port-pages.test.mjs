import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { renderPortPage, weatherFor, portDays, FORECAST_DAYS, etTime, minutesOf, topPick, safeLinks, LINK_HOSTS } from "../scripts/build-port-pages.mjs";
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
const text = (html) => html.replace(/<[^>]+>/g, "");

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
  assert.match(renderPortPage(PORT, TRIP, close), /Forecast · Sunday, December 20[\s\S]*taken Sunday, December 13/);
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
  assert.match(html, /<details class="card fold sources"><summary><h3>📚 Sources<\/h3><\/summary>[\s\S]*example\.com\/a[\s\S]*<\/details>/, "sources tucked in a closed accordion");
});

test("built port pages: local assets only, flags present, no booking details", async () => {
  const dir = new URL("../web/hub/ports/", import.meta.url);
  for (const f of (await readdir(dir)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(new URL(f, dir), "utf8");
    assert.doesNotMatch(html, /src="https?:/, f);
    for (const [, href] of html.matchAll(/href="(https?:[^"]+)"/g)) {
      const u = new URL(href.replace(/&amp;/g, "&"));
      assert.equal(u.protocol, "https:", `${f}: ${href}`);
      assert.ok(LINK_HOSTS.includes(u.hostname), `${f}: outside link ${u.hostname} not allowed`);
    }
    assert.doesNotMatch(html, /booking (number|no\.?|ref)|reservation number|Cabin \d/i, f);
    for (const [, src] of html.matchAll(/src="(flags\/[a-z]+\.svg)"/g)) await readFile(new URL(src, dir));
    assert.match(html, /Typical weather|Forecast ·/, f);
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
  const ppText = text(pp);
  assert.match(ppText, /07:00 ET \(08:00 local\) Arrive Puerto Plata/);
  assert.match(ppText, /16:00 ET \(17:00 local\) Ship departs Puerto Plata/);
  assert.match(pp, /Sunrise 06:13 ET \(07:13 local\) · sunset 17:10 ET \(18:10 local\)/);
  const nassau = await readFile(new URL("nassau.html", dir), "utf8");
  assert.match(nassau, /Times are Eastern \(ET\), 24-hour/);
  assert.match(text(nassau), /09:00 ET Arrive Nassau/);
  for (const f of (await readdir(dir)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(new URL(f, dir), "utf8");
    assert.doesNotMatch(text(html.replace(/<details class="card fold sources">[\s\S]*<\/details>/, "")), /(Sunrise|sunset|Arrive|departs)[^<]{0,20}\b\d{1,2}:\d{2} ?[AP]M/i, f);
  }
});

test("layout: at-a-glance card first (times, all aboard, weather, top pick), then closed sections", async () => {
  const html = renderPortPage({ ...PORT, topPick: "Junkanoo Beach" }, TRIP, {});
  const glance = html.slice(html.indexOf('class="card glance"'), html.indexOf("</section>", html.indexOf('class="card glance"')));
  assert.match(text(glance), /09:00 ET Arrive Nassau/);
  assert.match(text(glance), /18:00 ET Ship departs Nassau/);
  assert.match(glance, /All aboard: check the ship's daily program/);
  assert.match(glance, /Typically highs about 79°F/);
  assert.match(text(glance), /Top pick for young kids\s*Junkanoo Beach/);
  assert.ok(html.indexOf("glance") < html.indexOf("<details"), "glance card comes before the sections");
  const folds = [...html.matchAll(/<details([^>]*)><summary><h3>([^<]+)<\/h3>/g)];
  assert.deepEqual(folds.map((m) => m[2]), ["👀 Sights &amp; things to do", "🎟️ MSC shore excursions", "🧭 Tips", "🌤️ Weather", "🤓 Fun facts", "📚 Sources"]);
  for (const [, attrs] of folds) assert.doesNotMatch(attrs, /\bopen\b/, "closed by default");
  assert.doesNotMatch(html, /<script[^>]*>[^<]*(details|toggle|addEventListener)/, "no script drives the sections");
  for (const bit of ["Straw Market", "Junkanoo Beach", "Atlantis Aquaventure", "Bring sun hats", "Nassau Cruise Port", "BSD = USD", "Beaches", "Pigs swim", "example.com/a"]) assert.ok(html.includes(bit), bit);
  assert.match(text(renderPortPage({ ...PORT, topPick: "Junkanoo Beach" }, { days: [{ ...DAY, allAboard: "17:30" }] }, {})), /All aboard 17:30 ET/);
  assert.throws(() => topPick({ ...PORT, topPick: "Nowhere" }), /not in nearDock/);
  for (const f of ["port-canaveral", "nassau", "ocean-cay", "puerto-plata"]) {
    const port = JSON.parse(await readFile(new URL(`../data/ports/${f}.json`, import.meta.url), "utf8"));
    assert.ok(topPick({ slug: f, ...port }), `${f} has a top pick`);
  }
});

test("port links: https on allowlisted hosts only, shown in the glance card", () => {
  const links = [
    { text: "Map", href: "https://www.google.com/maps/dir/?api=1&destination=X", note: "from where you are" },
    { text: "Port", href: "https://www.portcanaveral.com/Cruise/directions-parking" },
    { text: "Plain http", href: "http://www.google.com/maps" },
    { text: "Other site", href: "https://evil.example.com/" },
    { text: "Script", href: "javascript:alert(1)" },
    { text: "Broken", href: "not a url" },
  ];
  assert.deepEqual(safeLinks(links).map((l) => l.text), ["Map", "Port"]);
  const html = renderPortPage({ ...PORT, links }, TRIP, {});
  const glance = html.slice(html.indexOf('class="card glance"'), html.indexOf("</section>"));
  assert.match(glance, /Getting there/);
  assert.match(renderPortPage({ ...PORT, links, goTimes: "Check-in 14:00" }, TRIP, {}), /⏰ Check-in 14:00/);
  assert.match(glance, /href="https:\/\/www\.google\.com\/maps\/dir\/\?api=1&amp;destination=X" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /evil\.example|javascript:|http:\/\/www/);
  assert.doesNotMatch(renderPortPage(PORT, TRIP, {}), /Getting there/, "no links, no section");
});

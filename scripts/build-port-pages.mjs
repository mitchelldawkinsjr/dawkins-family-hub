#!/usr/bin/env node
/**
 * Port pages for the Family Hub: one static HTML page per port of call, linked from the trip plan.
 * Research lives in data/ports/<slug>.json (with sources); this writes web/hub/ports/<slug>.html.
 * No script on the pages and nothing remote: they work on the ship with no connection, on any old iPad.
 *
 *   node scripts/build-port-pages.mjs [--forecast data/ports/forecast.json]
 *
 * forecast.json: { "<slug>": { "asOf": "YYYY-MM-DD", "days": { "YYYY-MM-DD": { hiF, loF, rainPct, wind, uv, sky, sunrise, sunset } } } }
 * A forecast is shown for a port day only when it was taken FORECAST_DAYS or fewer days before that day;
 * otherwise the page shows the typical weather for the month, labelled as typical.
 */
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { TRIP } from "../web/hub/trip.js";

export const FORECAST_DAYS = 7;
const FLAGS = { "United States": "us", Bahamas: "bs", "Dominican Republic": "do" };
const FIT = { great: ["👍 Great for little kids", "fit-great"], ok: ["🙂 OK with care", "fit-ok"], no: ["✋ Not for little kids", "fit-no"] };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const nice = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
/** Minutes after midnight from "HH:MM" (24-hour) or "h:mm AM/PM". */
export function minutesOf(t) {
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})\s*([AP]M)?$/i);
  if (!m) throw new Error(`not a time: ${t}`);
  const h = Number(m[1]) % (m[3] ? 12 : 24) + (/pm/i.test(m[3] || "") ? 12 : 0);
  return h * 60 + Number(m[2]);
}
const hhmm = (min) => `${String(Math.floor((((min % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((min % 60) + 60) % 60).padStart(2, "0")}`;

/**
 * A port-local time shown in Eastern, 24-hour. Ports ahead of Eastern (port.hoursAheadOfEastern)
 * also show the local time, so every time on the page says which clock it is.
 */
export function etTime(port, localTime) {
  const ahead = Number(port.hoursAheadOfEastern) || 0;
  const min = minutesOf(localTime);
  return ahead ? `${hhmm(min - ahead * 60)} ET (${hhmm(min)} local)` : `${hhmm(min)} ET`;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Trip days that link to a port page, from trip.js (day.port = slug). */
export function portDays(trip, slug) {
  return trip.days.filter((d) => d.port === slug);
}

/** "forecast" when it was taken close enough to the day, else "typical". */
export function weatherFor(port, day, forecast) {
  const f = forecast?.[port.slug];
  const d = f?.days?.[day.date];
  if (d && daysBetween(f.asOf, day.date) <= FORECAST_DAYS) return { kind: "forecast", asOf: f.asOf, ...d };
  return { kind: "typical", ...port.weatherTypical };
}

function list(items, render) {
  return items?.length ? `<ul class="plist">${items.map((it) => `<li>${render(it)}</li>`).join("")}</ul>` : "";
}

function place(p) {
  const bits = [p.distance && `<span class="dist">📍 ${esc(p.distance)}</span>`, p.cost && `<span class="dist">${esc(p.cost)}</span>`].filter(Boolean).join(" ");
  return `<strong>${esc(p.name)}</strong>${bits ? ` ${bits}` : ""}<br>${esc(p.what)}${p.kids ? `<span class="kids">👶 ${esc(p.kids)}</span>` : ""}`;
}

function weatherCard(port, day, forecast) {
  const w = weatherFor(port, day, forecast);
  const sun = forecast?.[port.slug]?.days?.[day.date];
  const sunLine = sun?.sunrise && sun?.sunset ? `<p>Sunrise ${esc(etTime(port, sun.sunrise))} · sunset ${esc(etTime(port, sun.sunset))}</p>` : "";
  const when = `${nice(day.date)}`;
  if (w.kind === "forecast") {
    return `<div class="wx">
  <h4>Forecast · ${esc(when)}</h4>
  <p class="wx-big">${esc(w.sky)} · ${Math.round(w.hiF)}°F / ${Math.round(w.loF)}°F <small>(${Math.round((w.hiF - 32) * 5 / 9)}°C / ${Math.round((w.loF - 32) * 5 / 9)}°C)</small></p>
  <p>Chance of rain ${esc(w.rainPct)}% · wind up to ${Math.round(w.wind)} mph · UV ${esc(Math.round(w.uv))}</p>
  ${sunLine}
  <p class="label">Forecast from Open-Meteo, taken ${esc(nice(w.asOf))}. Forecasts change: check the ship's daily program on the day.</p>
</div>`;
  }
  return `<div class="wx">
  <h4>Typical weather · ${esc(w.month || "December")}</h4>
  <p class="wx-big">Highs about ${esc(w.highF)}°F, lows about ${esc(w.lowF)}°F <small>(${esc(w.highC)}°C / ${esc(w.lowC)}°C)</small></p>
  ${w.seaTempF ? `<p>Sea about ${esc(w.seaTempF)}°F${w.rainyDays ? ` · rain: ${esc(w.rainyDays)}` : ""}</p>` : w.rainyDays ? `<p>Rain: ${esc(w.rainyDays)}</p>` : ""}
  ${sunLine}
  ${w.notes ? `<p>${esc(w.notes)}</p>` : ""}
  <p class="label">Typical weather for this time of year, not a forecast: ${esc(nice(day.date))} was too far ahead to forecast when this page was made.</p>
</div>`;
}

function tzNote(port) {
  const ahead = Number(port.hoursAheadOfEastern) || 0;
  if (!ahead) return `<p class="tz">🕐 Times are Eastern (ET), 24-hour.</p>`;
  const hrs = ahead === 1 ? "one hour" : `${ahead} hours`;
  return `<p class="tz tz-ahead">🕐 Local time in ${esc(port.port)} is ${hrs} ahead of Eastern. Times on this page are Eastern (ET), 24-hour, with the local time in brackets. Times written inside the descriptions below (like opening hours) are local time.</p>`;
}

/** One line of weather for the at-a-glance card; the full card is in the Weather section. */
function weatherLine(port, day, forecast) {
  const w = weatherFor(port, day, forecast);
  return w.kind === "forecast"
    ? `${w.sky} · ${Math.round(w.hiF)}°F / ${Math.round(w.loF)}°F · rain ${w.rainPct}% (forecast)`
    : `Typically highs about ${w.highF}°F, lows about ${w.lowF}°F (not a forecast)`;
}

/** The place named by port.topPick, from the near-the-ship or family-beach lists. */
export function topPick(port) {
  if (!port.topPick) return null;
  const p = [...(port.nearDock || []), ...(port.familyBeaches || [])].find((x) => x.name === port.topPick);
  if (!p) throw new Error(`${port.slug}: topPick "${port.topPick}" is not in nearDock or familyBeaches`);
  return p;
}

/** The only outside sites a port page may link to (maps and the port's own pages). Everything else stays local. */
export const LINK_HOSTS = ["www.google.com", "www.portcanaveral.com"];

/** Outbound links for a port: https only, allowlisted hosts only; anything else is dropped. */
export function safeLinks(links) {
  return (links || []).filter((l) => {
    try {
      const u = new URL(l.href);
      return u.protocol === "https:" && LINK_HOSTS.includes(u.hostname);
    } catch {
      return false;
    }
  });
}

export function renderPortPage(port, trip, forecast) {
  const days = portDays(trip, port.slug);
  const flag = FLAGS[port.flagCountry];
  const pick = topPick(port);
  const glanceDays = days.map((d) => {
    const times = (d.events || []).map(([t, what]) => `<li><strong>${esc(etTime(port, t))}</strong> ${esc(what)}</li>`);
    if (d.depart) times.push(`<li>⏱ ${d.allAboard ? `<strong>All aboard ${esc(etTime(port, d.allAboard))}</strong>` : "All aboard: check the ship's daily program"}</li>`);
    return `<div class="glance-day"><h4>${esc(nice(d.date))}</h4><p class="label">${esc(d.title)}</p><ul class="times">${times.join("")}</ul><p>🌤️ ${esc(weatherLine(port, d, forecast))}</p></div>`;
  }).join("");
  const exc = (port.mscExcursions || []).map((e) => {
    const [label, cls] = FIT[e.kidFit] || ["Check age limits", "fit-ok"];
    return `<li><strong>${esc(e.name)}</strong>${e.duration ? ` <span class="dist">⏱ ${esc(e.duration)}</span>` : ""}<br>${esc(e.what)}<span class="fit ${cls}">${label}${e.kidNote ? ` · ${esc(e.kidNote)}` : ""}</span></li>`;
  }).join("");
  const sub = (title, body) => (body ? `<h4>${title}</h4>${body}` : "");
  // Closed by default; details/summary needs no script.
  const fold = (title, body) => (body ? `<details class="card fold"><summary><h3>${title}</h3></summary>${body}</details>` : "");
  const dock = port.dock ? `<p><strong>${esc(port.dock.name)}</strong></p><p>${esc(port.dock.whereShipDocks)}</p>${port.dock.walkToTown ? `<p>${esc(port.dock.walkToTown)}</p>` : ""}` : "";
  const links = safeLinks(port.links);
  const linkList = links.length ? `${port.goTimes ? `<p>⏰ ${esc(port.goTimes)}</p>` : ""}<ul class="go-links">${links.map((l) => `<li><a href="${esc(l.href)}" rel="noopener noreferrer" target="_blank">${esc(l.text)}</a>${l.note ? ` <span class="dist">${esc(l.note)}</span>` : ""}</li>`).join("")}</ul><p class="label">Maps need internet.</p>` : "";
  const basics = port.basics?.length ? `<dl class="basics">${port.basics.map((b) => `<dt>${esc(b.label)}</dt><dd>${esc(b.text)}</dd>`).join("")}</dl>` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#fff6e5">
  <title>${esc(port.port)} · Family Hub</title>
  <link rel="icon" type="image/png" sizes="32x32" href="../icons/icon-32.png">
  <link rel="stylesheet" href="../hub.css">
  <link rel="stylesheet" href="ports.css">
  <script>try { if (localStorage.getItem("dfh.hub.theme") === "dark") document.documentElement.classList.add("dark"); } catch (e) {}</script>
</head>
<body class="port-page">
  <header class="top">
    <a class="pill back" href="../index.html#plan">← Trip plan</a>
    <a class="pill" href="../index.html#home">🏠 Hub</a>
  </header>
  <main>
    <div class="port-hero">
      ${flag ? `<img class="flag" src="flags/${flag}.svg" alt="Flag of ${esc(port.flagCountry)}" width="96" height="64">` : ""}
      <div><h2 class="page-title">${esc(port.port)}</h2><p class="country">${esc(port.country)}</p></div>
    </div>
    <section class="card glance">
      <h3>At a glance</h3>
      ${tzNote(port)}
      ${glanceDays}
      ${linkList ? `<div class="go"><h4>🚗 Getting there</h4>${linkList}</div>\n      ` : ""}${pick ? `<div class="pick"><h4>⭐ Top pick for young kids</h4><p><strong>${esc(pick.name)}</strong>${pick.distance ? ` <span class="dist">📍 ${esc(pick.distance)}</span>` : ""}</p>${pick.kids ? `<p>${esc(pick.kids)}</p>` : ""}</div>` : ""}
    </section>
    <p class="intro">${esc(port.intro)}</p>
    ${fold("👀 Sights &amp; things to do", sub("🚶 Near the ship", list(port.nearDock, place)) + sub("🏖️ Family beaches", list(port.familyBeaches, place)) + sub("🏛️ Sights to see", list(port.sights, place)))}
    ${fold("🎟️ MSC shore excursions", exc ? `<ul class="plist">${exc}</ul>${port.mscExcursionsNote ? `<p class="label">${esc(port.mscExcursionsNote)}</p>` : ""}` : "")}
    ${fold("🧭 Tips", sub("👨‍👩‍👧‍👦 With little ones", list(port.withLittleOnes, esc)) + sub("🚢 Where the ship docks", dock) + sub("ℹ️ Good to know", basics))}
    ${fold("🌤️ Weather", days.map((d) => weatherCard(port, d, forecast)).join("\n"))}
    ${fold("🤓 Fun facts", sub("⭐ Popular for", list(port.popularFor, esc)) + sub("🤓 Did you know?", list(port.funFacts, esc)))}
    <details class="card fold sources"><summary><h3>📚 Sources</h3></summary><p class="label">Researched ${esc(port.researched || "")}. Details change: MSC's app and the ship's daily program have the final word.</p>
      <ul>${(port.sources || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ul></details>
  </main>
</body>
</html>
`;
}

/** The port links for the trip plan: [{ date, slug }] for days that have a page. */
export async function loadPorts(dir) {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json") && f !== "forecast.json");
  return Promise.all(files.map(async (f) => ({ slug: f.replace(/\.json$/, ""), ...JSON.parse(await readFile(new URL(f, dir), "utf8")) })));
}

async function main() {
  const { values } = parseArgs({ options: { forecast: { type: "string", default: "data/ports/forecast.json" } } });
  const dataDir = new URL("../data/ports/", import.meta.url);
  const outDir = new URL("../web/hub/ports/", import.meta.url);
  await mkdir(outDir, { recursive: true });
  const forecast = JSON.parse(await readFile(values.forecast, "utf8").catch(() => "{}"));
  for (const port of await loadPorts(dataDir)) {
    if (!portDays(TRIP, port.slug).length) throw new Error(`${port.slug}: no trip day has port: "${port.slug}" in trip.js`);
    await writeFile(new URL(`${port.slug}.html`, outDir), renderPortPage(port, TRIP, forecast));
    console.log(`wrote web/hub/ports/${port.slug}.html`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

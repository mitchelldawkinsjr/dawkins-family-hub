// Family Hub: static page, browser JS only. State lives in this phone's localStorage.
import { TRIP } from "./trip.js";
import { buildWifiPayload, createQrMatrix, qrToSvg } from "./wifi-qr.js";

// What is where, from published MSC Grandiosa deck plans (sources disagree on a few spots).
// spot = where the deck sits on the side-view drawing (viewBox 320x150).
export const DECKS = [
  { name: "Deck 19 · Waterslides", spot: [232, 46], blurb: "Top deck: slides, sun and the rope bridge.",
    venues: [["Wild Forest Aquapark", "Waterslides and splash zone"], ["Himalayan Bridge", "Rope walk high over the ship"], ["Top 19 Solarium", "Adults-only sun deck"], ["Yacht Club sundeck & pool", "Yacht Club guests only"]],
    tags: "water slide aquapark splash rope bridge sun solarium" },
  { name: "Deck 18 · Kids' & teens' clubs", spot: [196, 46], blurb: "Kids' and teens' clubs, plus the Sky Lounge.",
    venues: [["Doremiland", "Kids' play area"], ["Baby Club Chicco & Mini Club Lego", "Little ones"], ["Young Club & Teen Club", "Older kids and teens"], ["Sky Lounge", "Bar with a view"], ["Yacht Club Restaurant", "Yacht Club guests only"]],
    tags: "kids club teens lego baby play lounge bar" },
  { name: "Deck 16 · Sports", spot: [156, 46], blurb: "Games, sports and the gym.",
    venues: [["Sportplex", "Basketball, soccer and more"], ["Bowling & Sports Bar", "Bowling lanes"], ["F1 simulator, XD cinema & VR maze", "Arcade games"], ["Horizon Pool & Amphitheatre", "Pool with a stage"], ["MSC Gym", "Fitness"]],
    tags: "sports basketball soccer bowling arcade games f1 racing vr cinema gym pool" },
  { name: "Deck 15 · Lido & pools", spot: [116, 46], blurb: "Pools and the buffet.",
    venues: [["Marketplace Buffet", "Breakfast, lunch, snacks"], ["Atmosphere Pool", "Main pool, mid-ship"], ["Pool bars & loungers", "Drinks by the water"]],
    tags: "pool swim buffet food lunch breakfast snack lido" },
  { name: "Home base · our cabin", spot: [160, 84], blurb: "Our cabin and the travel router.",
    venues: [["Our cabin", "Meet-up spot when in doubt"], ["Beryl travel router", "Family Wi-Fi, this hub and the Cinema"]],
    tags: "cabin room home wifi router movie cinema" },
  { name: "Deck 7 · Promenade, casino & spa", spot: [236, 63], blurb: "Upper promenade, shows, spa and specialty dining.",
    venues: [["Galleria Grandiosa (upper level)", "Promenade under the LED sky"], ["Carousel Lounge", "Evening shows"], ["Le Grand Casino", "Adults"], ["Butcher's Cut, Kaito Teppanyaki & Sushi", "Specialty restaurants"], ["MSC Aurea Spa", "Spa and treatments"], ["Champagne Bar & TV Studio Bar", "Bars"]],
    tags: "promenade show casino spa steak sushi teppanyaki bar galleria" },
  { name: "Deck 6 · Dining & shops", spot: [150, 63], blurb: "Shops, sweets and the main restaurants.",
    venues: [["Galleria Grandiosa shops", "Promenade shopping"], ["Jean-Philippe Crêpes & Gelato", "Ice cream and crêpes"], ["Jean-Philippe Chocolat & Café", "Coffee and chocolate"], ["La Perla Grigia & La Loggia", "Main dining rooms"], ["Broadway Theatre (upper level)", "Main shows"], ["L'Atelier Bistrot & Edge Cocktail Bar", "Bars"], ["Photo shop", "Ship photos"]],
    tags: "gelato ice cream crepes coffee chocolate shops shopping dinner restaurant theatre theater show photo" },
  { name: "Deck 5 · Lobby", spot: [96, 63], blurb: "Lobby, guest services and the way ashore.",
    venues: [["Infinity Atrium & Bar", "Three-deck lobby"], ["Reception", "Guest services, 24 hours"], ["Broadway Theatre (lower level)", "Main shows"], ["Purple Crab restaurant", "Breakfast, lunch, dinner"], ["MSC Excursions desk", "Shore trips"], ["Gangway", "Getting off in port"]],
    tags: "lobby reception help guest services theatre theater show excursions gangway port restaurant" },
];

// Search: returns [{ deck, label }] for every deck matching the query (2+ letters).
export function findPlaces(query) {
  const q = String(query).trim().toLowerCase();
  if (q.length < 2) return [];
  const hits = [];
  for (const deck of DECKS) {
    const venue = deck.venues.find(([name, note]) => `${name} ${note}`.toLowerCase().includes(q));
    if (venue) hits.push({ deck, label: venue[0] });
    else if (deck.tags.includes(q) || deck.name.toLowerCase().includes(q)) hits.push({ deck, label: deck.name.split(" · ")[1] });
  }
  return hits;
}

const dayKey = (ms) => new Date(ms).toDateString();

// Today's steps, oldest first.
export function todaysSteps(steps, now = Date.now()) {
  return steps.filter((step) => dayKey(step.at) === dayKey(now)).sort((a, b) => a.at - b.at);
}

const pad = (n) => String(n).padStart(2, "0");
export const isoDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
};
// "16:00" -> "4:00 PM", for the family; trip.js keeps 24-hour times.
export const clock = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
export const NO_ALL_ABOARD = "All aboard: check the ship's daily program";
export const formatLeft = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`);

// What matters today: the day, minutes to all aboard and its status, the next event, or the next trip day.
// status: ok / soon / late (all-aboard time known), port (ship leaves today, all-aboard not known yet), sea.
export function todayPlan(trip, now = Date.now()) {
  const today = isoDay(now);
  const day = trip.days.find((d) => d.date === today) || null;
  const upcoming = trip.days.find((d) => d.date > today) || null;
  if (!day) return { day, upcoming };
  const d = new Date(now);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  const left = day.allAboard ? minutesOf(day.allAboard) - nowMin : null;
  const status = left === null ? (day.depart ? "port" : "sea") : left < 0 ? "late" : left <= 60 ? "soon" : "ok";
  const nextEvent = (day.events || []).find(([time]) => minutesOf(time) >= nowMin) || null;
  return { day, upcoming, left, status, nextEvent };
}

// Header line: "MSC Grandiosa · Day 3", or a countdown before the trip.
export function tripDayLabel(trip, now = Date.now()) {
  const today = isoDay(now);
  const index = trip.days.findIndex((d) => d.date === today);
  if (index >= 0) return `${trip.ship} · Day ${index + 1}`;
  const first = trip.days[0];
  if (first && first.date > today) {
    const n = Math.round((Date.parse(`${first.date}T12:00`) - Date.parse(`${today}T12:00`)) / 86400000);
    return `${trip.ship} · ${n} day${n === 1 ? "" : "s"} to go`;
  }
  return trip.ship;
}

// "Nassau, Bahamas" -> "Nassau"; sea days and the home port give null.
export function portName(day) {
  if (!day || /^at sea/i.test(day.title)) return null;
  return day.title.split(/[,·]/)[0].trim();
}

// The Postcards feed: stories and footsteps together, grouped by day, newest day and newest item first.
export function postcardDays(stories, steps, trip) {
  const items = [
    ...stories.map((s) => ({ kind: "story", at: s.at, title: s.title, text: s.text })),
    ...steps.map((s) => ({ kind: "step", at: s.at, title: `Headed to ${s.place}` })),
  ].sort((a, b) => b.at - a.at);
  const days = [];
  for (const item of items) {
    const date = isoDay(item.at);
    let day = days.at(-1);
    if (!day || day.date !== date) {
      const index = trip.days.findIndex((d) => d.date === date);
      const label = index >= 0 ? `Day ${index + 1} · ${trip.days[index].title}` : new Date(`${date}T12:00`).toDateString();
      day = { date, label, items: [] };
      days.push(day);
    }
    day.items.push(item);
  }
  return days;
}

export const PACK_ITEMS = [
  "Passports or IDs", "Cruise boarding passes (MSC app)", "Lanyards for the cruise cards", "Swimsuits", "Sunscreen",
  "Hats and sunglasses", "Water shoes for Ocean Cay", "Light jacket for evenings", "Gala night outfit", "Medicines",
  "Phone chargers", "Travel router and its cable", "Refillable water bottles", "Tablets and headphones for movie night",
];

// --- page wiring (browser only) ---------------------------------------------
const STEPS_KEY = "dfh.hub.steps.v1";
const STORIES_KEY = "dfh.hub.stories.v1";
const PACK_KEY = "dfh.hub.pack.v1";
const THEME_KEY = "dfh.hub.theme";

function loadList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
function saveList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* storage full or blocked: nothing to save to */
  }
}
const loadStories = () => loadList(STORIES_KEY).filter((s) => s && typeof s.title === "string" && Number.isFinite(s.at));

function loadSteps() {
  try {
    const value = JSON.parse(localStorage.getItem(STEPS_KEY) || "[]");
    return Array.isArray(value) ? value.filter((s) => s && typeof s.place === "string" && Number.isFinite(s.at)) : [];
  } catch {
    return [];
  }
}

function boot() {
  const $ = (id) => document.getElementById(id);
  const add = (parent, tag, text, cls) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    parent.appendChild(node);
    return node;
  };
  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  let current = null;

  function openDeck(deck) {
    current = deck;
    $("deck-title").textContent = deck.name;
    $("deck-blurb").textContent = deck.blurb;
    const list = $("deck-venues");
    list.replaceChildren();
    for (const [name, note] of deck.venues) {
      const li = add(list, "li", "");
      add(li, "strong", name);
      add(li, "small", note);
    }
    $("deck-sheet").showModal();
  }

  function renderDecks() {
    const box = $("decks");
    box.replaceChildren();
    const last = todaysSteps(loadSteps()).at(-1);
    for (const deck of DECKS) {
      const button = add(box, "button", "", deck.name.startsWith("Home") ? "deck home" : "deck");
      button.type = "button";
      add(button, "span", deck.name, "deck-name");
      add(button, "span", last && last.place === deck.name ? "📍 You're here" : "What's here ›", "tap");
      button.addEventListener("click", () => openDeck(deck));
    }
  }

  function renderSteps() {
    const steps = todaysSteps(loadSteps());
    $("steps-hint").textContent = steps.length ? `${steps.length} stop${steps.length > 1 ? "s" : ""} today` : "Where I went today";
    $("steps-sub").textContent = steps.length ? "Tap \"I'm here now\" on any deck to add a step." : "No footsteps yet. Open the Ship map, tap a deck, then \"I'm here now\".";
    const list = $("steps-list");
    list.replaceChildren();
    steps.forEach((step, index) => {
      if (index > 0) add(list, "li", "👣 👣 👣", "walk");
      const li = add(list, "li", "");
      add(li, "time", time(step.at));
      add(li, "span", step.place);
    });
    const spots = steps.map((step) => DECKS.find((deck) => deck.name === step.place)).filter(Boolean).map((deck) => deck.spot);
    $("trail").setAttribute("points", spots.length > 1 ? spots.map(([x, y]) => `${x},${y}`).join(" ") : "");
    const me = spots.at(-1) || [-20, -20];
    $("me").setAttribute("cx", me[0]);
    $("me").setAttribute("cy", me[1]);
  }

  const nice = (iso) => new Date(`${iso}T12:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

  function renderToday() {
    const plan = todayPlan(TRIP);
    const card = $("today-card");
    card.className = `today ${plan.status || "none"}`;
    if (!plan.day) {
      const n = plan.upcoming ? Math.round((Date.parse(`${plan.upcoming.date}T12:00`) - Date.parse(`${isoDay(Date.now())}T12:00`)) / 86400000) : null;
      $("today-title").textContent = plan.upcoming ? `Trip starts in ${n} day${n === 1 ? "" : "s"}` : "No trip days left";
      $("today-line").textContent = plan.upcoming ? `${nice(plan.upcoming.date)}: ${plan.upcoming.title}` : "Welcome home!";
      const first = plan.upcoming?.events?.[0];
      $("today-next").textContent = first ? `${clock(first[0])} · ${first[1]}` : "";
      return;
    }
    $("today-title").textContent = plan.day.title;
    $("today-line").textContent =
      plan.status === "sea" ? plan.day.note || "Sea day: no port, no all-aboard time." :
      plan.status === "port" ? `Ship departs ${clock(plan.day.depart)} · ${NO_ALL_ABOARD}` :
      plan.status === "late" ? `⚠️ All aboard was ${clock(plan.day.allAboard)}` :
      `⏱ All aboard ${clock(plan.day.allAboard)} · ${formatLeft(plan.left)} left`;
    $("today-next").textContent = plan.nextEvent ? `Next: ${clock(plan.nextEvent[0])} ${plan.nextEvent[1]}` : "";
  }

  function renderPlan() {
    $("sample-note").hidden = !TRIP.sample;
    $("trip-note").textContent = [`${TRIP.ship} · ${TRIP.nights} nights`, TRIP.cabin, TRIP.dining].filter(Boolean).join(" · ");
    $("times-note").textContent = TRIP.timesNote || "Times are ship time.";
    const box = $("plan-days");
    box.replaceChildren();
    const today = isoDay(Date.now());
    TRIP.days.forEach((day, index) => {
      const card = add(box, "article", "", day.date === today ? "day now" : "day");
      add(card, "h3", `Day ${index + 1} · ${nice(day.date)}${day.date === today ? " · today" : ""}`);
      add(card, "p", day.title, "day-title");
      if (day.allAboard) add(card, "p", `⏱ All aboard ${clock(day.allAboard)}`, "aboard");
      else if (day.depart) add(card, "p", `⏱ ${NO_ALL_ABOARD}`, "aboard");
      if (day.note) add(card, "p", day.note, "note small");
      const list = add(card, "ul", "", "events");
      for (const [time, what] of day.events || []) {
        const li = add(list, "li", "");
        add(li, "time", clock(time));
        add(li, "span", what);
      }
      if (!day.events?.length) add(card, "p", "See the ship's daily program for what's on.", "note small");
      if (day.port) add(card, "a", "🗺️ Port guide ›", "day-port").href = `ports/${encodeURIComponent(day.port)}.html`;
    });
  }

  function renderLost() {
    $("lost-meet").textContent = TRIP.meetingSpot;
    $("lost-ask").textContent = TRIP.ask;
    $("lost-cabin").textContent = TRIP.cabin;
    $("lost-ship").textContent = `Ship: ${TRIP.ship}`;
    const list = $("lost-people");
    list.replaceChildren();
    for (const [name, how] of TRIP.grownUps) {
      const li = add(list, "li", "");
      add(li, "strong", name);
      add(li, "span", ` · ${how}`);
    }
  }

  function renderWifi() {
    $("wifi-ssid").textContent = TRIP.wifi.ssid;
    $("wifi-pass").textContent = TRIP.wifi.password;
    try {
      const svg = qrToSvg(createQrMatrix(buildWifiPayload(TRIP.wifi)), { moduleSize: 6, dark: "#0b3c49" });
      $("qr").replaceChildren(new DOMParser().parseFromString(svg, "image/svg+xml").documentElement);
    } catch {
      $("qr").textContent = "Check the Wi-Fi name and password in trip.js.";
    }
  }

  function renderHeader() {
    $("trip-day").textContent = tripDayLabel(TRIP);
    const port = portName(TRIP.days.find((d) => d.date === isoDay(Date.now())));
    $("story-hint").textContent = port ? `Add a ${port} moment` : "Add a moment from today";
  }

  function renderPostcards() {
    const box = $("postcard-days");
    box.replaceChildren();
    const days = postcardDays(loadStories(), loadSteps(), TRIP);
    if (!days.length) add(box, "p", "No postcards yet. Tap \"Add story\", or drop a pin on the ship map.", "note");
    for (const day of days) {
      add(box, "h3", day.label, "day-head");
      for (const item of day.items) {
        const card = add(box, "article", "", `postcard ${item.kind}`);
        const head = add(card, "div", "", "postcard-head");
        add(head, "strong", `${item.kind === "story" ? "📖" : "📍"} ${item.title}`);
        add(head, "time", time(item.at));
        if (item.text) add(card, "p", item.text);
      }
    }
  }

  function renderPack() {
    const ticked = new Set(loadList(PACK_KEY));
    const list = $("pack-list");
    list.replaceChildren();
    PACK_ITEMS.forEach((item) => {
      const li = add(list, "li", "");
      const label = add(li, "label", "");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = ticked.has(item);
      box.addEventListener("change", () => {
        const now = new Set(loadList(PACK_KEY));
        if (box.checked) now.add(item);
        else now.delete(item);
        saveList(PACK_KEY, [...now]);
        renderPackHint();
      });
      label.append(box, ` ${item}`);
    });
    renderPackHint();
  }
  function renderPackHint() {
    const done = PACK_ITEMS.filter((item) => loadList(PACK_KEY).includes(item)).length;
    $("pack-hint").textContent = `${done} of ${PACK_ITEMS.length} items packed`;
  }

  function setTheme(dark) {
    document.documentElement.classList.toggle("dark", dark);
    $("theme-toggle").setAttribute("aria-pressed", String(dark));
    $("theme-toggle").textContent = dark ? "☀️" : "🌙";
    document.querySelector('meta[name="theme-color"]').content = dark ? "#0a1f2b" : "#fff6e5";
  }

  const VIEWS = ["home", "plan", "lost", "wifi", "ship", "steps", "story", "postcards", "pack", "photos"];
  const TAB_OF = { steps: "postcards", story: "postcards" };
  function render() {
    const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "home";
    for (const id of VIEWS) $(id).hidden = id !== view;
    for (const tab of document.querySelectorAll("[data-tab]")) tab.toggleAttribute("aria-current", tab.dataset.tab === (TAB_OF[view] || view));
    renderHeader();
    renderPostcards();
    renderPack();
    renderToday();
    renderPlan();
    renderLost();
    renderDecks();
    renderSteps();
  }

  for (const button of document.querySelectorAll("[data-print]")) button.addEventListener("click", () => window.print());
  renderWifi();
  setInterval(renderToday, 30000); // keep the countdown live

  $("find").addEventListener("input", (event) => {
    const box = $("results");
    box.replaceChildren();
    if (event.target.value.trim().length < 2) return;
    const hits = findPlaces(event.target.value);
    if (hits.length === 0) add(box, "p", 'Not found. Try "pool", "food" or "show".', "tap");
    for (const { deck, label } of hits) {
      const button = add(box, "button", "");
      button.type = "button";
      add(button, "strong", label);
      button.append(` → ${deck.name.split(" · ")[0]}`);
      button.addEventListener("click", () => openDeck(deck));
    }
  });

  $("deck-here").addEventListener("click", () => {
    if (!current) return;
    try {
      localStorage.setItem(STEPS_KEY, JSON.stringify([...loadSteps(), { place: current.name, at: Date.now() }].slice(-500)));
    } catch {
      /* storage full or blocked: nothing to save to */
    }
    $("deck-sheet").close();
    render();
  });

  $("steps-clear").addEventListener("click", () => {
    const today = new Date().toDateString();
    localStorage.setItem(STEPS_KEY, JSON.stringify(loadSteps().filter((step) => dayKey(step.at) !== today)));
    render();
  });

  setTheme(document.documentElement.classList.contains("dark"));
  $("theme-toggle").addEventListener("click", () => {
    const dark = !document.documentElement.classList.contains("dark");
    try {
      localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {
      /* not saved: still switches for now */
    }
    setTheme(dark);
  });

  $("story-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = $("story-title").value.trim();
    if (!title) return;
    saveList(STORIES_KEY, [...loadStories(), { title, text: $("story-text").value.trim(), at: Date.now() }].slice(-300));
    event.target.reset();
    location.hash = "#postcards";
  });

  $("pack-reset").addEventListener("click", () => {
    saveList(PACK_KEY, []);
    renderPack();
  });

  window.addEventListener("hashchange", () => {
    render();
    window.scrollTo(0, 0);
  });
  render();
}

if (typeof document !== "undefined") boot();

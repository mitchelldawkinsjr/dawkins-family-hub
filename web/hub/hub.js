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
export const formatLeft = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`);

// What matters today: the day, minutes to all aboard and its status, the next event, or the next trip day.
export function todayPlan(trip, now = Date.now()) {
  const today = isoDay(now);
  const day = trip.days.find((d) => d.date === today) || null;
  const upcoming = trip.days.find((d) => d.date > today) || null;
  if (!day) return { day, upcoming };
  const d = new Date(now);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  const left = day.allAboard ? minutesOf(day.allAboard) - nowMin : null;
  const status = left === null ? "sea" : left < 0 ? "late" : left <= 60 ? "soon" : "ok";
  const nextEvent = (day.events || []).find(([time]) => minutesOf(time) >= nowMin) || null;
  return { day, upcoming, left, status, nextEvent };
}

// --- page wiring (browser only) ---------------------------------------------
const STEPS_KEY = "dfh.hub.steps.v1";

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
      $("today-line").textContent = plan.upcoming ? `First stop: ${plan.upcoming.title}` : "Welcome home!";
      $("today-next").textContent = "";
      return;
    }
    $("today-title").textContent = plan.day.title;
    $("today-line").textContent =
      plan.status === "sea" ? "Sea day: no all-aboard time." :
      plan.status === "late" ? `⚠️ All aboard was ${plan.day.allAboard}` :
      `⏱ All aboard ${plan.day.allAboard} · ${formatLeft(plan.left)} left`;
    $("today-next").textContent = plan.nextEvent ? `Next: ${plan.nextEvent[0]} ${plan.nextEvent[1]}` : "";
  }

  function renderPlan() {
    $("sample-note").hidden = !TRIP.sample;
    const box = $("plan-days");
    box.replaceChildren();
    const today = isoDay(Date.now());
    TRIP.days.forEach((day, index) => {
      const card = add(box, "article", "", day.date === today ? "day now" : "day");
      add(card, "h3", `Day ${index + 1} · ${nice(day.date)}${day.date === today ? " · today" : ""}`);
      add(card, "p", day.title, "day-title");
      if (day.allAboard) add(card, "p", `⏱ All aboard ${day.allAboard}`, "aboard");
      const list = add(card, "ul", "", "events");
      for (const [time, what] of day.events || []) {
        const li = add(list, "li", "");
        add(li, "time", time);
        add(li, "span", what);
      }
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

  const VIEWS = ["home", "plan", "lost", "wifi", "ship", "steps"];
  function render() {
    const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "home";
    for (const id of VIEWS) $(id).hidden = id !== view;
    for (const tab of document.querySelectorAll("[data-tab]")) tab.toggleAttribute("aria-current", tab.dataset.tab === view);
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

  window.addEventListener("hashchange", render);
  render();
}

if (typeof document !== "undefined") boot();

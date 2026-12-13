// Trip details for the Family Hub. Parents: edit this file before the trip, then copy the hub to the router.
// Times are local SHIP time, 24-hour "HH:MM". Dates are "YYYY-MM-DD".
// allAboard: only fill it in once the ship's daily program gives it. Until then the hub says to check there.
// The Wi-Fi password below is shown on the printable QR sheet: only put the real one on the router copy.
// port: the page in ports/ (built by scripts/build-port-pages.mjs) that the trip plan links to.
// No names, birthdates, booking numbers or prices here: this page is open to anyone on the Wi-Fi.
export const TRIP = {
  sample: false,
  ship: "MSC Grandiosa",
  nights: 7,
  cabin: "Cabin 5054 · ocean view",
  dining: "Dinner: first seating",
  timesNote: "All times are local ship times. MSC says they may change.",
  meetingSpot: "Our cabin. If you can't get there: Deck 5 Reception.",
  ask: "Any crew member in uniform, or Reception on Deck 5 (open 24 hours).",
  grownUps: [
    ["Mom", "Call or message in the MSC app"],
    ["Dad", "Call or message in the MSC app"],
  ],
  wifi: { ssid: "Dawkins-Travel", password: "change-me-before-printing" },
  days: [
    { date: "2026-12-19", port: "port-canaveral", title: "Port Canaveral, FL · embark", depart: "16:00", events: [["14:00", "Check-in opens · Port Canaveral (Cape Canaveral)"], ["16:00", "Ship departs"]] },
    { date: "2026-12-20", port: "nassau", title: "Nassau, Bahamas", depart: "18:00", events: [["09:00", "Arrive Nassau"], ["18:00", "Ship departs Nassau"]] },
    { date: "2026-12-21", port: "ocean-cay", title: "Ocean Cay MSC Marine Reserve, Bahamas", depart: "18:00", events: [["08:00", "Arrive Ocean Cay"], ["18:00", "Ship departs Ocean Cay"]] },
    { date: "2026-12-22", title: "At sea", events: [] },
    { date: "2026-12-23", port: "puerto-plata", title: "Puerto Plata, Dominican Republic", depart: "17:00", events: [["08:00", "Arrive Puerto Plata"], ["17:00", "Ship departs Puerto Plata"]] },
    { date: "2026-12-24", title: "At sea", events: [] },
    { date: "2026-12-25", title: "At sea · Christmas Day", events: [] },
    { date: "2026-12-26", port: "port-canaveral", title: "Port Canaveral, FL · disembark", note: "Ship arrives 7:00 AM. Follow the ship's instructions for getting off.", events: [["07:00", "Arrive Port Canaveral"]] },
  ],
};

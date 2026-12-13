// Trip details for the Family Hub. Parents: edit this file before the trip, then copy the hub to the router.
// Times are SHIP time, 24-hour "HH:MM". Dates are "YYYY-MM-DD".
// The Wi-Fi password below is shown on the printable QR sheet: only put the real one on the router copy.
export const TRIP = {
  sample: true, // set to false once the real details are filled in
  ship: "MSC Grandiosa",
  cabin: "Cabin 11___ · Deck 11",
  meetingSpot: "Our cabin. If you can't get there: Deck 5 Reception.",
  ask: "Any crew member in uniform, or Reception on Deck 5 (open 24 hours).",
  grownUps: [
    ["Mom", "Call or message in the MSC app"],
    ["Dad", "Call or message in the MSC app"],
  ],
  wifi: { ssid: "Dawkins-Travel", password: "change-me-before-printing" },
  days: [
    { date: "2026-12-12", title: "Cozumel, Mexico", allAboard: "23:30", events: [["08:00", "Arrive Cozumel"], ["18:30", "Dinner · La Perla Grigia (Deck 6)"], ["21:00", "Show · Broadway Theatre (Decks 5–6)"]] },
    { date: "2026-12-13", title: "At sea", events: [["10:00", "Aquapark opens (Deck 19)"], ["18:30", "Dinner · La Perla Grigia (Deck 6)"], ["21:00", "Movie night in the cabin"]] },
    { date: "2026-12-14", title: "Ocean Cay", allAboard: "17:30", events: [["08:00", "Arrive Ocean Cay"], ["12:00", "Beach lunch"], ["18:30", "Dinner"]] },
    { date: "2026-12-15", title: "At sea", events: [["11:00", "Sportplex family hour (Deck 16)"], ["18:30", "Dinner"]] },
    { date: "2026-12-16", title: "Home port · disembark", events: [["07:00", "Breakfast · Marketplace Buffet (Deck 15)"], ["08:30", "Leave the ship via Deck 5"]] },
  ],
};

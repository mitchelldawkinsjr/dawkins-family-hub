// Shared WS7 release fixture: one trip that exercises every travel stream.
// Synthetic values only — these are not credentials and never leave the test
// or demo process.

import { newRecord } from "../../web/travel/lib/core.js";
import { apiFetch } from "../travel/helpers/server-util.mjs";

export const RELEASE_TRIP = Object.freeze({
  title: "Island Week",
  destination: "Nassau",
  startDate: "2026-12-20",
  timeZone: "America/Nassau",
  notes: "",
  emergencyInstructions: "Meet at the pier clock if we get separated.",
  countryCode: "BS",
  uplink: "starlink-mini-ethernet",
});

export function record(type, fields, overrides = {}) {
  return newRecord({
    type,
    id: crypto.randomUUID(),
    fields,
    version: 1,
    updatedAt: 1_000,
    updatedBy: "d_parent",
    ...overrides,
  });
}

export async function push(origin, token, changes, options = {}) {
  return apiFetch(origin, "/api/travel/sync/push", { method: "POST", token, body: { changes }, ...options });
}

export async function mintCode(origin, token, role = "parent") {
  const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
    method: "POST",
    token,
    body: { role },
  });
  if (minted.status !== 200) throw new Error(`mint ${role} code failed: ${JSON.stringify(minted)}`);
  return minted.json.code;
}

export function seedRecords(childDeviceId) {
  const tripId = crypto.randomUUID();
  return {
    tripId,
    records: [
      record("trip", RELEASE_TRIP, { id: tripId }),
      record("itinerary-day", {
        tripId,
        date: "2026-12-20",
        timeZone: "America/Nassau",
        title: "Embarkation",
        notes: "",
      }),
      record("itinerary-activity", {
        tripId,
        date: "2026-12-20",
        timeZone: "America/Nassau",
        title: "Sail-away deck party",
        startTime: "16:00",
        endTime: "18:00",
        location: "Lido Deck",
        address: "Deck 12 aft",
        notes: "",
      }),
      record("meeting-point", {
        tripId,
        date: "2026-12-20",
        time: "15:00",
        timeZone: "America/Nassau",
        label: "Muster station C",
        address: "Deck 6 forward",
        instructions: "Wait by the lifeboat sign.",
        emergency: true,
      }),
      record("ticket", {
        tripId,
        kind: "flight",
        title: "AA 1234 to Nassau",
        provider: "American Airlines",
        confirmation: "CONF-RELEASE-SECRET",
        passenger: "Maya Dawkins",
        date: "2026-12-20",
        time: "09:15",
        timeZone: "America/Nassau",
        endTime: "12:30",
        location: "MIA Gate D7",
        destination: "NAS",
        seat: "12A",
        gate: "D7",
        notes: "",
      }),
      record("reservation", {
        tripId,
        kind: "lodging",
        title: "Harbour Inn",
        provider: "Harbour Inn",
        confirmation: "CONF-HOTEL-SECRET",
        date: "2026-12-20",
        time: "15:00",
        timeZone: "America/Nassau",
        endDate: "2026-12-24",
        address: "1 Bay Street",
        phone: "+1 242 555 0100",
        notes: "",
      }),
      record("travel-document", {
        kind: "passport",
        title: "Maya passport",
        holder: "Maya Dawkins",
        number: "P-RELEASE-SECRET-88",
        issuingCountry: "USA",
        issueDate: "2018-05-01",
        expiryDate: "2028-05-01",
        notes: "",
      }),
      record("emergency-contact", {
        kind: "family",
        name: "Grandma",
        relationship: "Grandma",
        phone: "+1 242 555 0199",
        notes: "Call first if we get separated.",
        primary: true,
      }),
      record("packing-item", {
        tripId,
        label: "Sunscreen",
        packed: false,
        category: "toiletries",
        assignedTo: childDeviceId,
      }),
      record("announcement", {
        tripId,
        text: "Meet at the cabin at 5pm — dinner is at 6:30.",
        who: "Mom",
        at: 2_000,
      }),
    ],
  };
}

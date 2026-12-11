// WS2 test harness: extends the WS1 browser shim with the itinerary form and
// status elements. The base shim is shared with the travel suite, so this file
// only adds ids and small DOM-search helpers — it never changes WS1 behaviour.

import {
  createBrowserEnv,
  createElement,
  elementText,
  subtreeTexts,
} from "../../travel/helpers/browser-env.mjs";
import { apiFetch } from "../../travel/helpers/server-util.mjs";

export const ITINERARY_ELEMENT_IDS = [
  "last-synced",
  "stale-note",
  "sync-now",
  "schedule-mode",
  "itinerary-forms",
  "itinerary-note",
  "trip-timezone",
  "trip-emergency",
  "day-form",
  "day-trip",
  "day-date",
  "day-timezone",
  "day-title",
  "day-notes",
  "day-note",
  "activity-form",
  "activity-trip",
  "activity-date",
  "activity-timezone",
  "activity-title",
  "activity-start",
  "activity-end",
  "activity-location",
  "activity-address",
  "activity-notes",
  "activity-note",
  "meeting-form",
  "meeting-trip",
  "meeting-label",
  "meeting-date",
  "meeting-time",
  "meeting-timezone",
  "meeting-address",
  "meeting-instructions",
  "meeting-emergency",
  "meeting-note",
];

export function createItineraryEnv(options) {
  const env = createBrowserEnv(options);
  for (const id of ITINERARY_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }
  return env;
}

// Collects a node's own text AND its children's text. The WS1 `subtreeTexts`
// helper only returns leaves, which drops a summary string once an Edit/Delete
// action row or a notes paragraph is appended to the same <li>.
export function allTexts(root) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (node._text) out.push(node._text);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

export function findAllByText(root, text) {
  return findNodes(root, (node) => node.children.length === 0 && node._text === text);
}

export function findNodes(root, predicate) {
  const found = [];
  const walk = (node) => {
    if (!node) return;
    if (predicate(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

export function findAction(root, recordId, action) {
  return (
    findNodes(
      root,
      (node) =>
        typeof node.getAttribute === "function" &&
        node.getAttribute("data-record-id") === recordId &&
        node.getAttribute("data-action") === action
    )[0] || null
  );
}

export function setValue(env, id, value) {
  const node = env.elementRegistry.get(id);
  if (!node) throw new Error(`no element #${id}`);
  node.value = value;
  return node;
}

// Mints a child enrollment code with a real parent token, enrolls a child
// device and returns its session. Used to prove the read-only role and the
// server-side refusal, not just the hidden UI.
export async function enrollChild(origin, parentToken, passcode) {
  const minted = await apiFetch(origin, "/api/travel/devices/enroll-codes", {
    method: "POST",
    token: parentToken,
    body: { role: "child" },
  });
  if (!minted.ok) throw new Error(`mint failed: ${JSON.stringify(minted)}`);
  const enrolled = await apiFetch(origin, "/api/travel/enroll", {
    method: "POST",
    body: { code: minted.json.code, deviceName: "Kid Tablet" },
  });
  if (!enrolled.ok) throw new Error(`child enroll failed: ${JSON.stringify(enrolled)}`);
  const session = await apiFetch(origin, "/api/travel/session", {
    method: "POST",
    body: { deviceId: enrolled.json.deviceId, passcode },
  });
  if (!session.ok) throw new Error(`child session failed: ${JSON.stringify(session)}`);
  return {
    deviceId: enrolled.json.deviceId,
    token: session.json.sessionToken,
    role: session.json.role,
  };
}

export { elementText, subtreeTexts };

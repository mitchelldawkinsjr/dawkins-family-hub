// WS3 test harness: extends the WS1 browser shim with the wallet forms,
// document list and reveal controls. The base shim is shared with the travel
// and WS2 suites; this file only registers the extra ids and tiny DOM
// helpers, so WS1/WS2 behaviour is untouched.

import {
  createElement,
  elementText,
} from "../../travel/helpers/browser-env.mjs";
import { createItineraryEnv } from "../../ws2-shared/helpers/env.mjs";
import { apiFetch } from "../../travel/helpers/server-util.mjs";

export const WALLET_ELEMENT_IDS = [
  "documents-section",
  "documents",
  "documents-mode",
  "wallet-forms",
  "wallet-note",
  "ticket-form",
  "ticket-trip",
  "ticket-kind",
  "ticket-title",
  "ticket-provider",
  "ticket-confirmation",
  "ticket-passenger",
  "ticket-date",
  "ticket-time",
  "ticket-timezone",
  "ticket-end-date",
  "ticket-end-time",
  "ticket-location",
  "ticket-destination",
  "ticket-seat",
  "ticket-gate",
  "ticket-notes",
  "ticket-note",
  "reservation-form",
  "reservation-trip",
  "reservation-kind",
  "reservation-title",
  "reservation-provider",
  "reservation-confirmation",
  "reservation-date",
  "reservation-time",
  "reservation-timezone",
  "reservation-end-date",
  "reservation-address",
  "reservation-phone",
  "reservation-notes",
  "reservation-note",
  "document-form",
  "document-kind",
  "document-title",
  "document-holder",
  "document-number",
  "document-country",
  "document-issue",
  "document-expiry",
  "document-notes",
  "document-note",
];

export function createWalletEnv(options) {
  const env = createItineraryEnv(options);
  for (const id of WALLET_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }
  return env;
}

// Collects a node's own text AND its children's text. The WS1 subtree helper
// only returns leaves, which drops a summary string once an action row or a
// notes paragraph is appended to the same <li>.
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

export function renderedIncludes(texts, expected) {
  return texts.some((text) => text.includes(expected));
}

export function setValue(env, id, value) {
  const node = env.elementRegistry.get(id);
  if (!node) throw new Error(`no element #${id}`);
  node.value = value;
  return node;
}

// YYYY-MM-DD offset from the device's local today, so expiry assertions do
// not expire with the calendar.
export function calendarOffset(days) {
  const now = new Date();
  const target = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) + days * 86_400_000);
  return target.toISOString().slice(0, 10);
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

export { elementText };

// WS4 test harness: extends the wallet shim with the safety-center elements.
// The base shim is shared with the travel/WS1/WS2/WS3 suites; this file only
// registers the extra ids and search helpers, so earlier behaviour is
// untouched. A missing element stays a no-op in app.js, which is why the older
// suites keep passing without these ids.

import { createElement } from "../../travel/helpers/browser-env.mjs";
import { createWalletEnv } from "../../ws3-offline/helpers/env.mjs";

export const SAFETY_ELEMENT_IDS = [
  "safety-sheet",
  "safety-title",
  "safety-hint",
  "safety-trip",
  "safety-emergency",
  "safety-pick",
  "safety-contacts",
  "safety-meeting",
  "safety-reference",
  "trip-country",
  "emergency-form",
  "emergency-kind",
  "emergency-name",
  "emergency-relationship",
  "emergency-phone",
  "emergency-notes",
  "emergency-primary",
  "emergency-note",
  "emergency-contacts",
];

export function createSafetyEnv(options) {
  const env = createWalletEnv(options);
  for (const id of SAFETY_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }
  return env;
}

// Every call link rendered by the safety center, optionally filtered by role.
export function callLinks(root, role) {
  const found = [];
  const walk = (node) => {
    if (!node) return;
    if (
      node.tagName === "A" &&
      typeof node.getAttribute === "function" &&
      typeof node.getAttribute("href") === "string" &&
      (role === undefined || node.getAttribute("data-role") === role)
    ) {
      found.push(node);
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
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

export { allTexts, elementText, renderedIncludes } from "../../ws3-offline/helpers/env.mjs";

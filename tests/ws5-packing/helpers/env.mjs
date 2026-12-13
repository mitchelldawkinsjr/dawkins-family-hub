// Travel M2 WS5 test harness. Extends the safety-center shim with the packing
// list and family-notice elements. A missing element is a no-op in app.js, so
// the earlier travel suites keep passing without these ids.

import { createElement } from "../../travel/helpers/browser-env.mjs";
import { createSafetyEnv } from "../../ws4-safety/helpers/env.mjs";

export const PACKING_ELEMENT_IDS = [
  "announcements",
  "announcements-mode",
  "announcements-list",
  "announcement-form",
  "announcement-text",
  "announcement-note",
  "packing-sheet",
  "packing-list",
  "packing-hint",
  "packing-form",
  "packing-label",
  "packing-category",
  "packing-assignee",
  "packing-note",
];

export function createPackingEnv(options) {
  const env = createSafetyEnv(options);
  for (const id of PACKING_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }
  return env;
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

export function packingCheckbox(env, recordId) {
  return (
    findNodes(
      env.elementRegistry.get("packing-list"),
      (node) =>
        node.tagName === "INPUT" &&
        typeof node.getAttribute === "function" &&
        node.getAttribute("data-record-id") === recordId &&
        node.getAttribute("data-action") === "toggle"
    )[0] || null
  );
}

export function packingAssign(env, recordId) {
  return (
    findNodes(
      env.elementRegistry.get("packing-list"),
      (node) =>
        node.tagName === "SELECT" &&
        typeof node.getAttribute === "function" &&
        node.getAttribute("data-record-id") === recordId &&
        node.getAttribute("data-action") === "assign"
    )[0] || null
  );
}

export function noticeArticles(env) {
  return findNodes(
    env.elementRegistry.get("announcements-list"),
    (node) => node.tagName === "ARTICLE" && node.className === "notice"
  );
}

export function setValue(env, id, value) {
  const node = env.elementRegistry.get(id);
  if (!node) throw new Error(`no element #${id}`);
  node.value = value;
  return node;
}

export { allTexts, elementText, renderedIncludes } from "../../ws3-offline/helpers/env.mjs";

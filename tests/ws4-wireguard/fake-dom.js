import { SERVICE_ELEMENT_IDS } from "../../web/services-view.js";

/**
 * Tiny DOM stand-in for the WS4 renderer. It supports exactly the surface the
 * view uses: getElementById, createElement, textContent, className, hidden,
 * disabled, value, append, and replaceChildren. No HTML parsing, so a test
 * asserting `textContent` is genuinely asserting that no markup was interpreted.
 */
function makeElement(tagName, id) {
  return {
    tagName,
    id: id ?? "",
    children: [],
    textContent: "",
    className: "",
    hidden: false,
    disabled: false,
    value: "",
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
  };
}

export function createFakeDocument() {
  const elements = new Map();
  for (const id of Object.values(SERVICE_ELEMENT_IDS)) {
    elements.set(id, makeElement("div", id));
  }

  const document = {
    getElementById: (id) => elements.get(id) ?? null,
    createElement: (tagName) => makeElement(tagName),
  };

  return { document, elements };
}

/** Concatenate the text content of a node and its descendants. */
export function textOf(node) {
  if (!node) return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  const children = Array.isArray(node.children)
    ? node.children.map(textOf).join(" ")
    : "";
  return [own, children].filter((part) => part !== "").join(" ");
}

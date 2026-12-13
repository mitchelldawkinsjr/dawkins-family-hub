// WS7 release-acceptance harness.
//
// One browser shim that carries every travel stream's element ids so a single
// app boot can render the itinerary, wallet, safety center, connectivity sheet,
// packing list and notices. It extends the packing harness (itself the safety,
// wallet and itinerary chain) and adds the WS6 connection ids plus the real
// window online/offline event target.

import { createElement } from "../../travel/helpers/browser-env.mjs";
import { createPackingEnv } from "../../ws5-packing/helpers/env.mjs";
import { CONNECTION_ELEMENT_IDS } from "../../ws6-starlink/helpers/env.mjs";

export function createReleaseEnv(options) {
  const env = createPackingEnv(options);
  for (const id of CONNECTION_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }

  const windowHandlers = new Map();
  env.window.addEventListener = (type, handler) => {
    const list = windowHandlers.get(type) ?? [];
    list.push(handler);
    windowHandlers.set(type, list);
  };
  env.window.removeEventListener = (type, handler) => {
    const list = windowHandlers.get(type) ?? [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
    windowHandlers.set(type, list);
  };
  env.dispatchWindow = (type) => {
    for (const handler of windowHandlers.get(type) ?? []) handler({ type });
  };
  env.windowHandlers = windowHandlers;
  return env;
}

export {
  allTexts,
  elementText,
  renderedIncludes,
  setValue,
} from "../../ws5-packing/helpers/env.mjs";

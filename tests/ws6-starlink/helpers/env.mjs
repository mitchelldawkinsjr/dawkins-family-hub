// WS6 test harness: extends the WS4 safety-center shim with the connection
// sheet and the planned-uplink control. The base shims are shared with the
// travel/WS1/WS2/WS3/WS4 suites; this file only registers the extra ids and
// adds window online/offline dispatch so the real app.js event path is used.

import { createElement } from "../../travel/helpers/browser-env.mjs";
import { createSafetyEnv } from "../../ws4-safety/helpers/env.mjs";

export const CONNECTION_ELEMENT_IDS = [
  "connection-sheet",
  "connection-title",
  "connection-summary",
  "connection-hint",
  "connection-lan",
  "connection-wan",
  "connection-internet",
  "connection-uplink",
  "connection-provider",
  "connection-local",
  "connection-deps",
  "connection-checked",
  "connection-refresh",
  "trip-uplink",
];

export function createStarlinkEnv(options) {
  const env = createSafetyEnv(options);
  for (const id of CONNECTION_ELEMENT_IDS) {
    if (!env.elementRegistry.has(id)) {
      env.elementRegistry.set(id, createElement("div", env.elementRegistry));
    }
  }

  // The shared browser shim has no window event target. Add just enough for
  // the real online/offline handlers, and remember them for the test dispatch.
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
  findAction,
  findNodes,
  renderedIncludes,
  setValue,
} from "../../ws4-safety/helpers/env.mjs";

// Test-only browser environment shim. Lets the REAL browser entry point
// (web/travel/app.js) and service worker (web/travel/sw.js) run under
// node:test: localStorage, Cache API, DOM subset, navigator and fetch are
// injectable so tests can go offline by swapping fetch for one that fails.

export const ELEMENT_IDS = [
  "net-status",
  "sync-status",
  "offline-note",
  "enroll-section",
  "enroll-form",
  "enroll-code",
  "device-name",
  "enroll-error",
  "passcode-section",
  "passcode-form",
  "passcode-input",
  "session-status",
  "trips-section",
  "trips",
  "compose-section",
  "entry-form",
  "entry-trip",
  "entry-text",
  "entry-note",
  "trip-form",
  "trip-title",
  "trip-destination",
  "trip-start",
  "trip-note",
];

export function createElement(tagName, registry = new Map()) {
  const element = {
    tagName: String(tagName).toUpperCase(),
    children: [],
    attrs: {},
    style: {},
    hidden: false,
    value: "",
    className: "",
    _text: "",
    _listeners: {},
    set textContent(value) {
      element._text = String(value);
      element.children = [];
    },
    get textContent() {
      return element._text + element.children.map((child) => child.textContent).join("");
    },
    appendChild(child) {
      element.children.push(child);
      return child;
    },
    replaceChildren(...children) {
      element.children = [...children];
      if (children.length === 0) element._text = "";
    },
    setAttribute(name, value) {
      element.attrs[name] = String(value);
      if (name === "id") registry.set(String(value), element);
    },
    getAttribute(name) {
      return name in element.attrs ? element.attrs[name] : null;
    },
    addEventListener(type, handler) {
      element._listeners[type] = handler; // one handler per type: latest boot wins
    },
    dispatch(type, event = { preventDefault() {} }) {
      const handler = element._listeners[type];
      if (typeof handler !== "function") throw new Error(`no ${type} handler on ${element.tagName}`);
      return handler(event);
    },
  };
  return element;
}

function cacheKeyOf(request) {
  const href = typeof request === "string" ? request : request.url;
  return new URL(href).href; // sw.js strips search/hash itself before matching
}

export function createBrowserEnv({ fetchImpl, online = true, quotaChars = 5_000_000, baseUrl } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("fetchImpl required");

  const elementRegistry = new Map();
  for (const id of ELEMENT_IDS) elementRegistry.set(id, createElement("div", elementRegistry));
  const makeEl = (tag) => createElement(tag, elementRegistry);

  const storageMap = new Map();
  const localStorage = {
    getItem(key) {
      return storageMap.has(key) ? storageMap.get(key) : null;
    },
    setItem(key, value) {
      const str = String(value);
      const used = [...storageMap.values()].reduce((sum, v) => sum + v.length, 0);
      if (used + str.length > quotaChars) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      storageMap.set(String(key), str);
    },
    removeItem(key) {
      storageMap.delete(key);
    },
    clear() {
      storageMap.clear();
    },
  };

  const cacheStores = new Map(); // name -> Map(href -> Response)
  const caches = {
    open(name) {
      if (!cacheStores.has(name)) cacheStores.set(name, new Map());
      return {
        async put(request, response) {
          cacheStores.get(name).set(cacheKeyOf(request), response.clone());
        },
        async match(request) {
          const hit = cacheStores.get(name).get(cacheKeyOf(request)) ?? null;
          return hit ? hit.clone() : null; // Cache API responses are re-readable
        },
        async addAll(requests) {
          for (const request of requests) {
            const response = await fetchImpl(typeof request === "string" ? request : request.url, {
              method: "GET",
            });
            cacheStores.get(name).set(cacheKeyOf(request), response.clone());
          }
        },
        async delete(request) {
          return cacheStores.get(name).delete(cacheKeyOf(request));
        },
      };
    },
    async keys() {
      return [...cacheStores.keys()];
    },
    async delete(name) {
      return cacheStores.delete(name);
    },
    async match(request) {
      for (const store of cacheStores.values()) {
        const hit = store.get(cacheKeyOf(request));
        if (hit) return hit.clone();
      }
      return null;
    },
  };

  const document = {
    createElement: makeEl,
    createTextNode: (text) => {
      const el = makeEl("#text");
      el.textContent = text;
      return el;
    },
    getElementById: (id) => elementRegistry.get(id) ?? null,
    body: makeEl("body"),
  };

  const swRegistrations = [];
  const window = {
    isSecureContext: true,
    localStorage,
    navigator: {
      onLine: online,
      serviceWorker: {
        async register(scriptUrl, options) {
          const registration = { scriptUrl, options, scope: "./" };
          swRegistrations.push(registration);
          return registration;
        },
      },
    },
    __dfhTravelBooted: false,
  };

  const wiredEvents = [];
  const selfTarget = {
    location: new URL(`${baseUrl}/sw.js`),
    addEventListener(type) {
      wiredEvents.push(type);
    },
  };

  function install() {
    globalThis.window = window;
    globalThis.document = document;
    globalThis.fetch = fetchImpl;
    globalThis.caches = caches;
    globalThis.self = selfTarget;
    if (baseUrl) globalThis.location = new URL(baseUrl);
  }

  function setFetch(next) {
    globalThis.fetch = next;
  }

  function uninstall() {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.fetch;
    delete globalThis.caches;
    delete globalThis.self;
    delete globalThis.location;
  }

  return {
    window,
    document,
    localStorage,
    storageMap,
    caches,
    cacheStores,
    elementRegistry,
    wiredEvents,
    swRegistrations,
    install,
    setFetch,
    uninstall,
    dispatch: (id, type, event = { preventDefault() {} }) => {
      const el = elementRegistry.get(id);
      if (!el) throw new Error(`no element #${id}`);
      return el.dispatch(type, event);
    },
  };
}

// Text of a leaf element (set via textContent).
export function elementText(env, id) {
  const el = env.elementRegistry.get(id);
  return el ? el.textContent : "";
}

// All leaf texts inside a container (in document order).
export function subtreeTexts(env, id) {
  const el = env.elementRegistry.get(id);
  if (!el) return [];
  const out = [];
  const walk = (node) => {
    if (node.children.length === 0) {
      if (node._text) out.push(node._text);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(el);
  return out;
}

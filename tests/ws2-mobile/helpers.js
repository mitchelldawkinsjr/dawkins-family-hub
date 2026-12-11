import http from "node:http";

/**
 * A minimal browser-like cookie jar for the dashboard API client. Node's fetch
 * does not persist cookies, so tests replay the `hub_session` cookie exactly
 * as a browser would.
 */
export function createCookieFetch() {
  let cookie = null;

  const fetchImpl = async (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (cookie) headers.set("cookie", cookie);
    const response = await fetch(url, { ...options, headers });

    const rawCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);
    for (const raw of rawCookies) {
      const [pair, ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      if (separator === -1) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name !== "hub_session") continue;
      const expired = attributes.some((attribute) => {
        const [key, rawValue] = attribute.trim().split("=");
        return key.toLowerCase() === "max-age" && Number(rawValue) === 0;
      });
      cookie = value === "" || expired ? null : `${name}=${value}`;
    }
    return response;
  };

  return {
    fetchImpl,
    getCookie: () => cookie,
    setCookie: (value) => {
      cookie = value;
    },
    clearCookie: () => {
      cookie = null;
    },
  };
}

export function rawHttpRequest(baseUrl, rawPath, { method = "GET", headers = {} } = {}) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: rawPath,
        method,
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

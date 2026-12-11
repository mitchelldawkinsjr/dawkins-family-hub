# WS2 — mobile dashboard and Wi-Fi QR

Vanilla HTML/CSS/JS, no build step, no runtime dependency, no CDN. The bundle is
served from the router's LAN service alongside the WS1 API, so the browser
talks to `/api/*` on the same origin.

## What is here

| File | Purpose |
| --- | --- |
| `index.html` | Dashboard shell: sign-in, router facts, Wi-Fi status, share card |
| `styles.css` | Mobile-first layout, dark mode, print sheet for the QR |
| `app.js` | DOM wiring only; every security decision lives in `dashboard.js` |
| `dashboard.js` | Session-gated state machine, credential validation, QR authorization, secret clearing |
| `api.js` | Same-origin API client; CSRF token in memory; no storage, no logging |
| `network.js` | WS3 model: strict response validation, LAN/WAN/internet summary, per-interface traffic deltas with reset detection, session-gated monitor |
| `network-view.js` | WS3 DOM renderer for the network and traffic cards (`textContent` only) |
| `wifi-qr.js` | `WIFI:` payload escaping, dependency-free QR encoder (versions 1-10), SVG renderer |
| `serve.mjs` | Local preview: static allowlist + the real WS1 app on loopback |

## Run it

```sh
HUB_ADMIN_USER=admin \
HUB_ADMIN_PASSWORD='choose-a-local-password' \
PREVIEW_PORT=8788 \
node web/serve.mjs
```

Open <http://127.0.0.1:8788>. The preview binds loopback only. It serves an
explicit file allowlist and delegates `/api/*` and `/healthz` to the real WS1 app
(`server/app.js`), so the session, CSRF, LAN guard, and allowlist behaviour are
the production ones.

To exercise the reveal flow before the firmware stream wires a real credential
read, run the demo contract fixture:

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
PREVIEW_WIFI_SSID='Mock-Family' PREVIEW_WIFI_PASSWORD='demo-passphrase' \
node tests/ws2-mobile/demo.mjs
```

The fixture is only enabled by that explicit injection. `node web/serve.mjs`
never exposes a credential operation.

To exercise the WS3 network and traffic cards before the wiring stream
implements the operations, run the network demo fixture:

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws3-network/demo.mjs

# Poll three times, print the computed deltas/resets, then exit.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws3-network/demo.mjs --check
```

The demo injects in-memory `network.status` / `network.traffic` providers into
the same preview harness. They are never enabled by `node web/serve.mjs`.

## WS3 — network status and traffic

The browser never reads router state directly. Every reading is an allowlisted
read operation through `api.runOperation`, so it carries the session cookie and
`x-csrf-token` and is gated by the fresh capability probe.

### Integration contract (owned by the wiring stream)

```
POST /api/operations/network.status      (session + x-csrf-token required)
200 { "operation": "network.status",
      "result": {
        "observedAt": "2026-12-11T20:00:00.000Z",
        "uptimeSeconds": 3600,
        "lan": { "status": "up", "ipv4": "192.168.8.1",
                 "netmask": "255.255.255.0",
                 "dhcpEnabled": true, "dhcpLeases": 4 },
        "wan": { "status": "up", "ipv4": "203.0.113.7",
                 "protocol": "dhcp", "uptimeSeconds": 3500 },
        "internet": { "status": "online", "latencyMs": 18,
                      "checkedAt": "2026-12-11T20:00:00.000Z" },
        "clients": {
          "dhcp": [ { "hostname": "kid-tablet", "ipv4": "192.168.8.112",
                      "interface": "wlan", "leaseSeconds": 4300 } ],
          "wireless": [ { "hostname": "tv", "ipv4": "192.168.8.120",
                          "band": "5GHz", "signalDbm": -52,
                          "connectedSeconds": 900 } ]
        }
      } }

POST /api/operations/network.traffic     (session + x-csrf-token required)
200 { "operation": "network.traffic",
      "result": {
        "observedAt": "2026-12-11T20:00:00.000Z",
        "uptimeSeconds": 3600,
        "interfaces": [
          { "id": "wan",  "rxBytes": 123456, "txBytes": 98765 },
          { "id": "lan",  "rxBytes": 654321, "txBytes": 123456 },
          { "id": "wlan", "rxBytes": 111111, "txBytes": 222222 }
        ]
      } }
```

Rules the client relies on:

- `lan.status` / `wan.status` are `"up" | "down"`; `internet.status` is
  `"online" | "offline" | "unknown"`. Internet reachability must be measured
  independently of LAN/WAN link state.
- Counters are non-negative safe integers. Interfaces are identified by
  `wan`, `lan`, `wlan`, or `guest`; the client labels them itself.
- No MAC addresses, credentials, or tokens. Client hostnames/IPs are shown only
  inside the authenticated page and never logged.
- Operations take no request arguments. The server ignores the body.
- Until the operations and capability entries exist in `server/operations.js`
  (wiring stream), the real preview returns `404 operation_not_found`; the card
  says "not available on this firmware" and the Router/Wi-Fi cards keep working.

### Behaviour

1. **Session-gated.** `createNetworkMonitor` returns `authentication_required`
   without calling the API unless the dashboard's server-confirmed phase is
   `ready`. A stale poll timer cannot produce an unauthenticated request.
2. **Fail closed.** `401`, missing/invalid CSRF, unknown operation, unsupported
   capability, probe failure, and malformed responses are normalized. The
   network card degrades to "unavailable"; a previously good reading is kept
   and marked stale rather than replaced with unverified data.
3. **Internet offline is not LAN offline.** The headline and detail distinguish
   "family network is down" (LAN down) from "internet is offline" (LAN up,
   local media still working) and "no internet link detected" (WAN down).
4. **Traffic deltas.** Each sample computes rx/tx deltas per interface from the
   previous sample. A decreasing counter, a decreasing uptime (reboot), or a
   backwards clock marks a reset: the interval shows `—` instead of a negative
   rate, the reset count increments, and the new sample becomes the baseline.
   Interfaces are independent, so a WAN reset does not disturb LAN/Wi-Fi.
5. **Bounded rendering.** At most 64 clients are rendered; malformed leases are
   dropped; unknown traffic interfaces are ignored; non-integer counters reject
   the snapshot. All text is written with `textContent`.

## Security invariants

1. **No public QR.** The dashboard starts signed out. `/api/session` must return
   `200` before any status call, credential call, or QR render. `generateQr()`
   repeats a fresh server session check immediately before encoding, so a
   revoked session cannot produce a scannable secret.
2. **Authenticated, CSRF-protected reveal.** A firmware credential can only come
   from an allowlisted read operation (`wifi.credentials`) called through the
   WS1 pipeline with the session cookie and `x-csrf-token`. Missing session
   (`401`), bad CSRF (`403`), unknown operation (`404`), unsupported capability
   (`409`), and unreachable firmware (`503`) all fail closed.
3. **Substituted evidence is rejected.** A credential whose `ssid` differs from
   the authenticated `wifi.status` result is discarded. The password must be a
   string that `buildWifiPayload` accepts; invalid security types, empty or
   malformed passphrases are never rendered.
4. **No secret caching or logging.** The password lives in a module-local
   variable only. The app never uses `localStorage`, `sessionStorage`,
   `indexedDB`, `document.cookie`, the URL, or `console`. It is cleared on hide,
   sign-out, session loss, SSID change, security/hidden change, tab hide, and
   after 60 seconds.
5. **Escaping.** `WIFI:` metacharacters `\ ; , " :` are backslash-escaped.
   Control characters are rejected (the format is line-oriented). SSID is capped
   at 32 UTF-8 bytes; WPA passphrases at 8-63 characters or 64 hex digits.
6. **QR is local.** `createQrMatrix` is a byte-mode QR encoder (versions 1-10,
   ECC L/M/Q/H) with Reed-Solomon interleaving and mask selection. `qrToSvg`
   emits numeric module geometry only — the payload is never placed in the DOM
   as text or attributes. Nothing is uploaded.
7. **LAN only.** `serve.mjs` refuses any bind other than loopback. The WS1 app
   keeps its own socket-peer LAN guard for every request.

## Integration contract (owned by the wiring stream)

The current WS1 service exposes `system.status`, `wifi.status`, and
`wifi.restart`. It does **not** expose a Wi-Fi credential read, so reveal shows
"not available on this firmware" and the operator can enter the passphrase
locally to build the QR.

To make the reveal live, the wiring stream must add one read-only allowlisted
operation. The client already expects exactly this shape:

```
POST /api/operations/wifi.credentials      (session + x-csrf-token required)
200 { "operation": "wifi.credentials",
      "result": { "ssid": "<current ssid>",
                  "security": "WPA" | "WEP" | "nopass",
                  "password": "<passphrase>",
                  "hidden": false } }
```

Requirements:

- a new adapter contract method with no request-supplied arguments;
- a capability probe entry and `operations.js` allowlist row, so the fresh probe
  gates it like every other operation;
- the returned SSID must be read from the same live source as `wifi.status`;
- failures stay normalized (`401`/`403`/`404`/`409`/`502`/`503`) and are never
  echoed to the page.

Static serving: mount `index.html`, `styles.css`, `app.js`, `api.js`,
`dashboard.js`, `network.js`, `network-view.js`, and `wifi-qr.js` on the same
origin as `/api/*`. Do not serve `serve.mjs` or anything outside that list. Keep
the `no-store` and CSP headers from `web/serve.mjs`.

## Tests

```sh
node --test tests/ws2-mobile/*.test.js
node --test tests/ws3-network/*.test.js
npm test
npm run build
```

Coverage:

- payload escaping round-trips hostile SSIDs/passwords; open/hidden networks;
  SSID and passphrase limits; control-character rejection;
- QR geometry, finder/timing patterns, version selection, deterministic golden
  vectors, and "SVG never contains the secret";
- controller auth gating: unauthenticated reveal/QR, revoked session, stale
  CSRF, substituted credentials, SSID change, sign-out/hide clearing;
- real HTTP entry point: preview static allowlist and traversal refusals, live
  WS1 status calls, credential `404` fail-closed with no adapter call, and an
  end-to-end reveal + QR against the contract fixture;
- WS3 status validation, LAN/WAN/internet distinction (internet offline with
  LAN up), client bounds, attempted substituted/malformed evidence, traffic
  deltas, counter resets, reboot detection, per-interface independence, and
  unauth/missing-CSRF refusals that assert the network provider was never
  called;
- static checks: no storage, logging, eval, remote origins, or inline scripts.

QR output was also cross-checked against `qrcode@1.5.3`: forced masks 0-7
produced identical matrices across versions 1-10 in the generated corpus, and
`jsQR` decoded every generated symbol at every ECC level, including escaped and
Unicode payloads. Those tools are development-only and are not shipped.

## Hardware acceptance (owner-gated)

- Verify the stock firmware's Wi-Fi credential read on the real GL-MT3600BE
  before promoting an adapter (see `docs/FIRMWARE-PROBES.md`).
- Confirm the served dashboard renders on a phone at 320-430 px and the QR scans
  from the printed sheet.
- Confirm no WAN listener and that OEM administration still works.

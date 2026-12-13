# WS2 — mobile dashboard and Wi-Fi QR

Vanilla HTML/CSS/JS, no build step, no runtime dependency, no CDN. The bundle is
served from the router's LAN service alongside the WS1 API, so the browser
talks to `/api/*` on the same origin. The shared map of M1 files, routes,
configuration and test suites is [../docs/README.md](../docs/README.md).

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
| `services.js` | WS4 model: strict WireGuard/AdGuard/Tailscale validation, conflict detection, session-gated status and explicit toggles |
| `services-view.js` | WS4 DOM renderer for the remote-access and AdGuard cards (`textContent` only) |
| `family/index.html` | WS5 separate family portal: Cinema, USB storage and Little Sprouts instructions |
| `family/portal.js` | WS5 model: `media.status` validation, app instructions, session-gated read monitor |
| `family/portal-view.js` | WS5 DOM renderer for the family portal (`textContent` only) |
| `family/family.js` | WS5 page wiring; no admin controls, secrets or mutations |
| `family/family.css` | WS5 mobile and print layout |
| `wifi-qr.js` | `WIFI:` payload escaping, dependency-free QR encoder (versions 1-10), SVG renderer |
| `serve.mjs` | Local preview: static allowlist + the real WS1 app on loopback |
| `hub-service.mjs` | WS6 integrated LAN service: same static allowlist, real WS1 API, loopback/private-LAN bind only |
| `deploy.mjs` | WS6 reversible deployment: versioned releases, SHA-256 manifests, verified backups, health-checked update/rollback; dry run by default |

`web/travel/` is the separate travel companion PWA, not part of the router
dashboard bundle. Its M1 stream map — shared itinerary, offline wallet, safety
center and Starlink connectivity — is in
[../docs/README.md](../docs/README.md#travel-m1--core-travel-tools), its M2
family-organization map (packing checklists and one-way notices) is in
[../docs/README.md](../docs/README.md#travel-m2--family-organization), and its
suites run through the same `npm test` entry point.

`web/travel-release.mjs` is the travel M3 release manifest. It covers exactly
the PWA files the travel service serves plus the runtime service modules, checks
the service-worker precache, scans the shipped text for secret material, and can
run the read-only preflight against a candidate origin. It never deploys or
writes inside the repository unless `--write` names a path. See
[../docs/travel/release-acceptance.md](../docs/travel/release-acceptance.md).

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

## WS6 — integrated LAN service and reversible deployment

`hub-service.mjs` is the deployed entry point. It mounts the same exact static
allowlist as the preview and delegates `/api/*` and `/healthz` to the real WS1
pipeline. It adds no preview provider, no generic operation and no shell path.

```sh
# Loopback (default).
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node web/hub-service.mjs

# Private LAN opt-in: use a private literal, never 0.0.0.0 or ::.
HUB_HOST=192.168.8.1 HUB_ALLOW_LAN_BIND=true \
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node web/hub-service.mjs
```

Bind rules: loopback is always allowed; a private LAN literal requires
`HUB_ALLOW_LAN_BIND=true`; `0.0.0.0`, `::`, hostnames and public addresses are
refused before `listen()`. The adapter is mock-only, so this process cannot
write router state.

`deploy.mjs` stages the reference bundle as versioned releases:

```sh
node web/deploy.mjs install --root /srv/family-hub          # dry run
node web/deploy.mjs install --root /srv/family-hub --apply
node web/deploy.mjs update --root /srv/family-hub --apply \
  --health-url http://127.0.0.1:8787/healthz
node web/deploy.mjs rollback --root /srv/family-hub --apply
node web/deploy.mjs uninstall --root /srv/family-hub --apply
node web/deploy.mjs status --root /srv/family-hub
```

Every write is opt-in (`--apply`). Each release has a `manifest.json`; each
backup has a verified `backup.json` with its previous release and file hashes. A
failing health check restores the previous release automatically. `uninstall`
removes only managed files and keeps `config/hub.env` and backups. The tool
writes `firewall/lan-scope.txt` for the owner and never applies firewall rules.
See [../docs/WS6-RELEASE.md](../docs/WS6-RELEASE.md).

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

To exercise the WS4 remote-access and AdGuard cards before the wiring stream
implements the operations, run the WS4 fixture:

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws4-wireguard/demo.mjs

# Sign in, read status, toggle WireGuard and AdGuard, select an exit node,
# print the computed conflicts, then exit.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws4-wireguard/demo.mjs --check
```

The fixture is a loopback-only, in-memory simulator. It is never enabled by
`node web/serve.mjs` and never reads or writes a router.

To exercise the WS5 family portal (Cinema, USB storage, Little Sprouts) before
the wiring stream implements `media.status`, run the family fixture:

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
PREVIEW_PORT=8788 node web/serve.mjs
# open <http://127.0.0.1:8788/family/>

# Or sign in, read, render and assert the whole portal, then exit.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws5-family/demo.mjs --check
```

Without an injected `mediaProvider`, `/family/` still shows every instruction
and reports live storage as unavailable; `node web/serve.mjs` never injects a
provider.

## WS5 — Cinema and Little Sprouts family portal

`/family/` is a **separate read-only page** from the authenticated administrator
dashboard. It has no sign-in form, credential reveal, Wi-Fi QR payload, admin
action or mutation. The full contract and hardware acceptance are in
[../docs/WS5-FAMILY-PORTAL.md](../docs/WS5-FAMILY-PORTAL.md).

### Integration contract (fixed ids; wired only by a verified adapter)

```
POST /api/operations/media.status      (session + x-csrf-token required)
200 { "operation": "media.status",
      "result": {
        "available": true,
        "observedAt": "2026-12-11T20:00:00.000Z",
        "usb": {
          "state": "ready",
          "volumes": [
            { "label": "Cinema", "filesystem": "ext4",
              "totalBytes": 2000000000000,
              "freeBytes": 500000000000,
              "readOnly": false }
          ]
        },
        "cinema": {
          "smb":  { "available": true, "share": "Cinema" },
          "dlna": { "available": true, "name": "Beryl Cinema" }
        }
      } }
```

Rules the client relies on:

- `available: false` is a supported "this firmware does not expose the media
  overview" answer. The instructions stay usable and no share/server name is
  guessed.
- `usb.state` is `"ready" | "empty" | "unavailable"`. `ready` requires at least
  one volume; the other states must be empty. Byte counters are non-negative
  safe integers with `freeBytes <= totalBytes`, and `readOnly` is required.
- `cinema.smb.share` and `cinema.dlna.name` are required only when that
  transport says `available: true`.
- The operation takes **no request arguments**. The body is framed, size-checked
  and ignored; no share, path, command or service name is accepted from the
  page.
- The portal builds `smb://<page-host>/<share>` from the browser's own origin,
  never from a firmware-supplied URL.
- Add a capability entry so the fresh WS1 probe gates it. An unsupported
  operation returns `409 capability_unsupported` and the card fails closed.
- WS5 adds **no mutation operation**. SMB, DLNA, USB, the LAN firewall and the
  Little Sprouts game server are never started, stopped, restarted or edited.
- Mount `/family/` on the same origin as `/api/*` with the existing WS2/WS3
  modules. Do not serve `serve.mjs`.

### Behaviour

1. **Instructions first.** Kodi, Infuse, Roku and VLC steps are always visible;
   Roku uses DLNA because Roku Media Player does not browse SMB natively.
2. **Session-gated live data.** Without a server-confirmed session the page says
   **Locked** and calls no operation. With one, it reads `media.status` and the
   WS3 `network.status` through the WS1 pipeline.
3. **Offline vs LAN down.** WS3 connectivity distinguishes "internet is offline,
   the room and Cinema still work" from "the family Wi-Fi is down, so room
   discovery cannot work".
4. **Fail closed.** Malformed, inconsistent or substituted evidence is never
   rendered; a previous verified reading is kept and marked stale.
5. **Printed QR first.** The join card recommends printing the Wi-Fi QR from the
   dashboard. The portal itself never renders the password or QR payload.
6. **Text only.** Every firmware value is written with `textContent`; volumes are
   bounded and control characters are rejected.

## WS3 — network status and traffic

The browser never reads router state directly. Every reading is an allowlisted
read operation through `api.runOperation`, so it carries the session cookie and
`x-csrf-token` and is gated by the fresh capability probe.

### Integration contract (fixed ids; wired only by a verified adapter)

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

## WS4 — WireGuard, AdGuard Home and Tailscale

Remote access is **off by default**. The dashboard only displays firmware state
and only changes it after an explicit click. Nothing is enabled on load; the
page never supplies configuration, keys, tokens or endpoints.

### Integration contract (fixed ids; wired only by a verified adapter)

```
POST /api/operations/wireguard.status        (session + x-csrf-token required)
200 { "operation": "wireguard.status",
      "result": {
        "available": true,
        "enabled": false,
        "manageable": true,
        "interface": "wg0",
        "observedAt": "2026-12-11T20:00:00.000Z",
        "peers": [
          { "name": "phone", "latestHandshakeSeconds": 45,
            "rxBytes": 1024, "txBytes": 2048,
            "allowedIps": ["203.0.113.9/32"] }
        ]
      } }

POST /api/operations/wireguard.enable        (session + x-csrf-token required)
POST /api/operations/wireguard.disable       (session + x-csrf-token required)
200 { "operation": "wireguard.enable", "result": { "applied": true } }

POST /api/operations/adguard.status          (session + x-csrf-token required)
200 { "operation": "adguard.status",
      "result": {
        "available": true, "running": true, "protectionEnabled": true,
        "manageable": true, "totalQueries": 12000, "blockedQueries": 3456,
        "upstreamCount": 2, "version": "0.107.52",
        "observedAt": "2026-12-11T20:00:00.000Z" } }

POST /api/operations/adguard.protection.enable
POST /api/operations/adguard.protection.disable
200 { "operation": "adguard.protection.disable", "result": { "applied": true } }

POST /api/operations/tailscale.status        (session + x-csrf-token required)
200 { "operation": "tailscale.status",
      "result": {
        "available": true, "running": true, "authenticated": true,
        "backendState": "Running", "ipv4": "100.101.102.103",
        "exitNode": null,
        "exitNodes": [
          { "key": "nAbCd1234", "name": "home-server", "location": "Office" }
        ],
        "observedAt": "2026-12-11T20:00:00.000Z" } }

POST /api/operations/tailscale.exit.select   body: { "nodeKey": "nAbCd1234" }
POST /api/operations/tailscale.exit.clear    body: {}
200 { "operation": "tailscale.exit.select",
      "result": { "applied": true } }
```

Rules the client relies on:

- `available: false` is a supported answer for "this firmware does not expose
  the service". It is rendered as unavailable, never as "off".
- `manageable: false` disables the toggle. The client never guesses an
  interface or service name.
- WireGuard peer rows are optional. `allowedIps` are CIDRs; the client detects
  full-tunnel (`0.0.0.0/0`, `::/0`) and private-route peers locally for
  warnings. Peer public keys, endpoints, private keys and preshared keys must
  **not** be returned.
- AdGuard `manageable` means **DNS filtering** can be toggled. The operation
  must never stop the DNS listener or DHCP integration: family devices must
  keep resolving names on the LAN. If the verified firmware only supports a
  whole-service stop/start, the wiring stream must report the capability as
  unsupported instead of shipping it.
- Tailscale `ipv4` must be a CGNAT address in `100.64.0.0/10` when
  `authenticated` is true; anything else is refused as substituted evidence.
  `exitNodes[].key` is a bounded alphanumeric identifier (1-64 characters).
  **Exit-node contract (decision):** every operation id is fixed. Exit-node
  selection is the single id `tailscale.exit.select` with a schema-checked body
  of exactly `{ "nodeKey": "<1-64 alphanumerics>" }`; any other shape (extra
  fields, wrong type, bad characters) is refused with `400 invalid_body`
  before any provider runs. There is no dynamic or prefix-matched operation id,
  so the allowlist stays an exact-id map. The client sends a key only if it
  appeared in the latest verified status. The wiring stream must let this one
  operation declare a body schema in `server/operations.js` (the dispatcher
  currently drops bodies for all operations; every other operation keeps
  ignoring them) and the adapter must re-verify the key against a **fresh
  status probe** before applying it, failing closed if it is no longer an
  offered exit node. Never forward the key unchecked. The preview server
  (`web/serve.mjs`) implements exactly this.
- No authentication tokens, API keys, auth URLs, private keys, preshared keys or
  peer endpoints. The UI never displays a Tailscale login URL.
- Every operation takes no request body. The body is framed, size-checked, and
  ignored. `nodeKey` is the only path parameter and is pattern-checked before
  any provider runs.
- Add a capability entry per operation, so the fresh WS1 probe gates it. An
  unsupported operation returns `409 capability_unsupported`; unknown firmware
  interfaces must fail closed.

### Behaviour

1. **Session-gated.** `createServiceMonitor` reads the dashboard's
   server-confirmed phase. Signed out, every read and toggle returns
   `authentication_required` without calling the API.
2. **Explicit and confirmed.** Toggles use fixed `enable`/`disable` operations.
   After a mutation the monitor re-reads the status and reports the change only
   when the fresh reading agrees. A failed confirmation is surfaced; the old
   reading is never flipped optimistically.
3. **Safe conflict detection.** An active Tailscale exit node and an enabled
   WireGuard interface conflict: enabling WireGuard is refused, and selecting
   an exit node while WireGuard is on is refused, both **before** a provider is
   called. Disabling either path is always allowed. Dual remote access and
   private/full-tunnel WireGuard routes are shown as warnings.
4. **LAN preserved.** AdGuard toggles filtering only. WireGuard/exit-node
   warnings explain that family LAN traffic stays local. No action changes the
   LAN firewall, DHCP, SMB or DLNA.
5. **Bounded and text-only.** At most 32 peers and 32 exit nodes are rendered.
   Every value is written with `textContent`; malformed evidence is discarded.

### Hardware acceptance (owner-gated)

Capture the probes in `docs/FIRMWARE-PROBES.md` (WireGuard, AdGuard Home,
Tailscale) before promoting a live adapter. In particular, verify that AdGuard
filtering can be toggled without stopping LAN DNS, and that
`tailscale status --json` yields a stable node identifier suitable for the
allowlisted operation id. Confirm OEM administration and LAN media still work
after every toggle.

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
8. **No remote-access secrets.** WS4 state carries only status fields. API
   tokens, Tailscale auth tokens and auth URLs, WireGuard private/preshared keys
   and peer endpoints are dropped during validation and never rendered. Remote
   access is only changed by an explicit toggle, and an exit node plus WireGuard
   is refused rather than silently combined.
9. **Family portal is read-only.** `/family/` never reveals the Wi-Fi password,
   a QR payload, an administrator control or a mutation. It has one allowlisted
   read (`media.status`) plus the WS3 network read, both behind the session and
   CSRF guard. Malformed or substituted storage evidence is discarded, and the
   portal never starts, stops or restarts SMB, DLNA, USB or the Little Sprouts
   game server.

## Integration contract (fixed ids; wired only by a verified adapter)

The current WS1 service exposes `system.status`, `wifi.status`, and
`wifi.restart`. It does **not** expose a Wi-Fi credential read, so reveal shows
"not available on this firmware" and the operator can enter the passphrase
locally to build the QR. WS6 mounts the dashboard and family portal behind the
integrated LAN service, but it deliberately does not invent firmware interfaces:
the real pipeline answers `404 operation_not_found` for every documented id that
is not in `server/operations.js`.

To make the reveal live, a verified firmware adapter must add one read-only
allowlisted operation. The client already expects exactly this shape:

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
`dashboard.js`, `network.js`, `network-view.js`, `services.js`,
`services-view.js`, `wifi-qr.js`, and the `family/` page with `family.css`,
`family.js`, `portal.js` and `portal-view.js` on the same origin as `/api/*`. Do
not serve `serve.mjs`, `hub-service.mjs`, `deploy.mjs` or anything outside that
list. Keep the `no-store` and CSP headers from `web/serve.mjs`.
[`hub-service.mjs`](hub-service.mjs) implements exactly this allowlist; the WS6
release demo exercises it end to end.

## Tests

```sh
node --test tests/ws2-mobile/*.test.js
node --test tests/ws3-network/*.test.js
node --test tests/ws4-wireguard/*.test.js
node --test tests/ws5-family/*.test.js
node --test tests/ws6-release/*.test.js
node web/travel-release.mjs --check
node --test tests/ws7-release/*.test.mjs
node tests/ws6-release/demo.mjs --check
node tests/ws7-release/demo.mjs --check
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
- WS4 status validation for all three services, token/key stripping, CGNAT
  checks, bounded peers/exit nodes, explicit confirmed toggles, exit-node
  selection from verified evidence only, conflict enforcement, and real-HTTP
  refusals (no session, stale cookie, missing/wrong CSRF, wrong method, bad node
  key, malformed/oversized body) that assert the provider was never called;
- WS5 media validation (USB states, bounds, free/total consistency, read-only
  flag, SMB/DLNA availability, substituted evidence), app instructions for all
  four clients, offline-vs-LAN messaging, session gating with no provider call,
  real-HTTP refusals (no session, stale cookie, missing/wrong CSRF, wrong
  method, malformed/oversized body), static allowlist/CSP, and secret-free
  text-only rendering;
- static checks: no storage, logging, eval, remote origins, or inline scripts;
- WS6 integration: loopback/private-LAN bind validation, WAN/public bind refusal,
  real-HTTP authenticated success, unauth/CSRF/unknown-operation/capability
  refusals that assert the adapter was never called, static allowlist and
  traversal refusals, and no credential/body/peer logging;
- WS6 deployment: dry-run default, verified release manifests, versioned
  install/update, verified backups, automatic rollback on a failed health check,
  explicit rollback, owner-preserving uninstall, and a LAN-only firewall scope
  that refuses WAN sources and public binds.

QR output was also cross-checked against `qrcode@1.5.3`: forced masks 0-7
produced identical matrices across versions 1-10 in the generated corpus, and
`jsQR` decoded every generated symbol at every ECC level, including escaped and
Unicode payloads. Those tools are development-only and are not shipped.

## Hardware acceptance (owner-gated)

The full WS6 release checklist is in
[../docs/WS6-RELEASE.md](../docs/WS6-RELEASE.md#manual-hardware-acceptance-owner-gated).

- Verify the stock firmware's Wi-Fi credential read on the real GL-MT3600BE
  before promoting an adapter (see `docs/FIRMWARE-PROBES.md`).
- Confirm the served dashboard renders on a phone at 320-430 px and the QR scans
  from the printed sheet.
- Confirm no WAN listener and that OEM administration still works.
- For the family portal, capture the Storage and Cinema SMB/DLNA probes, then
  verify `/family/` with WAN removed: Cinema and Little Sprouts play, no service
  restart or configuration write, and no router secrets on the page.
- For WS6, verify install/update/rollback/uninstall with backups on an approved
  window, confirm the LAN-only firewall scope denies WAN, and confirm the OEM
  configuration is unchanged.

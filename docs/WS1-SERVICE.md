# WS1 service skeleton

The WS1 service is an **isolated reference implementation** used for automated
tests and local verification. It runs on a development machine with Node
built-ins only. It is **not installed on the router**, does not require Node or
Docker on the device, and never writes to live firmware. The adapter contract is
the portability boundary: a future firmware-side implementation must enforce the
same LAN guard, auth, CSRF, allowlist, and fail-closed capability checks.

## Request pipeline

```
browser / curl
      |
      v
LAN guard (socket peer only)  -> 403 for public/WAN peers
      |
      v
route  ->  session cookie  ->  CSRF token  ->  allowlist lookup
      |                        (mutations)          |
      |                                             v
      |                                   fresh capability probe
      |                                             |
      |                              not "supported" -> 409/503, stop
      |                                             |
      v                                             v
JSON response  <------------------------------  mock adapter (in-memory)
```

## Endpoints

| Method | Path | Session | CSRF | Purpose |
| --- | --- | --- | --- | --- |
| `GET` | `/healthz` | No | No | Liveness only; no secrets |
| `POST` | `/api/session` | No | No | Sign in with `{ username, password }`; returns CSRF token and sets cookie |
| `GET` | `/api/session` | Yes | No | Session info and current CSRF token |
| `DELETE` | `/api/session` | Yes | Yes | Sign out and clear the cookie |
| `GET` | `/api/capabilities` | Yes | No | Fresh firmware probe result |
| `POST` | `/api/operations/:id` | Yes | Yes | Run one allowlisted operation |

Allowlisted operations in WS1:

| ID | Capability | Mutating | Adapter method |
| --- | --- | --- | --- |
| `system.status` | `system.status` | No | `readSystemStatus()` |
| `wifi.status` | `wifi.status` | No | `readWifiStatus()` |
| `wifi.restart` | `wifi.restart` | Yes (mock only) | `restartWifi()` |

Request bodies for operations are validated for JSON framing and size, then
**ignored**. No request value is forwarded to the adapter, so there is no
command or argument injection surface.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `HUB_ADAPTER` | `mock` | Only `mock` is accepted; anything else aborts startup |
| `HUB_HOST` | `127.0.0.1` | Loopback default; public/unspecified addresses refused |
| `HUB_ALLOW_LAN_BIND` | unset | Must be `true` to bind a private LAN literal such as `192.168.8.1` |
| `HUB_PORT` | `8787` | `0` requests an ephemeral port (useful for demos/tests) |
| `HUB_SESSION_TTL_MS` | `1800000` | 30 minutes |
| `HUB_MAX_BODY_BYTES` | `16384` | JSON body limit |
| `HUB_SECURE_COOKIE` | `false` | Set `true` when TLS terminates in front |
| `HUB_COOKIE_NAME` | `hub_session` | Letters, digits, `_`, `-` only |
| `HUB_LOGIN_MAX_ATTEMPTS` | `5` | Failed attempts per peer per window |
| `HUB_LOGIN_WINDOW_MS` | `60000` | Throttle window |
| `HUB_ADMIN_USER` | unset | Must be set with `HUB_ADMIN_PASSWORD` |
| `HUB_ADMIN_PASSWORD` | unset | Runtime only; never commit |

If both credential variables are absent, the service still starts but sign-in
returns `503 auth_not_configured`. Partial credentials are a startup error.

## Run it

```sh
npm ci
npm test
npm run build

HUB_ADMIN_USER=admin \
HUB_ADMIN_PASSWORD='choose-a-local-password' \
HUB_PORT=8787 \
npm start
```

The startup line reports the bound address and confirms `adapter=mock`.

### End-to-end curl example

```sh
BASE=http://127.0.0.1:8787
curl -s "$BASE/healthz"

# Sign in and keep the cookie; read the CSRF token from the JSON body.
curl -s -c cookies.txt -H 'content-type: application/json' \
  -d '{"username":"admin","password":"choose-a-local-password"}' \
  "$BASE/api/session"

CSRF=$(curl -s -b cookies.txt "$BASE/api/session" | node -pe 'JSON.parse(require("fs").readFileSync(0)).csrfToken')

curl -s -b cookies.txt "$BASE/api/capabilities"

curl -s -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'content-type: application/json' -d '{}' \
  "$BASE/api/operations/system.status"

curl -s -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'content-type: application/json' -d '{}' \
  "$BASE/api/operations/wifi.restart"
```

Expected refusals:

```sh
# No session -> 401
curl -s "$BASE/api/capabilities"

# No CSRF -> 403
curl -s -b cookies.txt -H 'content-type: application/json' -d '{}' \
  "$BASE/api/operations/wifi.restart"

# Unknown operation -> 404 and no adapter call
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'content-type: application/json' -d '{}' \
  "$BASE/api/operations/reboot"
```

## Tests

`npm test` uses Node's built-in test runner and a real HTTP server on an
ephemeral loopback port. Coverage includes:

- authenticated success for reads and a mock mutation through the real entry
  point;
- unauthenticated, missing-CSRF, wrong-CSRF, and expired-session refusals;
- unknown operation, unsupported capability, non-`supported` capability values,
  probe failure, and stale-capability evidence, each asserting the mutation
  callback was not called;
- hostile request bodies containing shell-looking strings, with assertions that
  the adapter received no arguments;
- malformed, oversized, and wrong-content-type payloads;
- LAN guard classification for loopback, RFC1918, ULA, link-local, IPv4-mapped,
  public, unspecified, and malformed addresses;
- startup refusal for non-mock adapters and WAN-capable bind addresses;
- static check that `server/` has no shell or dynamic-code execution path.

## Adding an operation

1. Add a method to the adapter contract in `server/adapters/contract.js` and a
   mock implementation in `server/adapters/mock.js`.
2. Add one entry to `server/operations.js` with a fixed `id`, `capability`, and
   an `execute` function that takes no request-supplied arguments.
3. Add a capability probe result for that capability (literal `supported` only
   when the firmware was actually verified).
4. Add positive and negative tests, including an unsupported-capability tripwire
   that proves the adapter method is not called.
5. Update `docs/FIRMWARE-PROBES.md` with the hardware evidence before enabling a
   live adapter.

## Deliberate non-goals

- No live firmware adapter, router deployment, or hardware write.
- No UI/dashboard (WS2 owns it).
- No persistence, TLS termination, reverse proxy, or WAN listener.
- No reuse of OEM admin sessions unless a future probe proves it is safe.

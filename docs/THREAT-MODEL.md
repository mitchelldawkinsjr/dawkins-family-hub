# WS1 threat model — firmware discovery and secure adapter foundation

Scope: the WS1 reference HTTP service, its authentication/CSRF/allowlist
pipeline, and the firmware adapter contract. WS1 ships **only an in-memory mock
adapter**; there is no live router deployment, no live firmware write path, and
no WAN listener.

## Assets

| Asset | Why it matters | WS1 handling |
| --- | --- | --- |
| Administrator session | Grants every privileged operation | Random token, `HttpOnly`, `SameSite=Strict`, in-memory expiry |
| CSRF token | Prevents cross-site mutation | Session-bound, required on logout and every operation |
| Wi-Fi credentials / QR payload | Joins devices to the family network | Out of WS1 scope (WS2); never logged or cached here |
| Router configuration | OEM admin and network stability | No live writes in WS1; adapter contract only |
| LAN services | Cinema SMB/DLNA and Little Sprouts play must work without WAN | No changes to SMB/DLNA or firewall in WS1 |
| Firmware availability | Bad writes can strand the router | Capability probe + allowlist + fail closed |

## Trust boundaries

1. **WAN ↔ router firewall.** The hub must not create a WAN listener. Binding is
   loopback by default; a private LAN bind requires explicit opt-in and a
   private/loopback literal address. `0.0.0.0`, `::`, and public addresses are
   refused at startup.
2. **LAN client ↔ hub service.** Only loopback, RFC1918, IPv6 ULA, and IPv6
   link-local peers are accepted. `X-Forwarded-For` and similar headers are
   ignored; the socket peer address is authoritative.
3. **Browser ↔ hub service.** Session cookie plus per-session CSRF token.
   Responses are `no-store` and carry `nosniff`, `DENY`, and `no-referrer`
   headers.
4. **Hub service ↔ firmware adapter.** Requests can reach only the fixed
   allowlist in `server/operations.js`. There is no generic command, argument
   list, or shell string. Adapter methods take no request-supplied parameters.
5. **Mock adapter ↔ live firmware.** Not connected in WS1. Any
   `HUB_ADAPTER` value other than `mock` aborts startup.

## Threats and controls

| ID | Threat | Control | Verified by |
| --- | --- | --- | --- |
| T1 | WAN-exposed admin listener | Loopback default; private-bind opt-in; public bind refused; LAN-only socket guard | `tests/config.test.js`, `tests/net.test.js` |
| T2 | Unauthenticated admin access | Session required on `/api/*` except sign-in and `/healthz` | `tests/service-auth.test.js` |
| T3 | CSRF mutation from a malicious page | Session-bound CSRF required on logout and every operation | `tests/service-auth.test.js` |
| T4 | Session theft / fixation | 256-bit random token, `HttpOnly`, `SameSite=Strict`, expiry, no client-supplied IDs | `tests/service-auth.test.js` |
| T5 | Command injection / arbitrary shell | Allowlist only; handlers ignore request bodies; server has no `child_process`, `eval`, or `new Function` | `tests/service-allowlist.test.js`, `tests/no-shell.test.js` |
| T6 | Unsupported or unknown firmware feature | Fresh capability probe; only literal `supported` proceeds; everything else 409 | `tests/service-allowlist.test.js`, `tests/firmware-discovery.test.js` |
| T7 | Stale or substituted capability evidence | Probe runs per operation; cached results never authorize | `tests/service-allowlist.test.js` ("stale supported evidence") |
| T8 | Credential or secret leakage | Credentials env-only; errors normalized; probe errors not echoed; no request-body logging | `tests/service-auth.test.js`, `tests/service-allowlist.test.js` |
| T9 | Brute-force sign-in | Per-peer failed-attempt limiter | `tests/service-auth.test.js` |
| T10 | Oversized or malformed requests | Bounded JSON body; 413/400 before adapter execution | `tests/service-allowlist.test.js` |
| T11 | Non-JSON or unsupported login payloads | `application/json` required on sign-in | `tests/service-auth.test.js` |

## Fail-closed matrix

| Condition | HTTP result | Adapter mutation called? |
| --- | --- | --- |
| Source is public/WAN | 403 `lan_only` | No |
| No session / expired session | 401 `authentication_required` | No |
| Missing or wrong CSRF token | 403 `csrf_invalid` | No |
| Unknown operation ID | 404 `operation_not_found` | No |
| Probe throws | 503 `firmware_unreachable` | No |
| Capability missing, `unknown`, or any value except `supported` | 409 `capability_unsupported` | No |
| Body malformed / oversized | 400 / 413 | No |
| Adapter method throws after gating | 502 `firmware_error` | It was attempted; error normalized |
| Admin credentials not configured | 503 `auth_not_configured` | No |

## Residual risks and out-of-scope items

- Sessions are in memory and vanish on restart. This is safe (users re-auth) but
  the router-side implementation needs a bounded, restart-aware store; that is
  owner-gated hardware work.
- Only the mock adapter exists. Every real firmware interface is **unverified**
  until the probes in `docs/FIRMWARE-PROBES.md` are captured on hardware.
- Plain HTTP on the LAN is the default; `HUB_SECURE_COOKIE=true` is available
  when TLS terminates in front of the service. WS1 does not ship TLS or a
  reverse proxy.
- Login throttling is per peer address and in-memory. It is not a complete
  denial-of-service defence for a hostile LAN device.
- Body size is bounded, but connection-count and slowloris limits are not
  implemented in WS1.
- Wi-Fi credential reveal, QR generation, and UI escaping are WS2 and must
  follow their own threat review.
- Hardware acceptance remains owner-gated. Agents must not write to a live
  router.

## Security invariants enforced in code

1. `loadConfig` refuses non-mock adapters and non-private bind addresses.
2. `isLanAddress` gates every HTTP request using the socket peer address only.
3. `requireSession` gates every `/api/*` route except sign-in.
4. `requireCsrf` gates logout and every operation.
5. `findOperation` is the only route from an HTTP request to an adapter method.
6. `probeFirmware` normalizes everything except literal `supported` to
   `unsupported`, including probe failures and malformed responses.
7. `tests/no-shell.test.js` fails if shell or dynamic-code execution enters
   `server/`.

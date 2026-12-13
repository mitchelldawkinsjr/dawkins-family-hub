# Travel companion threat model (V2 WS1)

Scope: the travel companion PWA (`web/travel/`) and its companion service
(`server/travel/`). Router administration, firmware updates and network
configuration are out of scope and must remain on their existing authenticated
OEM surfaces.

Assumptions:

- The family LAN is not hostile by default, but a compromised phone, guest
  device or browser tab on the LAN is in scope.
- The router's WAN interface is untrusted. No travel-companion listener may be
  reachable from it.
- The owner controls device enrollment and can revoke a lost device.
- The same person may use multiple devices, often offline, and edits may
  conflict.

## Assets

| Asset | Where it lives | Why it matters |
|-------|----------------|----------------|
| Trip/journal/packing content | Browser localStorage + family.json | Private family plans and children's writing |
| Family notices (one-way) | Browser localStorage + family.json | Parent instructions children rely on offline |
| Parent/kid passcodes | Config at process start; salted hashes in memory | Guard parent-only actions |
| Session tokens | Sync-client closure (memory) | Authorize sync |
| Enrollment codes | Hashed in memory/family.json; plaintext shown once | Add a device |
| Device identities/roles | family.json and session | Authorization decisions |
| Router admin credentials/config | OEM admin service, never touched here | Network control |
| Pull cursor / changelog | Device + family.json | Sync consistency |

## Trust boundaries

```text
WAN ──(must never reach)──► router firewall
LAN client ──HTTPS──► travel origin ──► travel service ──► family.json
   │                         │
   │ browser storage         └── separate from router admin
   └── service worker cache (static shell only)
```

1. WAN → LAN: blocked by router firewall/owner configuration; the service
   additionally refuses any non-loopback, non-RFC1918 bind.
2. Browser → service: authenticated bearer token, exact-Origin CSRF barrier,
   TLS at the trusted origin.
3. Service → storage: validated envelopes, family/schema checks, atomic writes,
   `0600` file in a `0700` directory.
4. Renderer → DOM: `textContent` only, no raw HTML, strict CSP.
5. Travel service → router admin: no import, route, credential or shell path.

## No WAN exposure

The travel service has no UPnP, port-forward or remote-access route. The owner
must not forward its port, and WAN traffic must never reach the travel origin.
`validateConfig()` rejects `0.0.0.0`, `::`, public IPs and arbitrary hostnames;
`listen()` re-validates; the preflight refuses a literal public-IP origin.
From a cellular connection, the travel origin, `/health` and `/api/*` must be
unreachable.

## Threats and mitigations

| # | Threat | Mitigation | Evidence |
|---|--------|------------|----------|
| T1 | Service exposed to WAN (port forward, `0.0.0.0`, public bind) | Bind allowlist rejects `0.0.0.0`, `::`, public IPs and hostnames; `listen()` re-validates; docs forbid forwarding; preflight refuses literal public-IP origins | `config-bind.test.mjs`, `server-surface.test.mjs`, `preflight.test.mjs` |
| T2 | Travel service becomes a router-admin backdoor | Fixed route/static allowlist; no admin/firmware imports; no shell/eval; source-hygiene test scans all travel service/web files | `server-surface.test.mjs` (route 404s, traversal, hygiene) |
| T3 | Unauthenticated read/write | Bearer session required for pull/push; 401 before store access; health is the only public JSON | `server-sync.test.mjs`, `server-auth.test.mjs` |
| T4 | CSRF / cross-site write with a stolen token | No cookies; every POST requires the exact configured `Origin`; cross-origin and originless writes get 403 before any mutation; tests assert store/cursor/device count unchanged | `server-auth.test.mjs` (CSRF barrier) |
| T5 | Session theft via browser cache/offline disk | Token exists only in the sync-client closure; never localStorage/IndexedDB/Cache API; 12h TTL; revocation kills sessions; restart drops them | `offline-cold-start.test.mjs` (dump/cache scan), `server-auth.test.mjs` |
| T6 | Credential leakage at rest | Passcodes are salted SHA-256 hashes in memory only; family.json stores device records, code hashes and salt, not passcodes/tokens; secrets never written by tests | `server-surface.test.mjs` (persisted file scan) |
| T7 | Enrollment-code guessing/replay | One-time codes, short TTL, hashed storage, unambiguous 8-character alphabet, generic refusal, single-use evidence test | `server-auth.test.mjs` |
| T8 | Role escalation (child acts as parent) | Role is taken from the enrolled device, passcode must match role, parent-only routes, child mutation matrix checked before merge, server re-stamps `updatedBy` | `server-auth.test.mjs`, `core.test.mjs` |
| T9 | Forged authorship or cross-family record | `familyId` and `updatedBy` re-stamped from the authenticated session; persisted family id mismatch refuses to start | `server-auth.test.mjs` (forged authorship), `persistence.test.mjs` |
| T10 | XSS via trip text | All rendering uses `textContent`; no `innerHTML`/`outerHTML`/`document.write`; CSP `default-src 'self'` with no inline script/style | `server-surface.test.mjs` (hygiene), preflight header check |
| T11 | API data or tokens copied into the service-worker cache | Service worker never intercepts `/api/`, never caches API responses; precache is an explicit static list; offline test walks cache keys | `web/travel/sw.js`, `offline-cold-start.test.mjs` |
| T12 | Lost/stolen device keeps syncing | Parent revokes device; sessions for that device are deleted; subsequent push gets 401 and store stays unchanged | `server-auth.test.mjs` (revocation) |
| T13 | Storage exhaustion / oversized payload DoS | 2 MiB body cap with drain, 50-record push batch, 16 KiB record, 2000 live-record family cap, 10k changelog, 500 outbox, 200 quarantine; oversized input refused loudly | `server-limits.test.mjs`, `core.test.mjs` |
| T14 | Schema downgrade or corrupt persisted state | Newer schema rejected (`schema_version_ahead`); persisted newer/different-family/corrupt state refuses to start; incoming records/quarantine fail closed | `core.test.mjs`, `persistence.test.mjs`, `server-sync.test.mjs` |
| T15 | Conflict/clock manipulation loses data | Version-first deterministic merge; clock is only a tiebreaker; loser gets authoritative record; tombstones cannot be resurrected by stale versions | `core.test.mjs`, `server-sync.test.mjs` |
| T16 | Self-signed/plain HTTP origin pretends to be an offline PWA | App checks `isSecureContext`; config refuses LAN HTTP; deployment docs require trusted HTTPS or native wrapper; cold-start test asserts no worker registration on insecure origin | `config-bind.test.mjs`, `offline-cold-start.test.mjs` |
| T17 | Malicious file/path traversal in static serving | Exact file allowlist, no directory listing, encoded traversal tests return 404; `nosniff` | `server-surface.test.mjs` |
| T19 | Passcode brute force / child escalation (child pulls expose parent device IDs via `updatedBy`) | Per-device and per-source failed-attempt lockout (429) on `/session` and `/enroll`, checked before the passcode compare; 12-char minimum passcode | `server-auth.test.mjs` (lockout) |
| T18 | Unbounded in-memory enrollment-code growth | Expired codes pruned; used-but-unexpired codes bounded by TTL; codes hashed | `server/travel/auth.mjs`, `server-auth.test.mjs` |
| T20 | A cached notice is mistaken for a live/delivered message | `announcement` carries no recipient/reply/read/delivery field; the UI says "saved notice", "one-way" and "cannot confirm delivery"; offline mode says it shows the last saved notices | `ws5-packing/packing-core.test.mjs`, `ws5-packing/packing-app.test.mjs` |
| T21 | A child renames, re-assigns or re-types a packing item to bypass their role | Child push is accepted only when it is their own/assigned item, the record type is unchanged, and label, trip, category and assignment are byte-for-byte unchanged; server re-stamps authorship before the check. A refused copy is replaced on the device by the hub's | `ws5-packing/packing-core.test.mjs`, `ws5-packing/packing-sync.test.mjs`, `ws5-packing/packing-app.test.mjs`, `ws5-packing/packing-review-fixes.test.mjs` |

## Residual risks (accepted, documented)

- **Lockout is in-memory and coarse.** `/session` and `/enroll` lock out
  after 5 failed passcodes per device or 20 failures per socket peer in 15
  minutes (HTTP 429), checked before the passcode compare. Limits reset on
  restart, and peers behind one reverse proxy share a source key. A child can
  lock a parent device out of sign-in for the window by spamming its ID
  (availability traded for confidentiality). Passcodes must be at least 12
  characters (`MIN_PASSCODE_LENGTH`); length is the only entropy rule
  enforced, so owners should pick random passphrases.
- **localStorage is readable by any script running on the trusted origin.**
  CSP, no inline script, `textContent` rendering and a dependency-free shell
  reduce this; a fully compromised trusted origin is outside this model.
- **family.json is not application-level encrypted.** It relies on router disk
  permissions (`0600`/`0700`) and the router's physical/OS security. It
  contains no passcode or session plaintext.
- **TLS termination is deployment-owned.** The Node reference service speaks
  plain HTTP for loopback tests; a LAN deployment must sit behind trusted TLS
  (reverse proxy or native wrapper). The preflight verifies headers and auth
  behavior, not certificate trust.
- **A rooted/compromised router can read family data and modify the service.**
  That is equivalent to compromising the household hub; keep OEM admin patched
  and LAN-only.
- **Clock skew can still decide a same-version conflict.** The tiebreak is
  deterministic, so devices converge, but the “wrong” edit may win; version
  bumps are the reliable ordering signal.
- **No field-level merge.** Whole-record conflicts are resolved by the policy
  above; the losing edit is reported, not silently blended.
- **The native wrapper fallback is documented, not implemented in WS1.**
  Wrapping must not add remote code loading, and sync must still use TLS.

## Security verification commands

```sh
npm test
npm run build
npm run travel:preflight -- --url http://127.0.0.1:8788
```

For a real deployment, run the preflight against the exact trusted origin and
complete the device checklist in `docs/travel/pwa-offline-deployment.md`.
Hardware acceptance is an owner gate; agents do not deploy to the router.

# Documentation and wiring index

Shared index for the Dawkins Family Hub. It records the product documents, the
per-stream browser files and tests, and the shared index, router, app-config and
migration surfaces that the M1 streams add or reuse.

M1 is browser work on top of the WS1 service. The M1 cards call the fixed
operation ids documented in [../web/README.md](../web/README.md). WS6 mounts the
bundle behind the integrated LAN service
([../web/hub-service.mjs](../web/hub-service.mjs)) and ships reversible
deployment, but `server/operations.js` still exposes only the WS1 ids. Until a
verified firmware adapter adds the M1/M2 operation ids, the real pipeline fails
closed with `404 operation_not_found` and the cards stay in their "not available
on this firmware" state.

M2 adds the WS5 family portal: a separate read-only page at `/family/` with
Cinema instructions for Kodi, Infuse, Roku and VLC, USB storage status and
Little Sprouts same-Wi-Fi room instructions. Its single read operation,
`media.status`, is also not wired in `server/operations.js`; the page keeps its
instructions usable and fails closed until then. See
[WS5-FAMILY-PORTAL.md](WS5-FAMILY-PORTAL.md).

M3 adds the WS6 release surface: the integrated LAN service, reversible
install/update/rollback/uninstall with verified backups, the LAN-only firewall
scope and the owner-gated hardware acceptance procedure. See
[WS6-RELEASE.md](WS6-RELEASE.md).

The travel companion has its own M1 milestone (V2 M1). It is separate from the
router M1–M3 work above: the travel streams extend the installable PWA in
[../web/travel/](../web/travel/index.html) and reuse the fixed `/api/travel/*`
and `/health` contract from V2 WS1. See
[Travel M1 — core travel tools](#travel-m1--core-travel-tools) for the stream,
route, configuration and migration map. V2 M2 adds packing/notices on the same
shell; see [Travel M2 — family organization](#travel-m2--family-organization).

## Product and safety documents

| Topic | Document |
| --- | --- |
| V1 product specification and acceptance | [SPEC.md](SPEC.md) |
| WS1 threat model, trust boundaries, fail-closed matrix | [THREAT-MODEL.md](THREAT-MODEL.md) |
| Firmware probes and the owner-gated hardware promotion gate | [FIRMWARE-PROBES.md](FIRMWARE-PROBES.md) |
| WS1 API, configuration and demo | [WS1-SERVICE.md](WS1-SERVICE.md) |
| WS5 family portal (Cinema, USB storage, Little Sprouts) | [WS5-FAMILY-PORTAL.md](WS5-FAMILY-PORTAL.md) |
| WS6 integration, reversible deployment and hardware acceptance | [WS6-RELEASE.md](WS6-RELEASE.md) |
| SEOS activation and runner notes | [SEOS-SETUP.md](SEOS-SETUP.md) |
| Travel companion architecture (V2 WS1, separate service) | [travel/architecture.md](travel/architecture.md) |
| Travel companion threat model | [travel/threat-model.md](travel/threat-model.md) |
| Travel companion offline/HTTPS deployment decision | [travel/pwa-offline-deployment.md](travel/pwa-offline-deployment.md) |
| Travel companion release acceptance (V2 M3 WS7) | [travel/release-acceptance.md](travel/release-acceptance.md) |

## Repository indexes and process

| Index | Purpose |
| --- | --- |
| [../README.md](../README.md) | Top-level status, quick start and scope rules |
| [../web/README.md](../web/README.md) | Browser bundle index; WS2–WS6 integration contracts |
| [../AGENTS.md](../AGENTS.md) | Repository rules read by agents |
| [../.github/AGENT.md](../.github/AGENT.md) | Canonical agent guide composed into implementation context |
| [../.github/agent-rules/architecture-rules.md](../.github/agent-rules/architecture-rules.md) | Layering and scope rules |
| [../.github/agent-rules/testing-rules.md](../.github/agent-rules/testing-rules.md) | Test and build expectations |
| [../.github/agent-rules/commit-rules.md](../.github/agent-rules/commit-rules.md) | Branch, PR and issue-update rules |

## M1 streams

| Stream | Scope | Browser modules | Test suite |
| --- | --- | --- | --- |
| WS2 | Mobile dashboard, Wi-Fi status, authenticated credential reveal and locally generated Wi-Fi QR | [index.html](../web/index.html), [dashboard.js](../web/dashboard.js), [wifi-qr.js](../web/wifi-qr.js) | [tests/ws2-mobile](../tests/ws2-mobile) |
| WS3 | LAN/WAN/internet status, clients and per-interface traffic deltas | [network.js](../web/network.js), [network-view.js](../web/network-view.js) | [tests/ws3-network](../tests/ws3-network) |
| WS4 | WireGuard, AdGuard Home and Tailscale status/toggles with conflict detection | [services.js](../web/services.js), [services-view.js](../web/services-view.js) | [tests/ws4-wireguard](../tests/ws4-wireguard) |

## M2 streams

| Stream | Scope | Browser modules | Test suite |
| --- | --- | --- | --- |
| WS5 | Cinema SMB/DLNA instructions (Kodi, Infuse, Roku, VLC), USB storage status and Little Sprouts offline room instructions in a separate read-only family page | [family/index.html](../web/family/index.html), [family/portal.js](../web/family/portal.js), [family/portal-view.js](../web/family/portal-view.js), [family/family.js](../web/family/family.js) | [tests/ws5-family](../tests/ws5-family) |

## M3 release streams

| Stream | Scope | Service / deploy modules | Test suite |
| --- | --- | --- | --- |
| WS6 | Integrated LAN service, install/update/rollback/uninstall with backups, LAN-only firewall scope, owner-gated hardware acceptance | [hub-service.mjs](../web/hub-service.mjs), [deploy.mjs](../web/deploy.mjs), [WS6-RELEASE.md](WS6-RELEASE.md) | [tests/ws6-release](../tests/ws6-release) |

## Travel M1 — core travel tools

V2 M1 is browser/PWA work on the separate travel service (V2 WS1). It does not
touch the router dashboard: the travel streams extend
[../web/travel/index.html](../web/travel/index.html) and reuse the fixed
`/api/travel/*` routes and `/health` probe in
[../server/travel/app.mjs](../server/travel/app.mjs). They add no new route, no
new bind and no dependency. `SCHEMA_VERSION` stays `1`: every new record type is
additive, and an older device quarantines a type it does not know instead of
migrating it.

| Stream | Scope | Browser modules | Test suite |
| --- | --- | --- | --- |
| WS2 | Parent itinerary days, activities and meeting points with IANA local times, addresses, emergency instructions and a child read-only schedule | [travel/index.html](../web/travel/index.html), [travel/app.js](../web/travel/app.js), [travel/lib/core.js](../web/travel/lib/core.js), [travel/lib/store.js](../web/travel/lib/store.js) | [tests/ws2-shared](../tests/ws2-shared) |
| WS3 | Offline tickets, reservations and travel documents with masked booking references and document numbers, plus parent/child redaction on sync | [travel/app.js](../web/travel/app.js), [travel/lib/core.js](../web/travel/lib/core.js), [travel/lib/store.js](../web/travel/lib/store.js), [travel/lib/sync-client.js](../web/travel/lib/sync-client.js) | [tests/ws3-offline](../tests/ws3-offline) |
| WS4 | Safety center with a bundled offline country reference, emergency contacts and validated `tel:` call rows | [travel/app.js](../web/travel/app.js), [travel/lib/core.js](../web/travel/lib/core.js) | [tests/ws4-safety](../tests/ws4-safety) |
| WS6 | Starlink Mini planning and LAN/uplink/internet connectivity awareness; WAN and internet stay "not reported" without a verified provider | [travel/index.html](../web/travel/index.html), [travel/app.js](../web/travel/app.js), [travel/lib/core.js](../web/travel/lib/core.js) | [tests/ws6-starlink](../tests/ws6-starlink) |

## Travel M2 — family organization

V2 M2 adds shared packing/trip-preparation checklists and parent-authored
one-way notices to the same travel shell. It is additive within schema v1: the
notice type is new, packing gains optional `category` and `assignedTo` fields,
and an older device quarantines what it does not know. There is no chat and no
delivery state.

| Stream | Scope | Browser modules | Test suite |
| --- | --- | --- | --- |
| WS5 | Shared packing and trip-preparation lists with categories, per-device assignment and completion state; parent-authored one-way family notices that stay readable offline | [travel/index.html](../web/travel/index.html), [travel/app.js](../web/travel/app.js), [travel/lib/core.js](../web/travel/lib/core.js), [travel/styles.css](../web/travel/styles.css), [travel/sw.js](../web/travel/sw.js) | [tests/ws5-packing](../tests/ws5-packing) |

Added by WS5:

- [../tests/ws5-packing/packing-core.test.mjs](../tests/ws5-packing/packing-core.test.mjs) — packing/notice validation, child tick-only permissions, deterministic ordering and merge
- [../tests/ws5-packing/packing-sync.test.mjs](../tests/ws5-packing/packing-sync.test.mjs) — real-service trust boundaries, refusals and conflict convergence
- [../tests/ws5-packing/packing-app.test.mjs](../tests/ws5-packing/packing-app.test.mjs) — real app boot, offline cold start, child UI and substituted evidence
- Fixtures: [../tests/ws5-packing/helpers/env.mjs](../tests/ws5-packing/helpers/env.mjs), [../tests/ws5-packing/demo.mjs](../tests/ws5-packing/demo.mjs)

Extended by WS5: [../web/travel/index.html](../web/travel/index.html)
(notices on the family remote, assignment/category controls),
[../web/travel/app.js](../web/travel/app.js) (deterministic checklist render,
saved-notice wording, parent compose form),
[../web/travel/styles.css](../web/travel/styles.css) and
[../web/travel/sw.js](../web/travel/sw.js) (precache version bump only; no new
served asset).

Reused without edits: [../server/travel/app.mjs](../server/travel/app.mjs),
[../server/travel/auth.mjs](../server/travel/auth.mjs),
[../server/travel/config.mjs](../server/travel/config.mjs),
[../server/travel/store.mjs](../server/travel/store.mjs) (it already calls the
shared `authorizeMutation()`), [../server/travel/cli.mjs](../server/travel/cli.mjs),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs),
[../web/travel/lib/store.js](../web/travel/lib/store.js),
[../web/travel/lib/sync-client.js](../web/travel/lib/sync-client.js) and the
V2 WS1/travel M1 test harnesses. No route, bind, configuration value,
dependency, storage key or schema migration is added.

## Travel M3 — release acceptance

V2 M3 WS7 is the integration and release-acceptance gate for the travel M1 and
M2 streams. It adds no product feature, route, bind, configuration value,
dependency or storage key. It ships a read-only release manifest, a
service-worker/precache agreement check, the read-only preflight and a real
online/offline acceptance demo.

| Stream | Scope | Release surface | Test suite |
| --- | --- | --- | --- |
| WS7 | Manifest of the exact served PWA plus runtime service, precache check, secret scan, preflight, cross-stream online/offline acceptance | [travel-release.mjs](../web/travel-release.mjs), [travel/release-acceptance.md](travel/release-acceptance.md) | [tests/ws7-release](../tests/ws7-release) |

Added by WS7:

- [travel/release-acceptance.md](travel/release-acceptance.md) — release scope,
  manifest/preflight contract, automated acceptance matrix and owner-gated
  hardware/rollback checklist
- [../web/travel-release.mjs](../web/travel-release.mjs) — read-only manifest and
  verification: SHA-256 per file, deterministic release id, served-set and
  precache agreement, secret scan, optional origin preflight
- [../tests/ws7-release/release.test.mjs](../tests/ws7-release/release.test.mjs)
- [../tests/ws7-release/integration.test.mjs](../tests/ws7-release/integration.test.mjs)
- [../tests/ws7-release/demo.mjs](../tests/ws7-release/demo.mjs)
- Fixtures: [../tests/ws7-release/fixtures.mjs](../tests/ws7-release/fixtures.mjs),
  [../tests/ws7-release/helpers/env.mjs](../tests/ws7-release/helpers/env.mjs)

Extended by WS7: [../.github/workflows/ci.yml](../.github/workflows/ci.yml) runs
the release demo after `npm test` and `npm run build`.

Reused without edits: [../server/travel/app.mjs](../server/travel/app.mjs) (its
exported `staticRouteAllowlist` is the release's served-set source),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs) (read-only
`checkOrigin`), [../web/travel/sw.js](../web/travel/sw.js) (its `PRECACHE_URLS`
is the shell source), the reference service, the browser entry point and every
V2 M1/M2 test harness. No route, bind, configuration value or schema migration
is added.

## Router M1–M3 wiring footprint

| Stream | Index | Router | App config | Migration |
| --- | --- | --- | --- | --- |
| WS2 | [web/README.md](../web/README.md) added; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) added; [server/app.js](../server/app.js) reused | [package.json](../package.json), [ci.yml](../.github/workflows/ci.yml), [server/config.js](../server/config.js) reused | Not applicable |
| WS3 | [web/README.md](../web/README.md) extended; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) extended; [server/app.js](../server/app.js) reused | Same three files, reused unchanged | Not applicable |
| WS4 | [web/README.md](../web/README.md) extended; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) extended; [server/app.js](../server/app.js) reused | Same three files, reused unchanged | Not applicable |
| WS5 | [docs/WS5-FAMILY-PORTAL.md](WS5-FAMILY-PORTAL.md) added; [web/README.md](../web/README.md) and [README.md](../README.md) updated here | [web/serve.mjs](../web/serve.mjs) extended with the `/family/` allowlist and `mediaProvider`; [server/app.js](../server/app.js) reused, unchanged | [package.json](../package.json), [ci.yml](../.github/workflows/ci.yml), [server/config.js](../server/config.js) reused unchanged | Not applicable |
| WS6 | [docs/WS6-RELEASE.md](WS6-RELEASE.md) added; [README.md](../README.md) and [web/README.md](../web/README.md) updated here | [web/hub-service.mjs](../web/hub-service.mjs) and [web/deploy.mjs](../web/deploy.mjs) added; [web/serve.mjs](../web/serve.mjs) exports its allowlist; [server/app.js](../server/app.js) reused, unchanged | [ci.yml](../.github/workflows/ci.yml) adds the release demo; [package.json](../package.json) and [server/config.js](../server/config.js) reused unchanged | Not applicable |

## Travel M1 wiring footprint

Every travel M1 stream uses the same V2 WS1 service, shell and entry point. The
"Router" column means the travel service — none of these streams adds a
router-admin route or a `/api/travel/*` route.

| Stream | Index | Router | App config | Migration |
| --- | --- | --- | --- | --- |
| WS2 | [README.md](../README.md) and this file updated; [travel/architecture.md](travel/architecture.md), [travel/threat-model.md](travel/threat-model.md) and [travel/pwa-offline-deployment.md](travel/pwa-offline-deployment.md) reused | [server/travel/app.mjs](../server/travel/app.mjs) and [server/travel/config.mjs](../server/travel/config.mjs) reused, unchanged; no new route | [package.json](../package.json), [.github/workflows/ci.yml](../.github/workflows/ci.yml) and [.github/seos.yml](../.github/seos.yml) reused, unchanged | Not applicable: additive v1 types (`itinerary-day`, `itinerary-activity`, `meeting-point`); `migrateRecord()` reused |
| WS3 | [README.md](../README.md) and this file updated; the same three travel docs reused | [server/travel/app.mjs](../server/travel/app.mjs) extended (role-redacted pull); [server/travel/store.mjs](../server/travel/store.mjs) extended (sensitive-field redaction); [server/travel/config.mjs](../server/travel/config.mjs) reused; no new route | Same three files, reused unchanged | Not applicable: additive v1 types (`ticket`, `reservation`, `travel-document`); local storage keys unchanged |
| WS4 | [README.md](../README.md) and this file updated; the same three travel docs reused | [server/travel/app.mjs](../server/travel/app.mjs) and [server/travel/store.mjs](../server/travel/store.mjs) reused; the `emergency-contact` type validates through the existing pipeline; no new route | Same three files, reused unchanged | Not applicable: additive v1 type (`emergency-contact`); the country reference is bundled, never fetched or stored |
| WS6 | [README.md](../README.md) and this file updated; the same three travel docs reused | [server/travel/app.mjs](../server/travel/app.mjs) reused for the `/health` probe; no new route | Same three files, reused unchanged | Not applicable: optional `uplink` field on `trip` within v1; probe results stay in memory |

### WS2 — mobile dashboard and Wi-Fi QR

Added by WS2:

- [../web/index.html](../web/index.html) — dashboard shell and cards
- [../web/styles.css](../web/styles.css) — mobile-first layout and print sheet
- [../web/app.js](../web/app.js) — DOM wiring only
- [../web/dashboard.js](../web/dashboard.js) — session-gated state and QR authorization
- [../web/api.js](../web/api.js) — same-origin API client with in-memory CSRF token
- [../web/wifi-qr.js](../web/wifi-qr.js) — `WIFI:` escaping and QR encoder
- [../web/serve.mjs](../web/serve.mjs) — loopback preview with an explicit static allowlist
- [../tests/ws2-mobile/dashboard-controller.test.js](../tests/ws2-mobile/dashboard-controller.test.js)
- [../tests/ws2-mobile/dashboard-http.test.js](../tests/ws2-mobile/dashboard-http.test.js)
- [../tests/ws2-mobile/preview-server.test.js](../tests/ws2-mobile/preview-server.test.js)
- [../tests/ws2-mobile/static-safety.test.js](../tests/ws2-mobile/static-safety.test.js)
- [../tests/ws2-mobile/wifi-qr.test.js](../tests/ws2-mobile/wifi-qr.test.js)
- Fixtures: [../tests/ws2-mobile/helpers.js](../tests/ws2-mobile/helpers.js), [../tests/ws2-mobile/demo.mjs](../tests/ws2-mobile/demo.mjs)

Reused without edits: the WS1 pipeline in [../server/app.js](../server/app.js),
[../server/auth.js](../server/auth.js), [../server/http.js](../server/http.js),
[../server/net.js](../server/net.js), [../server/config.js](../server/config.js),
[../server/operations.js](../server/operations.js),
[../server/adapters/contract.js](../server/adapters/contract.js) and
[../server/adapters/mock.js](../server/adapters/mock.js).

### WS3 — network status and traffic

Added by WS3:

- [../web/network.js](../web/network.js) — strict validation, session-gated monitor, traffic deltas
- [../web/network-view.js](../web/network-view.js) — text-only renderer
- [../tests/ws3-network/network-model.test.js](../tests/ws3-network/network-model.test.js)
- [../tests/ws3-network/network-controller.test.js](../tests/ws3-network/network-controller.test.js)
- [../tests/ws3-network/network-view.test.js](../tests/ws3-network/network-view.test.js)
- [../tests/ws3-network/traffic-deltas.test.js](../tests/ws3-network/traffic-deltas.test.js)
- [../tests/ws3-network/network-http.test.js](../tests/ws3-network/network-http.test.js)
- [../tests/ws3-network/static-safety.test.js](../tests/ws3-network/static-safety.test.js)
- Fixtures: [../tests/ws3-network/helpers.js](../tests/ws3-network/helpers.js), [../tests/ws3-network/fake-dom.js](../tests/ws3-network/fake-dom.js), [../tests/ws3-network/demo.mjs](../tests/ws3-network/demo.mjs)

Extended by WS3: [../web/app.js](../web/app.js), [../web/index.html](../web/index.html),
[../web/styles.css](../web/styles.css), [../web/serve.mjs](../web/serve.mjs) and
[../web/README.md](../web/README.md).

Reused without edits: [../server/app.js](../server/app.js) serves the
`/api/operations/:id` route; [../server/operations.js](../server/operations.js)
keeps its existing allowlist until WS6 adds the network operations.

### WS4 — WireGuard, AdGuard Home and Tailscale

Added by WS4:

- [../web/services.js](../web/services.js) — status validation, secret stripping, conflict detection
- [../web/services-view.js](../web/services-view.js) — text-only renderer
- [../tests/ws4-wireguard/services-model.test.js](../tests/ws4-wireguard/services-model.test.js)
- [../tests/ws4-wireguard/services-controller.test.js](../tests/ws4-wireguard/services-controller.test.js)
- [../tests/ws4-wireguard/services-view.test.js](../tests/ws4-wireguard/services-view.test.js)
- [../tests/ws4-wireguard/services-http.test.js](../tests/ws4-wireguard/services-http.test.js)
- [../tests/ws4-wireguard/static-safety.test.js](../tests/ws4-wireguard/static-safety.test.js)
- Fixtures: [../tests/ws4-wireguard/helpers.js](../tests/ws4-wireguard/helpers.js), [../tests/ws4-wireguard/fake-dom.js](../tests/ws4-wireguard/fake-dom.js), [../tests/ws4-wireguard/demo.mjs](../tests/ws4-wireguard/demo.mjs)

Extended by WS4: [../web/app.js](../web/app.js), [../web/api.js](../web/api.js),
[../web/index.html](../web/index.html), [../web/styles.css](../web/styles.css),
[../web/serve.mjs](../web/serve.mjs) and [../web/README.md](../web/README.md).

Reused without edits: [../server/app.js](../server/app.js),
[../server/operations.js](../server/operations.js),
[../server/config.js](../server/config.js) and the mock adapter.

### WS5 — Cinema and Little Sprouts family portal

Added by WS5:

- [WS5-FAMILY-PORTAL.md](WS5-FAMILY-PORTAL.md) — scope, contract, safety model and hardware acceptance
- [../web/family/index.html](../web/family/index.html) — separate read-only family page
- [../web/family/family.css](../web/family/family.css) — mobile and print layout
- [../web/family/portal.js](../web/family/portal.js) — `media.status` validation, instruction model, session-gated read monitor
- [../web/family/portal-view.js](../web/family/portal-view.js) — text-only renderer
- [../web/family/family.js](../web/family/family.js) — DOM wiring; no admin controls or secrets
- [../tests/ws5-family/portal-model.test.js](../tests/ws5-family/portal-model.test.js)
- [../tests/ws5-family/portal-controller.test.js](../tests/ws5-family/portal-controller.test.js)
- [../tests/ws5-family/portal-view.test.js](../tests/ws5-family/portal-view.test.js)
- [../tests/ws5-family/family-http.test.js](../tests/ws5-family/family-http.test.js)
- [../tests/ws5-family/static-safety.test.js](../tests/ws5-family/static-safety.test.js)
- Fixtures: [../tests/ws5-family/helpers.js](../tests/ws5-family/helpers.js), [../tests/ws5-family/fake-dom.js](../tests/ws5-family/fake-dom.js), [../tests/ws5-family/demo.mjs](../tests/ws5-family/demo.mjs)

Extended by WS5: [../web/serve.mjs](../web/serve.mjs) (static allowlist and
guarded `mediaProvider`), [../web/index.html](../web/index.html) (family portal
link and printed-QR recommendation), [../web/styles.css](../web/styles.css) and
[../web/README.md](../web/README.md).

Reused without edits: [../web/api.js](../web/api.js),
[../web/network.js](../web/network.js) (WS3 LAN/internet distinction),
[../server/app.js](../server/app.js), [../server/operations.js](../server/operations.js)
and the mock adapter. WS5 adds no mutation operation and no game/server change.

### WS6 — integration and reversible deployment

Added by WS6:

- [WS6-RELEASE.md](WS6-RELEASE.md) — integration contract, deployment layout, backup/rollback semantics, LAN-only firewall scope and the owner-gated hardware acceptance checklist
- [../web/hub-service.mjs](../web/hub-service.mjs) — integrated LAN service: static allowlist plus the real WS1 pipeline, LAN-only bind validation
- [../web/deploy.mjs](../web/deploy.mjs) — dry-run-first `install`/`update`/`rollback`/`uninstall`/`status` with SHA-256 manifests and verified backups
- [../tests/ws6-release/hub-service.test.js](../tests/ws6-release/hub-service.test.js)
- [../tests/ws6-release/deploy.test.js](../tests/ws6-release/deploy.test.js)
- [../tests/ws6-release/release-docs.test.js](../tests/ws6-release/release-docs.test.js)
- [../tests/ws6-release/demo.mjs](../tests/ws6-release/demo.mjs)

Extended by WS6: [../web/serve.mjs](../web/serve.mjs) exports its allowlist and
static handler so the deployed service cannot drift from the preview map;
[../.github/workflows/ci.yml](../.github/workflows/ci.yml) runs the release demo.

Reused without edits: [../server/app.js](../server/app.js),
[../server/operations.js](../server/operations.js),
[../server/config.js](../server/config.js) and the mock adapter. WS6 does not add
a firmware operation, a live adapter or an applied firewall rule. The documented
M1/M2 operation ids still fail closed until a verified adapter wires them.

### Travel WS2 — shared itinerary and meeting points

Extended by WS2:

- [../web/travel/index.html](../web/travel/index.html) — itinerary, activity and meeting-point forms and sheets
- [../web/travel/app.js](../web/travel/app.js) — parent editing, child read-only schedule, last-synced and stale state
- [../web/travel/lib/core.js](../web/travel/lib/core.js) — `itinerary-day`, `itinerary-activity` and `meeting-point` types, IANA zone and DST validation
- [../web/travel/lib/store.js](../web/travel/lib/store.js) — non-secret last-synced marker
- [../web/travel/styles.css](../web/travel/styles.css) — itinerary layout
- [../web/travel/sw.js](../web/travel/sw.js) — precache version bump only; no new served asset
- [../tests/ws2-shared/itinerary-core.test.mjs](../tests/ws2-shared/itinerary-core.test.mjs)
- [../tests/ws2-shared/itinerary-sync.test.mjs](../tests/ws2-shared/itinerary-sync.test.mjs)
- [../tests/ws2-shared/itinerary-app.test.mjs](../tests/ws2-shared/itinerary-app.test.mjs)
- [../tests/ws2-shared/static-safety.test.mjs](../tests/ws2-shared/static-safety.test.mjs)
- Fixtures: [../tests/ws2-shared/helpers/env.mjs](../tests/ws2-shared/helpers/env.mjs), [../tests/ws2-shared/demo.mjs](../tests/ws2-shared/demo.mjs)

Reused without edits: [../server/travel/app.mjs](../server/travel/app.mjs),
[../server/travel/auth.mjs](../server/travel/auth.mjs),
[../server/travel/config.mjs](../server/travel/config.mjs),
[../server/travel/store.mjs](../server/travel/store.mjs),
[../server/travel/cli.mjs](../server/travel/cli.mjs),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs),
[../web/travel/lib/sync-client.js](../web/travel/lib/sync-client.js),
[../web/travel/manifest.webmanifest](../web/travel/manifest.webmanifest),
[../web/travel/icon.svg](../web/travel/icon.svg), the V2 WS1 suite in
[../tests/travel](../tests/travel) and its helpers, and the three travel
documents above. The stream adds no route and no configuration value.

### Travel WS3 — offline tickets, reservations and travel documents

Extended by WS3:

- [../web/travel/index.html](../web/travel/index.html) — ticket, reservation and document forms
- [../web/travel/app.js](../web/travel/app.js) — masked references, explicit reveal, redacted-copy edits
- [../web/travel/lib/core.js](../web/travel/lib/core.js) — `ticket`, `reservation` and `travel-document` types, `SENSITIVE_FIELDS`, `omitUnknownSensitive`
- [../web/travel/lib/store.js](../web/travel/lib/store.js) — a fuller same-writer copy replaces a redacted one, never the reverse
- [../web/travel/lib/sync-client.js](../web/travel/lib/sync-client.js) — wallet sync through the existing pull/push loop
- [../web/travel/styles.css](../web/travel/styles.css) — wallet layout
- [../web/travel/sw.js](../web/travel/sw.js) — precache version bump only; no new served asset
- [../server/travel/app.mjs](../server/travel/app.mjs) — passes the pulled role through to the store
- [../server/travel/store.mjs](../server/travel/store.mjs) — `redactForRole()` and preservation of omitted sensitive fields
- [../tests/ws3-offline/wallet-core.test.mjs](../tests/ws3-offline/wallet-core.test.mjs)
- [../tests/ws3-offline/wallet-sync.test.mjs](../tests/ws3-offline/wallet-sync.test.mjs)
- [../tests/ws3-offline/wallet-app.test.mjs](../tests/ws3-offline/wallet-app.test.mjs)
- [../tests/ws3-offline/wallet-redaction-upgrade.test.mjs](../tests/ws3-offline/wallet-redaction-upgrade.test.mjs)
- [../tests/ws3-offline/static-safety.test.mjs](../tests/ws3-offline/static-safety.test.mjs)
- Fixtures: [../tests/ws3-offline/helpers/env.mjs](../tests/ws3-offline/helpers/env.mjs), [../tests/ws3-offline/demo.mjs](../tests/ws3-offline/demo.mjs)

Reused without edits: [../server/travel/auth.mjs](../server/travel/auth.mjs),
[../server/travel/config.mjs](../server/travel/config.mjs),
[../server/travel/cli.mjs](../server/travel/cli.mjs),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs), the
[../tests/travel](../tests/travel) helpers and
[../tests/ws2-shared/helpers/env.mjs](../tests/ws2-shared/helpers/env.mjs), plus
the shared manifest, icon and travel documents. The pull and push route ids are
unchanged; `openRead` keeps its off-by-default value.

### Travel WS4 — safety center and country reference

Extended by WS4:

- [../web/travel/index.html](../web/travel/index.html) — safety sheet, country picker and emergency-contact form
- [../web/travel/app.js](../web/travel/app.js) — safety center state, validated call rows, fail-closed unknown country
- [../web/travel/lib/core.js](../web/travel/lib/core.js) — bundled `COUNTRY_REFERENCE`, `emergency-contact` type and phone validation
- [../web/travel/styles.css](../web/travel/styles.css) — safety layout
- [../web/travel/sw.js](../web/travel/sw.js) — precache version bump only; no new served asset
- [../tests/ws4-safety/country-reference.test.mjs](../tests/ws4-safety/country-reference.test.mjs)
- [../tests/ws4-safety/safety-app.test.mjs](../tests/ws4-safety/safety-app.test.mjs)
- [../tests/ws4-safety/static-safety.test.mjs](../tests/ws4-safety/static-safety.test.mjs)
- Fixtures: [../tests/ws4-safety/helpers/env.mjs](../tests/ws4-safety/helpers/env.mjs), [../tests/ws4-safety/demo.mjs](../tests/ws4-safety/demo.mjs)

Reused without edits: [../server/travel/app.mjs](../server/travel/app.mjs),
[../server/travel/auth.mjs](../server/travel/auth.mjs),
[../server/travel/config.mjs](../server/travel/config.mjs),
[../server/travel/store.mjs](../server/travel/store.mjs),
[../server/travel/cli.mjs](../server/travel/cli.mjs),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs),
[../web/travel/lib/store.js](../web/travel/lib/store.js),
[../web/travel/lib/sync-client.js](../web/travel/lib/sync-client.js) and the
[../tests/ws3-offline/helpers/env.mjs](../tests/ws3-offline/helpers/env.mjs)
harness. The country snapshot is bundled; no fetch, route or config change.

### Travel WS6 — Starlink Mini and connectivity awareness

Extended by WS6:

- [../web/travel/index.html](../web/travel/index.html) — connection sheet and planned-uplink control
- [../web/travel/app.js](../web/travel/app.js) — LAN/uplink/internet layers, online/offline refresh, stale-probe refusal
- [../web/travel/lib/core.js](../web/travel/lib/core.js) — closed uplink enum, optional `uplink` trip field, honest unsupported Starlink status and the connectivity dependency list
- [../web/travel/styles.css](../web/travel/styles.css) — connection layout
- [../web/travel/sw.js](../web/travel/sw.js) — precache version bump only; no new served asset
- [../tests/ws6-starlink/connectivity-model.test.mjs](../tests/ws6-starlink/connectivity-model.test.mjs)
- [../tests/ws6-starlink/connectivity-app.test.mjs](../tests/ws6-starlink/connectivity-app.test.mjs)
- [../tests/ws6-starlink/connectivity-static.test.mjs](../tests/ws6-starlink/connectivity-static.test.mjs)
- Fixtures: [../tests/ws6-starlink/helpers/env.mjs](../tests/ws6-starlink/helpers/env.mjs), [../tests/ws6-starlink/demo.mjs](../tests/ws6-starlink/demo.mjs)

Reused without edits: [../server/travel/app.mjs](../server/travel/app.mjs)
(its `/health` route), [../server/travel/auth.mjs](../server/travel/auth.mjs),
[../server/travel/config.mjs](../server/travel/config.mjs),
[../server/travel/store.mjs](../server/travel/store.mjs),
[../server/travel/cli.mjs](../server/travel/cli.mjs),
[../server/travel/preflight.mjs](../server/travel/preflight.mjs),
[../web/travel/lib/store.js](../web/travel/lib/store.js) and the
[../tests/ws4-safety/helpers/env.mjs](../tests/ws4-safety/helpers/env.mjs)
harness. No Starlink account, dish id, provider URL or new route is added;
probe results stay in memory.

### Travel M1 — surfaces that do not apply

- **New router routes:** none. The travel streams reuse `/api/travel/enroll`,
  `/api/travel/session`, `/api/travel/devices/enroll-codes`,
  `/api/travel/devices/revoke`, `/api/travel/sync/pull`,
  `/api/travel/sync/push` and the `/health` probe. There is no router-admin
  route, no shell execution and no firmware write.
- **New bind or configuration values:** none. The reference service still
  defaults to loopback `127.0.0.1:8788`; a LAN bind still requires a trusted
  HTTPS origin; `openRead` stays off by default. `HUB_*` values are untouched.
- **Database/schema migration:** not applicable. `SCHEMA_VERSION` stays `1`,
  `migrateRecord()` is unchanged, and every new record type is additive. An
  older device quarantines an unknown type instead of merging it.
- **New served assets or precache entries:** none. Each stream extends an
  existing shell file and bumps the precache version so the old cache retires.
- **New CI entry point:** none. `npm test` (`node --test`) discovers the four
  suites and `npm run build` is unchanged.

### Travel M2 — surfaces that do not apply

- **New routes or bind/config values:** none. The packing/notice stream reuses
  the fixed `/api/travel/*` contract and the same loopback reference service.
- **New chat or delivery system:** none. `announcement` is a normal synced
  record with no recipient/reply/read/delivery field, and the UI never claims a
  notice was delivered.
- **Schema migration:** not applicable. `SCHEMA_VERSION` stays `1`; optional
  packing fields and the additive `announcement` type follow the existing
  quarantine-an-unknown-type rule.
- **New served assets or storage keys:** none. The same shell and `dfh.travel.*`
  allowlist are reused; the service worker version is bumped so the old cache
  retires.
- **New CI entry point:** none. `npm test` discovers `tests/ws5-packing`.

## Shared wiring surfaces

| Surface | Path | State | Note |
| --- | --- | --- | --- |
| Index | [../README.md](../README.md) | Reused, updated | Points at this index and the M1–M3 suites |
| Index | [../web/README.md](../web/README.md) | Reused, updated by each stream | Integration contracts and security invariants |
| Index | [this file](README.md) | Added | One place for M1–M3 docs, routes, config and tests |
| Router (preview) | [../web/serve.mjs](../web/serve.mjs) | Reused, extended | Loopback-only static allowlist and guarded provider stand-ins; not the production router |
| Router (LAN service) | [../web/hub-service.mjs](../web/hub-service.mjs) | Added | Loopback/private-LAN bind, exact allowlist, real API pipeline; mock adapter only |
| Deploy | [../web/deploy.mjs](../web/deploy.mjs) | Added | Versioned releases, verified backups, health-checked update and rollback; dry run by default |
| Router (API) | [../server/app.js](../server/app.js) | Reused, unchanged | LAN guard, session, CSRF, allowlist and capability gates |
| Router (allowlist) | [../server/operations.js](../server/operations.js) | Reused, unchanged | Fixed operation ids; M1/M2 ids remain fail-closed until a verified adapter adds them |
| App config | [../package.json](../package.json) | Reused, unchanged | `test` is `node --test`; `build` is the context check |
| App config | [../.github/workflows/ci.yml](../.github/workflows/ci.yml) | Reused, extended | `npm ci`, `npm test`, `npm run build`, then the WS6 release demo and the WS5 packing/notices demo |
| App config | [../.github/seos.yml](../.github/seos.yml) | Reused, unchanged | Same test and build commands for SEOS |
| App config | [../server/config.js](../server/config.js) | Reused, unchanged | Bind and session defaults keep their values |
| Migration | — | Not applicable | M1–M3 have no database, schema or migration runner |

The bind and configuration values stay as documented in
[WS1-SERVICE.md](WS1-SERVICE.md): loopback `HUB_HOST=127.0.0.1`,
`HUB_PORT=8787`, `HUB_ADAPTER=mock`, and `HUB_ALLOW_LAN_BIND` unset. The WS6 LAN
service refuses `0.0.0.0`, `::`, hostnames and public addresses. No stream adds a
WAN listener, a live credential source, or a live firmware write.

## Surfaces that do not apply

This section covers the router M1–M3 streams; the travel M1 streams have their
own list in [Travel M1 — surfaces that do not apply](#travel-m1--surfaces-that-do-not-apply).

- **Database/schema migration:** router M1–M3 store nothing server-side. The
  travel store schema belongs to V2 and is unrelated to these streams.
- **New API routes:** the M1/M2 operation ids are a contract. `server/operations.js`
  still exposes only the WS1 ids, so the M1/M2 ids fail closed with
  `404 operation_not_found`; the preview stand-ins are test-only. WS5 adds exactly
  one read-only id, `media.status`, and no mutation.
- **New configuration or bindings:** none. The CI and SEOS entry points keep
  `npm test` and `npm run build`.
- **Firmware writes and applied firewall changes:** the WS6 deploy tool writes a
  declarative LAN-only scope and never applies it; no agent installs on a live
  router. Actual install/update/uninstall, firewall changes and firmware writes
  remain owner-gated hardware acceptance. WS5 never restarts SMB, DLNA, USB or
  the Little Sprouts game server.
- **Travel PWA assets:** separate V2 surfaces; linked above only for context.

## Verification

`npm test` runs `node --test`, which discovers every `*.test.js` and
`*.test.mjs` under `tests/`, including the four router browser suites, the WS6
release suite, the V2 WS1 travel suite, the four travel M1 suites, the travel M2
packing/notices suite and the travel M3 release suite. The shared
index is guarded by [../tests/m1-index.test.js](../tests/m1-index.test.js) for
the router M1 and by
[../tests/travel/m1-wiring.test.mjs](../tests/travel/m1-wiring.test.mjs) for
the travel M1. Both check that these links resolve, every suite is discoverable
through the existing entry point, and CI still runs the test and build commands.

```sh
node --test tests/ws2-mobile/*.test.js
node --test tests/ws3-network/*.test.js
node --test tests/ws4-wireguard/*.test.js
node --test tests/ws5-family/*.test.js
node --test tests/ws6-release/*.test.js
node --test tests/travel/*.test.mjs
node --test tests/ws2-shared/*.test.mjs
node --test tests/ws3-offline/*.test.mjs
node --test tests/ws4-safety/*.test.mjs
node --test tests/ws6-starlink/*.test.mjs
node --test tests/ws5-packing/*.test.mjs
node web/travel-release.mjs --check
node --test tests/ws7-release/*.test.mjs
node tests/ws6-release/demo.mjs --check
node tests/ws7-release/demo.mjs --check
npm test
npm run build
```

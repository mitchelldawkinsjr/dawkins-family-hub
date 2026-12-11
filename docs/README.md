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

## Per-stream wiring footprint

| Stream | Index | Router | App config | Migration |
| --- | --- | --- | --- | --- |
| WS2 | [web/README.md](../web/README.md) added; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) added; [server/app.js](../server/app.js) reused | [package.json](../package.json), [ci.yml](../.github/workflows/ci.yml), [server/config.js](../server/config.js) reused | Not applicable |
| WS3 | [web/README.md](../web/README.md) extended; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) extended; [server/app.js](../server/app.js) reused | Same three files, reused unchanged | Not applicable |
| WS4 | [web/README.md](../web/README.md) extended; [README.md](../README.md) reused/updated here | [web/serve.mjs](../web/serve.mjs) extended; [server/app.js](../server/app.js) reused | Same three files, reused unchanged | Not applicable |
| WS5 | [docs/WS5-FAMILY-PORTAL.md](WS5-FAMILY-PORTAL.md) added; [web/README.md](../web/README.md) and [README.md](../README.md) updated here | [web/serve.mjs](../web/serve.mjs) extended with the `/family/` allowlist and `mediaProvider`; [server/app.js](../server/app.js) reused, unchanged | [package.json](../package.json), [ci.yml](../.github/workflows/ci.yml), [server/config.js](../server/config.js) reused unchanged | Not applicable |
| WS6 | [docs/WS6-RELEASE.md](WS6-RELEASE.md) added; [README.md](../README.md) and [web/README.md](../web/README.md) updated here | [web/hub-service.mjs](../web/hub-service.mjs) and [web/deploy.mjs](../web/deploy.mjs) added; [web/serve.mjs](../web/serve.mjs) exports its allowlist; [server/app.js](../server/app.js) reused, unchanged | [ci.yml](../.github/workflows/ci.yml) adds the release demo; [package.json](../package.json) and [server/config.js](../server/config.js) reused unchanged | Not applicable |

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
| App config | [../.github/workflows/ci.yml](../.github/workflows/ci.yml) | Reused, extended | `npm ci`, `npm test`, `npm run build`, then the WS6 release demo |
| App config | [../.github/seos.yml](../.github/seos.yml) | Reused, unchanged | Same test and build commands for SEOS |
| App config | [../server/config.js](../server/config.js) | Reused, unchanged | Bind and session defaults keep their values |
| Migration | — | Not applicable | M1–M3 have no database, schema or migration runner |

The bind and configuration values stay as documented in
[WS1-SERVICE.md](WS1-SERVICE.md): loopback `HUB_HOST=127.0.0.1`,
`HUB_PORT=8787`, `HUB_ADAPTER=mock`, and `HUB_ALLOW_LAN_BIND` unset. The WS6 LAN
service refuses `0.0.0.0`, `::`, hostnames and public addresses. No stream adds a
WAN listener, a live credential source, or a live firmware write.

## Surfaces that do not apply

- **Database/schema migration:** M1–M3 store nothing server-side. The travel
  store schema belongs to V2 WS1 and is unrelated to these streams.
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
`*.test.mjs` under `tests/`, including the four browser suites and the WS6
release suite. The shared index is guarded by
[../tests/m1-index.test.js](../tests/m1-index.test.js), which checks that these
links resolve, every M1 suite is discoverable through the existing entry point,
and CI still runs the test and build commands.

```sh
node --test tests/ws2-mobile/*.test.js
node --test tests/ws3-network/*.test.js
node --test tests/ws4-wireguard/*.test.js
node --test tests/ws5-family/*.test.js
node --test tests/ws6-release/*.test.js
node tests/ws6-release/demo.mjs --check
npm test
npm run build
```

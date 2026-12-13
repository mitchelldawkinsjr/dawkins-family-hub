# Dawkins Family Hub

Offline-first Beryl 7 (GL-MT3600BE) router dashboard and family entertainment
portal. See the project epic for implementation scope. No router deployment or
credentials are included.

## Current status — WS1 foundation through the M3 release

WS1 delivers the firmware discovery plan, threat model, mocked adapter
contract, and an isolated HTTP service skeleton with:

- LAN-only request guard (loopback/private addresses only, no WAN listener);
- authenticated sessions with `HttpOnly`, `SameSite=Strict` cookies;
- per-session CSRF protection on logout and every operation;
- a fixed allowlist of operations — no arbitrary shell execution;
- fresh capability probes with fail-closed behavior for unsupported firmware;
- an in-memory mock adapter only. No live router writes.

See:

- [docs/README.md](docs/README.md) — shared index of docs, routes, config and
  M1 test suites
- [docs/SPEC.md](docs/SPEC.md) — product specification
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) — assets, trust boundaries, threats
- [docs/FIRMWARE-PROBES.md](docs/FIRMWARE-PROBES.md) — read-only hardware probes
- [docs/WS1-SERVICE.md](docs/WS1-SERVICE.md) — API, configuration, and demo

## M1 — dashboard and services

The M1 browser streams build on the WS1 pipeline without changing its bind
defaults, allowlist, credentials, or the existing test/build entry points:

- WS2 — mobile dashboard, Wi-Fi status, authenticated credential reveal and a
  locally generated Wi-Fi QR ([web/README.md](web/README.md));
- WS3 — LAN/WAN/internet status, clients and per-interface traffic deltas;
- WS4 — WireGuard, AdGuard Home and Tailscale status/toggles with conflict
  detection.

Each stream adds its suite under `tests/` and runs through the existing
`npm test` command. WS6 mounts these cards behind the integrated LAN service and
ships reversible deployment. The M1/M2 firmware operations are not in the
allowlist yet: until a verified adapter adds them, the real service fails closed
and the cards show "not available on this firmware". The file, route,
configuration and migration map is in [docs/README.md](docs/README.md).

## M2 — family portal

WS5 adds a separate, read-only family page at `/family/` with:

- Cinema SMB/DLNA instructions for Kodi, Infuse, Roku and VLC;
- USB storage status (state, volume, filesystem, free/total space, read-only);
- Little Sprouts same-Wi-Fi room instructions, with internet-offline and
  LAN-down states kept distinct;
- a printed Wi-Fi QR recommendation for joining a new device.

The portal has no sign-in form, admin action, credential reveal, Wi-Fi QR
payload or mutation. Static instructions work without a session; live storage
and network badges require the existing server-confirmed session and use only
the read-only `media.status` and `network.status` operations. No game/server
changes. See [docs/WS5-FAMILY-PORTAL.md](docs/WS5-FAMILY-PORTAL.md).

## M3 — release

WS6 integrates the bundle behind a LAN-only service and makes deployment
reversible:

- [web/hub-service.mjs](web/hub-service.mjs) serves the exact static allowlist
  and the real WS1 API on one origin. Loopback is the default; a private LAN
  literal needs `HUB_ALLOW_LAN_BIND=true`; `0.0.0.0`, `::`, hostnames and public
  addresses are refused.
- [web/deploy.mjs](web/deploy.mjs) provides dry-run-first
  `install`/`update`/`rollback`/`uninstall`/`status` with SHA-256 release
  manifests, verified backups, atomic `current` switches and automatic rollback
  when a health check fails.
- The deploy tool writes a declarative LAN-only firewall scope but never applies
  it. Router install, firewall changes and firmware writes remain owner-gated
  hardware acceptance.
- Operations beyond `system.status`, `wifi.status` and `wifi.restart` still fail
  closed (`404 operation_not_found` / `409 capability_unsupported`) until a
  verified firmware adapter adds them. No preview provider is mounted.

See [docs/WS6-RELEASE.md](docs/WS6-RELEASE.md) for the deployment layout, backup
semantics, LAN scope and the hardware acceptance checklist.

```sh
# Start the integrated LAN service on loopback.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node web/hub-service.mjs
# open http://127.0.0.1:8787/

# Prove the integration and reversible deployment end to end.
node tests/ws6-release/demo.mjs --check

# Plan a deployment; add --apply to write.
node web/deploy.mjs install --root /srv/family-hub
node web/deploy.mjs status --root /srv/family-hub
```

```sh
# Preview the dashboard and the family portal on loopback.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
PREVIEW_PORT=8788 node web/serve.mjs
# open http://127.0.0.1:8788/family/

# Exercise the WS5 fixture end to end.
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws5-family/demo.mjs --check
```

## Travel companion (V2 WS1)

`web/travel/` is an installable, offline-first family trip journal. It is backed
by a separate travel service (`server/travel/`) that has no router-admin routes,
credentials or shell access. An offline cold start requires a trusted HTTPS
origin; plain LAN HTTP and untrusted self-signed certificates are refused rather
than presented as offline-capable.

### Travel M1 — core travel tools

The first travel milestone adds four streams on top of that service. It is
separate from the router M1 above and adds no router-admin route, bind or
dependency:

- WS2 — shared itinerary and meeting points, with parent editing and a child
  read-only schedule ([tests/ws2-shared](tests/ws2-shared));
- WS3 — offline tickets, reservations and travel documents, with masked
  references and parent/child redaction ([tests/ws3-offline](tests/ws3-offline));
- WS4 — safety center and bundled country reference
  ([tests/ws4-safety](tests/ws4-safety));
- WS6 — Starlink Mini planning and LAN/uplink/internet connectivity awareness
  ([tests/ws6-starlink](tests/ws6-starlink)).

All four extend the existing `web/travel/` shell and run under the existing
`npm test` entry point. The file, route, configuration and migration map —
including the files each stream reuses without edits — is in
[docs/README.md](docs/README.md).

### Travel M2 — family organization

The second travel milestone adds the family-organization tools on the same
offline-first shell:

- WS5 — shared packing and trip-preparation checklists with categories,
  per-device assignment and completion state, plus parent-authored one-way
  notices. Notices are not chat: there are no replies, read receipts or
  delivery claims, and the last synced notice stays readable offline
  ([tests/ws5-packing](tests/ws5-packing)).

Files, routes and security boundaries are mapped in
[docs/README.md](docs/README.md#travel-m2--family-organization); the data model
and role matrix are in
[docs/travel/architecture.md](docs/travel/architecture.md#2-local-first-trip-data-model).

```sh
# Exercise the WS5 packing/notices flow against the loopback reference service.
node tests/ws5-packing/demo.mjs
```

### Travel M3 — release acceptance

WS7 is the travel companion's release gate (the router's M3 release is WS6
above). It adds no feature, route, bind or configuration value. It proves the
travel M1 and M2 streams ship as one offline-first release:

- `web/travel-release.mjs` hashes the exact served PWA plus the runtime service,
  derives a deterministic release id, checks the service-worker precache against
  the service allowlist, and fails closed on a missing file, hash drift or
  secret material;
- `server/travel/preflight.mjs` stays the read-only origin check;
- `tests/ws7-release/demo.mjs --check` starts the real service on loopback,
  pushes one dataset across itinerary, wallet, safety, packing and connectivity,
  proves child redaction/refusals/revocation, then drives the real app through an
  online render and an offline cold start.

```sh
node web/travel-release.mjs --check
node tests/ws7-release/demo.mjs --check
```

CI runs the release demo after `npm test` and `npm run build`. See
[docs/travel/release-acceptance.md](docs/travel/release-acceptance.md) for the
acceptance matrix, trust boundaries and the owner-gated hardware checklist.

## Quick start

```sh
npm ci
npm test
npm run build
```

Travel companion (loopback reference service + PWA):

```sh
npm run travel:demo          # loopback reference service + PWA
npm run travel:preflight -- --url http://127.0.0.1:8788
```

The demo prints ephemeral passcodes and a one-time bootstrap enrollment code
for that process. Nothing secret is committed or persisted.

Router dashboard reference service:

```sh
HUB_ADMIN_USER=admin \
HUB_ADMIN_PASSWORD='choose-a-local-password' \
npm start
```

The service binds `127.0.0.1:8787` by default. Credentials are supplied only at
runtime and are never committed. The reference service runs on a development
machine, not on the router.

Architecture, threat model and the owner-gated hardware acceptance procedure:

- [`docs/travel/architecture.md`](docs/travel/architecture.md) — data model,
  enrollment/roles, sync protocol, schema/version and conflict policy, storage
  limits, separation from router admin.
- [`docs/travel/threat-model.md`](docs/travel/threat-model.md) — assets, trust
  boundaries, threats/mitigations, residual risks.
- [`docs/travel/pwa-offline-deployment.md`](docs/travel/pwa-offline-deployment.md)
  — trusted HTTPS vs native-wrapper decision, cold-start checklist, no-WAN
  checklist.

The router OEM administration UI and network configuration remain untouched.
No live router deployment is performed by agents; hardware acceptance is an
owner gate. See [`AGENTS.md`](AGENTS.md) and [`docs/SPEC.md`](docs/SPEC.md).

## Scope rules

- Preserve OEM administration and network configuration.
- Never expose admin actions, credentials, or QR secrets to unauthenticated
  users or WAN.
- Verify exact firmware interfaces before writes; unsupported features fail
  closed.
- No live router deployment by agents; hardware acceptance is owner-gated.
- Local cinema SMB/DLNA and Little Sprouts same-Wi-Fi play must remain available
  without WAN.
- The WS5 family portal is read-only: no admin actions, credentials, QR payloads
  or service restarts, and no game/server changes.

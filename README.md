# Dawkins Family Hub

Offline-first Beryl 7 router dashboard and family entertainment portal. See the
project epic for implementation scope. No router deployment or credentials are
included.

## Travel companion (V2 WS1)

`web/travel/` is an installable, offline-first family trip journal. It is backed
by a separate travel service (`server/travel/`) that has no router-admin routes,
credentials or shell access. An offline cold start requires a trusted HTTPS
origin; plain LAN HTTP and untrusted self-signed certificates are refused rather
than presented as offline-capable.

```sh
npm ci
npm test
npm run build
npm run travel:demo          # loopback reference service + PWA
npm run travel:preflight -- --url http://127.0.0.1:8788
```

The demo prints ephemeral passcodes and a one-time bootstrap enrollment code
for that process. Nothing secret is committed or persisted.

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

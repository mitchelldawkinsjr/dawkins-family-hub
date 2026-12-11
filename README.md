# Dawkins Family Hub

Offline-first Beryl 7 (GL-MT3600BE) router dashboard and family entertainment
portal. No router deployment or credentials are included.

## Current status — WS1 foundation

WS1 delivers the firmware discovery plan, threat model, mocked adapter
contract, and an isolated HTTP service skeleton with:

- LAN-only request guard (loopback/private addresses only, no WAN listener);
- authenticated sessions with `HttpOnly`, `SameSite=Strict` cookies;
- per-session CSRF protection on logout and every operation;
- a fixed allowlist of operations — no arbitrary shell execution;
- fresh capability probes with fail-closed behavior for unsupported firmware;
- an in-memory mock adapter only. No live router writes.

See:

- [docs/SPEC.md](docs/SPEC.md) — product specification
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) — assets, trust boundaries, threats
- [docs/FIRMWARE-PROBES.md](docs/FIRMWARE-PROBES.md) — read-only hardware probes
- [docs/WS1-SERVICE.md](docs/WS1-SERVICE.md) — API, configuration, and demo

## Quick start

```sh
npm ci
npm test
npm run build

HUB_ADMIN_USER=admin \
HUB_ADMIN_PASSWORD='choose-a-local-password' \
npm start
```

The service binds `127.0.0.1:8787` by default. Credentials are supplied only at
runtime and are never committed. The reference service runs on a development
machine, not on the router.

## Scope rules

- Preserve OEM administration and network configuration.
- Never expose admin actions, credentials, or QR secrets to unauthenticated
  users or WAN.
- Verify exact firmware interfaces before writes; unsupported features fail
  closed.
- No live router deployment by agents; hardware acceptance is owner-gated.
- Local cinema SMB/DLNA and Little Sprouts same-Wi-Fi play must remain available
  without WAN.

# WS6 — Integration and reversible deployment

WS6 mounts the WS2–WS5 browser bundle and the real WS1 API on one LAN-only
origin, and ships a reversible deployment tool with versioned releases,
SHA-256 manifests, backups, health-checked updates and rollback. It also
defines the LAN-only firewall scope and the owner-gated hardware acceptance
procedure.

Status: **reference implementation, verified with mocks.** No agent deploys to
the router, applies firewall rules, or writes firmware. The router-side adapter
and runtime remain owner-gated hardware work (see [FIRMWARE-PROBES.md](FIRMWARE-PROBES.md)).

## Components

| Surface | Path | Purpose |
| --- | --- | --- |
| Integrated LAN service | [../web/hub-service.mjs](../web/hub-service.mjs) | Serves the audited static allowlist and delegates `/healthz` and `/api/*` to the real WS1 pipeline |
| Static allowlist | [../web/serve.mjs](../web/serve.mjs) | One exact route → file map shared by the preview harness and the LAN service; no directory listing, no path joins |
| Reversible deployment | [../web/deploy.mjs](../web/deploy.mjs) | `install`, `update`, `rollback`, `uninstall`, `status`; dry run by default |
| Real request pipeline | [../server/app.js](../server/app.js) | LAN guard → session → CSRF → allowlist → fresh capability probe → adapter |
| Operation allowlist | [../server/operations.js](../server/operations.js) | Fixed ids only; the WS6 service does not add a generic command path |
| Release suite | [../tests/ws6-release](../tests/ws6-release) | HTTP integration, deployment, firewall-scope and index checks |
| Release demo | [../tests/ws6-release/demo.mjs](../tests/ws6-release/demo.mjs) | Starts the service and runs install → update → failed health → rollback → uninstall |

### What is integrated

- `/` — WS2 mobile dashboard, Wi-Fi status, credential reveal and QR;
- `/family/` — WS5 read-only family portal (Cinema and Little Sprouts);
- `/styles.css`, `/app.js`, `/api.js`, `/dashboard.js`, `/network.js`,
  `/network-view.js`, `/services.js`, `/services-view.js`, `/wifi-qr.js`;
- `/healthz`, `/api/session`, `/api/capabilities`, `/api/operations/:id` — the
  unchanged WS1 pipeline;
- `no-store`, `nosniff`, `DENY`, `no-referrer`, the strict static CSP,
  `same-origin` COOP/CORP and a restrictive permissions policy on every
  response.

The service **does not** mount the preview-only providers or the WS2 preview
harness. `web/serve.mjs` stays a development fixture; the deployed entry point
passes no provider options.

### Operations that stay fail-closed

The WS2–WS5 clients document these ids, but `server/operations.js` does not
expose them yet, so the real pipeline answers `404 operation_not_found` before
any probe or adapter call:

`wifi.credentials`, `network.status`, `network.traffic`, `media.status`,
`wireguard.status`, `wireguard.enable`, `wireguard.disable`, `adguard.status`,
`adguard.protection.enable`, `adguard.protection.disable`, `tailscale.status`,
`tailscale.exit.select`, `tailscale.exit.clear`.

Only `system.status`, `wifi.status` and `wifi.restart` (mock) are live. Adding a
firmware operation requires a verified adapter method, a capability entry and
positive/negative tests per [WS1-SERVICE.md](WS1-SERVICE.md#adding-an-operation).
Agents must not invent firmware interfaces; the dashboards render "not
available on this firmware" and keep the instructions usable.

## Safety invariants

1. **No WAN listener.** Loopback is the default. A private LAN literal requires
   `HUB_ALLOW_LAN_BIND=true`; `0.0.0.0`, `::`, hostnames and public addresses are
   refused before `listen()`.
2. **Mock adapter only.** `HUB_ADAPTER` accepts `mock`; anything else aborts
   startup. The service cannot write router state.
3. **No preview surface.** The deployed service passes no `*Provider` options, so
   every operation goes through the real allowlist and capability probe.
4. **Exact static allowlist.** `/serve.mjs`, `/hub-service.mjs`, `/deploy.mjs`,
   `/package.json`, `/README.md`, `/travel/` and the repository are not served.
5. **No credentials of its own; owner secrets stay owner-only.** The installer
   writes a credential-free `hub.env.example`. An owner-provided `hub.env` may
   hold `HUB_ADMIN_USER`/`HUB_ADMIN_PASSWORD`; it is validated, never printed or
   served, and is copied into every update/rollback/uninstall snapshot so a
   rollback restores the matching config. Those copies are mode `0600` inside
   `0700` directories (`config/`, `state/`, `backups/` and each snapshot), and a
   restored `hub.env` is written back as `0600`. Uninstall keeps `backups/`, so
   delete them (or use `--purge`) after rotating the password.
6. **No shell execution.** Neither the service nor the deploy tool imports
   `child_process` or uses `eval`/`new Function`.
7. **Owner files are never touched.** The tool writes only inside
   `<root>/opt/dawkins-family-hub/` and removes only files carrying its marker.

## Deployment layout

```
<root>/opt/dawkins-family-hub/
  releases/<release-id>/            verified bundle + manifest.json
  current -> releases/<release-id>  atomic switch point
  config/hub.env.example            credential-free template
  config/hub.env                    owner-provided, validated, never written
  firewall/lan-scope.txt            declarative LAN-only scope, never applied
  state/release.json                current release and timestamps
  backups/<stamp>-<reason>-<hex>/
    backup.json                     reason, previous release, file hashes
    bundle/                         copy of the previous release
    config/hub.env                  copy when it existed (0600, dirs 0700)
    firewall/lan-scope.txt          copy when it existed
```

Each release directory carries `manifest.json` with the SHA-256 of every file.
`install`/`update` verify the written release before switching `current`.
Every backup carries `backup.json` with the hashes of its own contents;
`status` re-verifies them.

## Commands

The tool is a dry run unless `--apply` is present. That is deliberate: an agent
can inspect the plan but cannot change a host implicitly.

```sh
# Plan only (default): prints the actions and writes nothing.
node web/deploy.mjs install --root /srv/family-hub
node web/deploy.mjs install --root /srv/family-hub --apply

# Update to a new release. A failing health check restores the previous one.
node web/deploy.mjs update --root /srv/family-hub --apply \
  --health-url http://127.0.0.1:8787/healthz

# Restore the newest backup whose previous release is not current.
node web/deploy.mjs rollback --root /srv/family-hub --apply

# Remove managed files, keep config/hub.env and backups.
node web/deploy.mjs uninstall --root /srv/family-hub --apply

# Inspect current release, state and verified backups.
node web/deploy.mjs status --root /srv/family-hub
```

`--json` prints the result as JSON for CI. `--purge` makes `uninstall` remove
backups too; it never removes an owner `hub.env`.

### Update and rollback semantics

1. Validate `config/hub.env` if present. A public/WAN bind, a non-mock adapter,
   or half of a credential pair aborts before any write.
2. Build a new release from the exact static allowlist plus the server modules,
   write `manifest.json`, and verify every hash.
3. Snapshot the current release, config and scope into a new backup.
4. Atomically point `current` at the new release.
5. Run the health check when `--health-url` is given. On failure, restore the
   backup and exit non-zero; the old release stays current.
6. `rollback` snapshots the pre-rollback state first, so the rollback itself is
   reversible. It chooses the newest backup whose `previousRelease` differs from
   current, skipping the no-op left by a failed update.

## LAN-only firewall scope

`web/deploy.mjs` writes `firewall/lan-scope.txt`:

```
# marker: dawkins-family-hub/lan-scope v1
service=dawkins-family-hub
transport=tcp
port=8787
bind=127.0.0.1
allow_sources=127.0.0.1/32,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
default=deny
wan=deny
```

- The default bind is loopback. For family devices, set a private literal in
  `hub.env` and `HUB_ALLOW_LAN_BIND=true`; the scope then records that address.
- Sources must be loopback or private CIDRs that cannot span WAN space.
  `0.0.0.0/0`, `::/0`, `192.0.0.0/8`, public ranges and non-private binds are
  refused.
- The tool **never applies** the scope. The owner translates it to the router's
  verified firewall backend during hardware acceptance and verifies the WAN
  refusal from an external network.

## CI

CI keeps `npm ci`, `npm test` and `npm run build`, and adds the release check:

```sh
node tests/ws6-release/demo.mjs --check
```

The demo binds loopback only, uses throwaway in-memory credentials and runs the
deployment against a temporary root. It prints one `PASS` line per invariant and
`WS6 release check: PASS` on success.

## Manual hardware acceptance (owner-gated)

Agents must not perform any step below on a live router. Run it during an
approved maintenance window with a serial or LAN recovery path available.

### Before any write

- [ ] Capture the read-only probes in [FIRMWARE-PROBES.md](FIRMWARE-PROBES.md)
      for status, Wi-Fi, storage, SMB/DLNA, WireGuard, AdGuard and Tailscale.
- [ ] Confirm the firmware's exact service manager, firewall backend, LAN
      interface names and storage paths. Do not assume `nft`, `iptables`, UCI or
      procd syntax.
- [ ] Verify OEM administration works and export the current router
      configuration and DHCP leases.
- [ ] Confirm a restore path: OEM config backup, firmware image, and the
      documented rollback below.
- [ ] Confirm the service account can read only the verified interfaces and
      cannot execute arbitrary shell commands.

### Install and LAN scope

- [ ] Build the release on a development host; verify `manifest.json` hashes.
- [ ] Copy the release to the router's target directory and point `current` at
      it. Do not serve the repository, `hub.env`, backups or the deploy tool.
- [ ] Set a private LAN literal and explicit opt-in; never bind `0.0.0.0`/`::`.
- [ ] Translate `lan-scope.txt` into the verified firewall backend so the
      service port accepts only the family LAN and denies WAN.
- [ ] From an external network, confirm the port is unreachable and the OEM
      admin interface is not newly exposed.
- [ ] From the family LAN, confirm `/healthz`, `/`, `/family/`, sign-in, CSRF
      refusal and an allowlisted read.

### Family functionality

- [ ] Cinema SMB/DLNA still plays from Kodi, Infuse, Roku and VLC with WAN
      removed.
- [ ] Little Sprouts same-Wi-Fi play still works with WAN removed.
- [ ] USB storage state and free space match `df`/`lsblk`; read-only media is
      reported as read-only.
- [ ] The printed Wi-Fi QR still joins a new device; the password and QR payload
      never appear on `/family/`.
- [ ] Remote access stays off by default; WireGuard/AdGuard/Tailscale toggles
      still fail closed for unsupported firmware.

### Reversible deployment

- [ ] Install a second release with `update`; confirm `status` shows both the
      new current and the verified backup.
- [ ] Force a failing health check and confirm the update restores the previous
      release automatically.
- [ ] Run `rollback`; confirm the previous release serves the same checks.
- [ ] Run `uninstall`; confirm only managed files are removed, `hub.env` and
      backups remain, and OEM administration/network configuration are unchanged.
- [ ] Record the commands, outputs and timestamps in the owner acceptance log.

### Abort conditions

Any of the following requires stopping and restoring the OEM state:

- a bind other than loopback/private LAN, or any WAN reachability;
- a firmware interface that does not match the captured probe;
- a failed health check that does not restore the previous release;
- any change to OEM admin, DHCP, DNS, SMB/DLNA, USB or the Little Sprouts server;
- a credential or QR secret written to logs or the served bundle, or to disk
  anywhere other than the owner's `hub.env` and its `0600` backup copies.

## Verification

```sh
node --test tests/ws6-release/*.test.js
node tests/ws6-release/demo.mjs --check
npm test
npm run build
```

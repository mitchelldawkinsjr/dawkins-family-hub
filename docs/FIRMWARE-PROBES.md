# Firmware capability probes — GL.iNet Beryl 7 (GL-MT3600BE)

This document defines what must be measured on the real router before any live
adapter is written. WS1 does **not** guess endpoints and does **not** ship a live
adapter. The mock adapter only proves the contract, gating, and fail-closed
behavior.

> Rule: capture exact commands and raw output on the device first, commit the
> redacted evidence to an issue, then shape the adapter. Never infer a service
> name, UCI path, ubus object, or HTTP endpoint from a different GL.iNet model.

## Non-negotiables

- Probe commands are read-only. No `commit`, `reload`, `restart`, `service ...
  restart`, `wifi down/up`, file writes, or firewall changes during discovery.
- Redact MAC addresses, serial numbers, public IPs, SSIDs if sensitive, keys,
  tokens, and any credentials before committing evidence.
- Unsupported or ambiguous probes map to `unsupported`; they never map to
  "probably fine".
- A live adapter is promoted only after the owner reviews evidence and approves
  a hardware test window.
- The hub service must keep OEM administration and LAN connectivity intact. A
  failed probe must not drop the management path.

## Probe matrix (all rows unverified until captured)

| Area | Question to answer on hardware | Candidate mechanism (verify, do not assume) | Evidence to capture | If unsupported |
| --- | --- | --- | --- | --- |
| Firmware identity | Exact model, firmware version, OpenWrt base, build date | `/etc/openwrt_release`, `/etc/glversion`, `ubus call system board`, `cat /proc/version` | Full file contents / JSON, redacted | Model/version `unknown`, capabilities unsupported |
| Config access | Which UCI namespaces exist and are safe to read | `uci show`, `uci get <namespace>` | Namespace list and representative values | Skip capability |
| Service control | Which init/ubus services exist and how status is queried | `ubus list`, `ls /etc/init.d`, `ubus call service list` | Object/service names, status output | Skip capability |
| Wi-Fi status | SSID, encryption, channel, client count, radios | `ubus call network.wireless status`, `iwinfo`, `iw dev`, `iw station dump` | JSON/text output, interface names | Wi-Fi read unsupported |
| Wi-Fi restart | Exact safe command and blast radius | OpenWrt `wifi reload/up`, GL service script, ubus method | Command, before/after state, LAN link behavior | Wi-Fi restart unsupported |
| LAN clients | DHCP leases and wireless associations | ubus DHCP objects, `/tmp/dhcp.leases`, `iw station dump` | Field names, timestamps, duplicates | Clients unsupported |
| WAN state | Logical interface names, uptime, IP, DNS | `ubus call network.interface.wan status`, `ip -4 addr`, `ifstatus wan` | JSON output, interface mapping | WAN status unsupported |
| Internet reachability | How to distinguish LAN-up/WAN-down from fully offline | ping/DNS probe design, `ubus` WAN status | Behavior with WAN cable removed | Offline state only |
| Traffic counters | Interface counters and reset behavior | `/proc/net/dev`, `ubus call network.interface.* status` | Counter names, wrap/reset observations | Traffic unsupported |
| Storage | USB mount path and health | `mount`, `df -h`, `lsblk` | Mount point, filesystem, read-only flag | Storage unsupported |
| Cinema SMB/DLNA | Service names, config paths, share roots | `ubus list`, `/etc/config/samba4`, `/etc/config/minidlna`, process list | Service name, share path, port | Cinema status unsupported |
| WireGuard | Package, interface names, peer status | `wg show`, UCI `network` namespaces, ubus status | Interface/peer output shape with redaction | WireGuard unsupported |
| AdGuard Home | Binary/service name and status/control method | `ps`, init scripts, `ubus list`, AdGuard API/CLI if present | Service name, status output, control command | AdGuard unsupported |
| Tailscale | Package, daemon, auth state, exit-node listing | `tailscale status --json`, init scripts, ubus | Redacted JSON shape | Tailscale unsupported |
| OEM admin | How the stock UI authenticates and whether it is reusable | HTTP session flow, cookies, CSRF tokens, ports | Request/response shapes with secrets removed | Hub keeps its own auth; do not reuse OEM sessions |

## Probe procedure (owner-run, read-only)

1. Record model and firmware identity from the stock UI and shell.
2. Enumerate `ubus list`, init scripts, and installed packages relevant to the
   matrix. Save the raw list.
3. Run only read-only status commands from each row. Save raw output.
4. Remove WAN and repeat WAN/internet rows to observe offline behavior.
5. Record which commands are absent, which need root, and which are ambiguous.
6. Redact secrets and attach the evidence to the WS1 follow-up issue.
7. Update the mock fixtures to match the captured output shapes.
8. Implement a live adapter behind `server/adapters/contract.js` only after the
   owner approves a hardware test window. Keep `HUB_ADAPTER=mock` as the default.

## Promotion criteria for a live adapter

- Evidence attached for every capability the adapter claims.
- Capability matrix maps one-to-one to allowlisted operations.
- Read paths tested first; mutations require a separate owner-approved window.
- No WAN listener; service binds loopback or a private LAN literal.
- Rollback plan and OEM admin access verified before any write.
- Automated tests use recorded fixtures and a tripwire adapter that proves the
  mutation callback is not called when a capability is missing or unsupported.
- Owner performs final hardware acceptance; agents do not deploy.

## WS1 behavior

- `HUB_ADAPTER` defaults to `mock`.
- Any other value fails startup with an explicit message.
- `probeFirmware` treats probe errors, malformed responses, and non-`supported`
  values as `unsupported`.
- `GET /api/capabilities` reports `reachable: false` and unsupported
  capabilities when the probe fails, without echoing the underlying error.

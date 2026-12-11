# WS5 — Cinema and Little Sprouts family portal

The family portal is a separate, read-only page at `/family/`. It gives the
family the Cinema instructions for **Kodi, Infuse, Roku and VLC**, the USB
storage status and the **Little Sprouts** same-Wi-Fi room instructions. It is
not the administrator dashboard: it has no sign-in form, credential reveal,
Wi-Fi QR payload, service toggle or network write.

- [Family page](../web/family/index.html)
- [Portal model](../web/family/portal.js)
- [Portal renderer](../web/family/portal-view.js)
- [Page wiring](../web/family/family.js)
- [Tests](../tests/ws5-family)

## What it does

1. **Cinema.** Shows the verified USB volume(s), the SMB share and the DLNA
   server name, then app-specific steps:
   - **Kodi** — SMB network location (with UPnP/DLNA as a fallback);
   - **Infuse** — SMB share;
   - **Roku** — the DLNA server through Roku Media Player (Roku does not browse
     SMB natively);
   - **VLC** — SMB or UPnP/DLNA.
2. **USB storage status.** State (`ready`, `no drive`, `unavailable`), volume
   labels, filesystem, free/total bytes and read-only flags.
3. **Little Sprouts.** Same-Wi-Fi room instructions. The copy distinguishes
   **internet offline** (LAN is up, so the room and Cinema still work) from
   **LAN down** (devices cannot discover the room). It never restarts the game
   server, changes rooms or edits SMB/DLNA/USB. **No game/server changes.**
4. **Printed Wi-Fi QR recommendation.** The join card tells the family to print
   the QR from the hub dashboard before adding a new device. The portal never
   renders the Wi-Fi password or a QR payload.

Offline-first: no CDN, no remote font/image, no runtime dependency. The page is
vanilla HTML/CSS/JS and is served from the same origin as the hub API.

## Session and security model

- The page starts with the static instructions visible. Live USB and network
  badges require a server-confirmed session (`GET /api/session`); without one
  they read **Locked** and no operation is called.
- Every live read goes through `POST /api/operations/media.status` (and the WS3
  `network.status` read) with the session cookie and `x-csrf-token`, so the WS1
  LAN guard, session, CSRF, allowlist and fresh capability probe apply.
- There is no mutation. The stream cannot start, stop, restart or reconfigure
  SMB, DLNA, USB storage or the Little Sprouts game server.
- Malformed, inconsistent or substituted evidence is refused. A good previous
  reading is kept and marked stale instead of being replaced with unverified
  data.
- The SMB server address comes from the browser's own origin host, not from a
  firmware field, so a response cannot inject a remote URL into the
  instructions.
- No credentials, tokens, mount paths, QR payloads, admin actions or remote
  origins are rendered, stored or logged.

## Integration contract (owned by the wiring stream)

```
POST /api/operations/media.status      (session + x-csrf-token required)
200 { "operation": "media.status",
      "result": {
        "available": true,
        "observedAt": "2026-12-11T20:00:00.000Z",
        "usb": {
          "state": "ready",
          "volumes": [
            { "label": "Cinema", "filesystem": "ext4",
              "totalBytes": 2000000000000,
              "freeBytes": 500000000000,
              "readOnly": false }
          ]
        },
        "cinema": {
          "smb":  { "available": true, "share": "Cinema" },
          "dlna": { "available": true, "name": "Beryl Cinema" }
        }
      } }
```

Rules the client relies on:

- `available: false` means this firmware does not expose the media overview. It
  is a supported answer, rendered as unavailable with the instructions still
  usable. Do not report a guessed share or server name.
- `usb.state` is `"ready" | "empty" | "unavailable"`. `ready` requires at least
  one volume; the other states must have an empty `volumes` list.
- Volume byte counters are non-negative safe integers with `freeBytes <=
  totalBytes`. `readOnly` is required. Filesystem names outside the known list
  render as "unknown".
- `cinema.smb.share` is required only when `smb.available` is true; the same
  applies to `cinema.dlna.name`. The portal builds `smb://<page-host>/<share>`
  itself.
- The operation takes no request arguments. The server ignores the body; no
  share, path, command or service name can be supplied by the page.
- Add one capability entry in `server/operations.js` and the adapter probe, so
  unsupported firmware returns `409 capability_unsupported` and the card fails
  closed. No mutation operation is part of WS5.
- The family page must be mounted on the same origin as `/api/*` together with
  the existing WS2/WS3 browser modules. Do not serve `serve.mjs`.

## Run it

The preview serves the real family page and the guarded stand-in over loopback:

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
PREVIEW_PORT=8788 node web/serve.mjs
```

Open <http://127.0.0.1:8788/family/>. Without an injected `mediaProvider` the
live card shows "not available on this firmware"; the instructions still work.

Run the WS5 fixture end to end (signed-in read, rendered cards, offline mode):

```sh
HUB_ADMIN_USER=admin HUB_ADMIN_PASSWORD='choose-a-local-password' \
node tests/ws5-family/demo.mjs --check
```

The demo only injects in-memory providers into the preview harness. It never
reads or writes a router.

## Hardware acceptance (owner-gated)

Capture the **Storage** and **Cinema SMB/DLNA** rows in
[FIRMWARE-PROBES.md](FIRMWARE-PROBES.md) before promoting any live adapter:

- exact USB mount state, filesystem, capacity and read-only flag (`mount`,
  `df -h`, `lsblk`) on the installed firmware;
- exact SMB share name (`/etc/config/samba4` or the verified service) and DLNA
  server name (`/etc/config/minidlna` or the verified service);
- confirm the family page loads from the LAN with WAN removed while Cinema and
  Little Sprouts play still work;
- confirm the portal performs no service restart or configuration write and
  that OEM administration is untouched.

## Tests

```sh
node --test tests/ws5-family/*.test.js
npm test
npm run build
```

Coverage: media validation and substituted evidence, USB bounds and
inconsistencies, app instructions for all four clients, offline-vs-LAN
messaging, session gating, real-HTTP refusals that assert the provider was
never called, static allowlist and CSP, and secret/markup-free rendering.

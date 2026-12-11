# PWA offline deployment and cold-start acceptance

This document chooses and validates the **supported offline path** for the
travel companion. It is an owner-gated hardware procedure; agents never deploy
to or modify the live router.

## 1. The constraint that decides the design

A browser Progressive Web App can use a service worker — the thing that makes
an offline cold start possible — only in a **secure context**:

- a trusted `https://` origin, or
- `http://localhost` / `http://127.0.0.1` for development.

`http://192.168.8.1:8788` is **not** a secure context. A self-signed HTTPS
certificate that the phone shows a warning for is **not** a trusted origin
either. In both cases the app must run online-only; `web/travel/app.js` detects
this and shows the honest offline-unavailable note instead of pretending.

The travel service enforces the same rule at startup:

- loopback bind + loopback HTTP is allowed for development/CI;
- a LAN bind requires an `https:` origin (`lan_origin_must_be_https`);
- a LAN HTTP origin is refused even with a friendly DNS name.

## 2. Router reality check (GL.iNet Beryl 7 / GL-MT3600BE)

The stock OEM administration UI is a separate service with its own credentials
and network configuration. It is **not** the travel companion origin:

- Reusing the OEM admin origin would mix router administration with family
  travel data, violating the separation rule in `AGENTS.md`.
- On stock GL.iNet firmware the admin UI is normally HTTPS with a
  **self-signed** certificate. Family phones do not trust that certificate by
  default, so it is not a secure context for a service worker. Verify the
  exact firmware rather than assuming.
- Certificate installation, TLS termination packages and available ports vary
  by firmware version. Agents must not guess or write firmware configuration.

Owner verification on the exact device (read-only observations):

1. Open the OEM admin UI and inspect the certificate issuer/subject. If it is
   self-signed and the device shows a warning, it cannot host the offline PWA.
2. In the device browser console, check `window.isSecureContext` and
   `"serviceWorker" in navigator` on the proposed travel origin. Both must be
   true; a certificate warning or `SecurityError` means stop.
3. Confirm the chosen travel port is reachable only from the LAN (see §6).
4. Record the firmware version, certificate issuer and port in the issue/PR.
   This is the “actual deployment” evidence; no live deployment is performed
   by an agent.

## 3. Supported deployment choice

### Option A — trusted HTTPS (chosen default for the PWA)

Use a dedicated travel origin such as `https://travel.dawkins.lan:8443` whose
certificate is trusted by every family device. Either:

- a **private CA** (for example `mkcert`) with its root installed on each
  phone/tablet, issuing a long-lived certificate for `travel.dawkins.lan`; or
- a **public CA** certificate for a real hostname via DNS-01, renewed
  automatically (requires occasional WAN access for renewal, not for runtime).

TLS may terminate in a small reverse proxy on the router (if the exact firmware
supports it) or on a LAN host. In either case:

- proxy only to the travel service, never to router admin;
- bind the travel service to loopback behind the proxy where possible;
- set the service `origin` to the exact external origin, including port;
- keep the travel origin on a different hostname/port from OEM admin;
- never forward the travel port on the WAN.

If the exact firmware cannot install a trusted certificate or a suitable proxy,
**do not use Option A on that firmware**. Use Option B or leave the travel app
online-only.

### Option B — native wrapper fallback

If the owner will not install a private CA root on family devices, wrap the
same `web/travel` assets in a native WebView shell (for example Capacitor):

- assets are bundled locally, so no service worker/HTTPS secure-context
  requirement applies to the shell;
- sync still uses HTTPS (or a pinned certificate) to the travel service;
- the same `core.js`/`store.js`/`sync-client.js` contract and “no credentials
  in cache” rule apply;
- do not enable remote code loading, cleartext traffic, or a WebView that
  bypasses authentication.

The wrapper is a **fallback**, not implemented in WS1. Its build and signing
are a separate owner-approved workstream.

### Not supported for offline

`http://<LAN-IP>:<port>` and untrusted self-signed HTTPS. They may be used for
an online-only demo, but must not be presented as offline-capable.

## 4. Reference service (development/CI)

The Node service in `server/travel/` is the tested reference, not the on-router
runtime. On the router, the eventual implementation must be firmware-compatible
and must not require Node or Docker. The wire contract, limits and security
rules in `docs/travel/architecture.md` are the contract that implementation
must preserve.

Run the reference on loopback (secure context):

```sh
npm run travel:demo
# prints an origin, ephemeral passcodes and a one-time bootstrap code
# open http://127.0.0.1:8788/
```

Run the read-only preflight against any candidate origin:

```sh
npm run travel:preflight -- --url https://travel.dawkins.lan:8443
```

The preflight checks the origin policy, health/schema, shell, CSP/nosniff
headers, no CORS wildcard, service worker, manifest, unauthenticated pull
refusal, and originless push refusal. It does not install a certificate or
prove browser trust; the device checklist below does that.

## 5. Supported devices and offline cold-start acceptance

Supported baseline:

- iPhone/iPad, iOS/iPadOS 16.4 or later, Safari, installed to the Home Screen.
- Android phone/tablet, Chrome 120 or later, installed to the Home Screen.

Exact device models/OS versions must be recorded with the evidence. If a device
cannot install a trusted certificate, it is not supported for the PWA offline
path (Option B only).

Owner acceptance procedure (perform on each supported device):

1. **Preconditions**: trusted certificate (no browser warning), travel service
   reachable on the LAN, WAN disconnected or the travel port blocked at the
   firewall, and a second enrolled device available for sync verification.
2. **Online setup**: open the trusted origin, enroll with the one-time code,
   sign in with the family passcode, create a trip and a journal entry, then
   install the app to the Home Screen. Confirm DevTools/Application shows the
   service worker activated and the shell cached.
3. **Cold start offline**: enable airplane mode (or disable Wi-Fi), force-quit
   the app, and relaunch from the Home Screen. The shell must render, the trip
   and journal must render from the local cache, and the app must show the
   offline state. No network request may be required.
4. **Offline write**: add a journal entry while still offline. It must appear
   immediately, remain after another force-quit/relaunch, and be queued (not
   reported as synced).
5. **Credential scan**: in browser/devtools storage, confirm the localStorage
   keys contain only `dfh.travel.*` and that no passcode, enrollment code or
   64-hex session token appears. Confirm the service worker cache contains only
   static shell assets (no `/api/` responses).
6. **Reconnect**: re-enable Wi-Fi, sign in again (the token was memory-only),
   and confirm the queued entry reaches the service and appears on the second
   device after its sync. Confirm no duplicate cursor entry.
7. **Revocation**: from a parent device, revoke the test device. Confirm its
   next sync is refused (401) and no data changes server-side.
8. **Insecure-origin negative test**: open the same app over plain LAN HTTP (or
   an untrusted self-signed cert). Confirm the app shows the offline-unavailable
   note and does **not** register a service worker.
9. **Evidence**: attach screenshots/timestamps for steps 2–8, the device/OS
   versions, certificate issuer, firmware version and the preflight output.
   Hardware acceptance remains an owner gate.

Automated CI proof (loopback is a secure context, so the same code path runs):
`tests/travel/offline-cold-start.test.mjs` drives the real `app.js`/`sw.js`
through online setup, a dead-network cold start, an offline write, the
credential/cache scan, and reconnect/sync.

## 6. No-WAN checklist

- [ ] No port forward, DMZ, UPnP or “remote access” rule for the travel port.
- [ ] The service binds loopback or an RFC1918 LAN address — never `0.0.0.0`.
- [ ] The external travel origin is LAN-only; WAN DNS does not resolve to it.
- [ ] Router firewall allows the travel port from the family LAN only.
- [ ] From a cellular connection, the travel origin, `/health` and `/api/*` are
      unreachable.
- [ ] The travel origin is distinct from the OEM admin origin; the OEM admin
      remains authenticated and unchanged.
- [ ] Preflight passes against the LAN origin with no public-IP origin.

## 7. Rollback

Stop the travel service and remove/disable its LAN firewall rule; the PWA
becomes online-only and shows cached data until the origin is unavailable.
Revoke or delete the travel origin certificate and private key if the host is
retired. The family data file is independent of router firmware; back it up
according to the household backup policy. No router admin configuration is
changed by this workstream.

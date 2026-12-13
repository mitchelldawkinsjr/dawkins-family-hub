# Travel M3 — release acceptance (WS7)

WS7 is the integration and release-acceptance gate for the travel companion.
It does not add a feature stream, route, bind, configuration value or storage
key. It proves that the M1 and M2 streams ship as one coherent, offline-first
release and that the trust boundaries still hold at the release boundary.

Status: **reference implementation, verified with mocks on loopback.** No agent
deploys to a router, installs a certificate, applies firewall rules or writes
firmware. The PWA offline path and any live LAN origin remain owner-gated
hardware acceptance.

## What is being released

| Stream | Included surface | Release proof |
| --- | --- | --- |
| WS2 | Shared itinerary days, activities and meeting points; parent editing, child read-only schedule | Rendered from the real app after a real sync; child role redaction |
| WS3 | Offline tickets, reservations and travel documents with masked references | Rendered masked; child pull omits confirmation/number; parent pull keeps them |
| WS4 | Safety center, bundled country reference and validated `tel:` rows | Rendered offline; emergency contact and country numbers present |
| WS5 | Packing/trip-preparation lists and one-way family notices | Rendered online and after an offline relaunch; child tick-only rule |
| WS6 | Starlink Mini planning and LAN/uplink/internet awareness | LAN up when the hub health probe passes; WAN/internet stay "not reported" |
| WS7 | Release manifest, precache check, preflight, CI acceptance demo | `web/travel-release.mjs` + `tests/ws7-release/demo.mjs --check` |

The PWA files are the exact static allowlist in
[`server/travel/app.mjs`](../../server/travel/app.mjs); the runtime service is
`app.mjs`, `auth.mjs`, `config.mjs`, `store.mjs` and `server/rate-limit.js`.
`cli.mjs` and `preflight.mjs` are owner/development tools and are not served.

## Release manifest

[`web/travel-release.mjs`](../../web/travel-release.mjs) is read-only over the
repository. It hashes every shipped file and derives the release id from the
role + path + SHA-256 of that exact file set.

```sh
# Print the manifest summary and verify it.
node web/travel-release.mjs --check

# Machine-readable form for a release record.
node web/travel-release.mjs --check --json

# Write a manifest only to the path you name (never into the served bundle).
node web/travel-release.mjs --write /tmp/travel-release.json

# Verify an already-running origin as well (read-only preflight).
node web/travel-release.mjs --check --url https://travel.dawkins.lan:8443
```

The check fails closed when:

- a required asset is missing from the service's exact static allowlist;
- the service-worker `PRECACHE_URLS` and the served shell disagree;
- a manifest file is extra, missing, duplicated, role-mismatched or has a
  different SHA-256;
- the derived release id does not match the file set;
- the release schema or static route map drifted;
- a private key, 64-hex token, bearer token or literal credential assignment
  appears in a shipped file.

A tampered manifest cannot hide a changed file: the verifier re-hashes from
disk and re-scans the bytes rather than trusting the recorded values.

## Preflight

The read-only preflight from V2 WS1 stays the owner's origin check:

```sh
npm run travel:preflight -- --url https://travel.dawkins.lan:8443
```

It refuses plain LAN HTTP and public IP origins, and checks health/schema, the
shell, CSP/nosniff/frame headers, no CORS wildcard, the service worker, the
manifest, unauthenticated pull refusal and originless push refusal. It does not
prove a browser trusts the certificate; the device checklist in
[pwa-offline-deployment.md](pwa-offline-deployment.md) does that.

## Automated acceptance

The release demo starts the real reference service on loopback, uses throwaway
credentials, pushes one dataset that spans every stream, checks the trust
boundaries, then drives the real `app.js`/`sw.js` online and through an offline
cold start:

```sh
node tests/ws7-release/demo.mjs --check
```

It prints one `PASS` line per invariant and `WS7 release check: PASS`. It
verifies:

1. the release manifest and precache match the served bundle;
2. the preflight passes on the loopback origin;
3. a parent can push and read every travel record type;
4. a child pull redacts booking references and document numbers;
5. a child can tick only the assigned packing item;
6. child attempts to mutate trips, wallet, safety or notices are refused with
   `role_forbidden` and the store and pull-log sequence do not move;
7. revocation makes the old child token return `401`;
8. every card renders from one synced release;
9. an offline relaunch serves the cached shell and cached cards with no session
   and no server write;
10. local storage and the service-worker cache hold no passcode, session token
    or `/api/` response.

`npm test` discovers the WS7 suite through the existing `node --test` entry
point. CI adds the release demo after `npm test` and `npm run build`.

## Trust boundaries

- The travel service is separate from router administration. It has no admin
  route, no shell execution and no firmware write.
- No WAN listener: the reference service binds loopback by default, and a LAN
  bind requires a trusted HTTPS origin in the existing config.
- Every mutating route requires the exact same-origin `Origin` header plus a
  bearer session token (never a cookie). Unauthenticated and cross-origin
  writes are refused before the store.
- Authorship and `familyId` are re-stamped from the authenticated session.
- Sensitive wallet fields are stripped for child and anonymous pulls.
- A refused mutation never touches the store, never burns a pull-log sequence,
  and never resurrects a tombstone.
- The release manifest is scanned for secret material, and the served set
  cannot include the service, deploy, preflight, CLI or repository files.
- The service worker never caches `/api/` responses or credential material.

## CI

```yaml
- run: npm ci
- run: npm test
- run: npm run build
- run: node tests/ws7-release/demo.mjs --check
```

The router release check and the packing/notices demo remain separate CI steps
because they exercise the router bundle and the travel PWA respectively.

## Manual hardware acceptance (owner-gated)

Agents must not perform any step below on a live router. Run it in an approved
maintenance window with a recovery path available.

### Before any write

- [ ] Capture the read-only probes in
      [FIRMWARE-PROBES.md](../FIRMWARE-PROBES.md) for the router services you
      intend to use.
- [ ] Confirm the travel origin is distinct from the OEM admin origin and has a
      certificate trusted by every family device (or use the native-wrapper
      fallback).
- [ ] Confirm the travel port is reachable only from the family LAN and that no
      port forward, DMZ, UPnP or remote-access rule exists.
- [ ] Confirm `window.isSecureContext` and service-worker support on the exact
      device/OS, and record the versions.

### Release checks

- [ ] Run `node web/travel-release.mjs --check` and record the release id.
- [ ] Run `npm run travel:preflight -- --url <trusted-origin>` and attach the
      output.
- [ ] Enroll a parent device, sign in, and create one record from each stream.
- [ ] Enroll a child device; confirm it sees the itinerary, safety, packing and
      notices, but no booking reference or document number.
- [ ] Confirm a child cannot edit a trip, wallet record, safety contact or
      notice, and that a revoked child is refused with `401`.
- [ ] Force-quit and relaunch in airplane mode; confirm the shell, itinerary,
      wallet, safety, packing and last notice render with no LAN.
- [ ] Confirm local storage contains only `dfh.travel.*` keys and the
      service-worker cache contains only shell assets.
- [ ] From a cellular connection, confirm the travel origin and `/api/*` are
      unreachable and the OEM admin interface is unchanged.

### Rollback

- [ ] Stop the travel service and remove or disable its LAN firewall rule; the
      PWA becomes online-only and shows cached data until the origin is
      unavailable.
- [ ] Delete the travel origin certificate and private key if the host is
      retired.
- [ ] Keep the family data file according to the household backup policy. It is
      independent of router firmware.
- [ ] Record commands, outputs, release id and timestamps in the owner
      acceptance log.

### Abort conditions

- a bind other than loopback/private LAN, or any WAN reachability;
- an untrusted certificate or an insecure origin presented as offline-capable;
- a release check or preflight failure;
- a child device receiving a booking reference or document number;
- a credential, session token or `/api/` response in storage or the cache;
- any change to OEM administration, DHCP, DNS, SMB/DLNA, USB or the Little
  Sprouts server.

## Verification

```sh
node web/travel-release.mjs --check
node --test tests/ws7-release/*.test.mjs
node tests/ws7-release/demo.mjs --check
npm test
npm run build
```

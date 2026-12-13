# Travel companion architecture (V2 WS1)

Status: implemented as a **tested reference service + installable PWA**. No live
router deployment is performed by agents. The reference service defines the
protocol contract; a later workstream may implement the same contract in a
firmware-lightweight runtime (no Node or Docker on the router). The travel
companion deliberately contains **no custom chat**; family messaging stays in
MSC for Me or WhatsApp. See `AGENTS.md`, `docs/travel/threat-model.md`, and
`docs/travel/pwa-offline-deployment.md`.

## 1. Components and separation from router administration

| Component | Path | Responsibility |
|-----------|------|----------------|
| PWA shell | `web/travel/` | Vanilla HTML/CSS/JS, service worker, local cache, outbox, UI |
| Shared model | `web/travel/lib/core.js` | Schema, validation, limits, conflict policy, role rules |
| Local store | `web/travel/lib/store.js` | Trip-only localStorage cache, outbox, quarantine |
| Sync client | `web/travel/lib/sync-client.js` | Pull/push, cursor, memory-only session token |
| Reference service | `server/travel/` | Auth, family store, HTTP allowlist, persistence |
| Preflight | `server/travel/preflight.mjs` | Read-only origin/security checks for an owner-managed deployment |

The travel service is deliberately **not** the router admin service:

- its routes are a fixed allowlist (`/health`, static shell assets, `/api/travel/*`);
- it never imports or calls `ubus`, LuCI, `gl-sdk`, `opkg` or shell execution;
- it has its own storage directory, its own sessions and its own origin;
- it has no admin credential, firmware write or network-configuration route.

Deploy it on a dedicated travel origin (for example
`https://travel.dawkins.lan:8443`), not on the router administrator origin.
Separation is also enforced by tests in `tests/travel/server-surface.test.mjs`
(route allowlist, path traversal, source hygiene).

## 2. Local-first trip data model

Every record is an envelope validated by `validateEnvelope()` in the shared
module, so the browser and service cannot disagree:

```json
{
  "schema": 1,
  "type": "trip",
  "id": "b0f0b7de-2f6e-4d4d-9d3b-0e6b0f6d4a11",
  "familyId": "dawkins",
  "fields": { "title": "Cabin weekend", "destination": "Blue Ridge",
              "startDate": "2026-07-04", "notes": "" },
  "version": 3,
  "updatedAt": 1783000000000,
  "updatedBy": "d_4c1f...",
  "deleted": false
}
```

| Type | Required fields | Optional fields |
|------|-----------------|-----------------|
| `trip` | `title` (≤120 chars) | `destination` (≤120), `startDate` (`YYYY-MM-DD` or empty), `notes` (≤2000) |
| `journal-entry` | `tripId` (id), `text` (≤4000), `at` (epoch ms integer) | `who` (≤60, display name) |
| `packing-item` (M2 WS5) | `tripId` (id), `label` (≤200), `packed` (boolean) | `category` (`documents`, `clothing`, `gear`, `toiletries`, `prep`, `other`), `assignedTo` (enrolled device id, ≤64) |
| `check-in` | `tripId` (id), `place` (≤120), `at` (epoch ms integer) | `who` (≤60, display name) |
| `announcement` (M2 WS5) | `tripId` (id), `text` (≤1000), `at` (epoch ms integer) | `who` (≤60, display name), `pinned` (boolean) |
| `itinerary-day` (M1 WS2) | `tripId`, `date` (`YYYY-MM-DD`), `timeZone` (IANA) | `title` (≤120), `notes` (≤2000) |
| `itinerary-activity` (M1 WS2) | `tripId`, `date`, `timeZone`, `title` (≤160) | `startTime`/`endTime` (`HH:MM`, ordered), `location` (≤160), `address` (≤300), `notes` |
| `meeting-point` (M1 WS2) | `tripId`, `timeZone`, `label` (≤120), `emergency` (boolean) | `date`, `time`, `address` (≤300), `instructions` (≤2000) |
| `ticket` (M1 WS3) | `tripId`, `kind`, `title` (≤160), `date`, `timeZone` | `provider`, `confirmation` (sensitive), `passenger`, `time`, `endDate`, `endTime`, `location`, `destination`, `seat`, `gate`, `notes` |
| `reservation` (M1 WS3) | `tripId`, `kind`, `title` (≤160), `date`, `timeZone` | `provider`, `confirmation` (sensitive), `time`, `endDate`, `address`, `phone`, `notes` |
| `travel-document` (M1 WS3) | `kind`, `title` (≤160) | `holder`, `number` (sensitive), `issuingCountry`, `issueDate`, `expiryDate`, `notes` |
| `emergency-contact` (M1 WS4) | `kind`, `name` (≤80), `phone` (dialable), `primary` (boolean) | `relationship` (≤40), `notes` (≤500) |

`check-in` is the family remote's "I'm heading to…" pin. Like journal entries
and packing items, a child device may create it (only its own) but never
tombstone it.

`packing-item` is shared and may be assigned to one enrolled device. A child
may add their own item and may tick the completion box on an item they authored
or that a parent assigned to them; a child cannot rename, re-categorise,
re-assign, move or tombstone an item. Only a parent creates, edits or assigns
shared items. The render order is deterministic (category, unpacked first,
label, id) so two devices holding the same records show the same checklist.

`announcement` is a parent-authored, one-way trip notice. It is deliberately
**not chat**: there is no recipient list, reply field, read receipt or delivery
state. A parent may create, edit or tombstone one; a child may only read it.
Notices are ordinary synced records, so the last notice a phone pulled stays
readable offline. The UI labels it a saved notice and states that delivery
cannot be confirmed.

`check-in` and the itinerary, wallet, safety and M2 organization types are
additive within schema v1: an older build quarantines a type it does not know. A
trip also gains the optional `countryCode` (M1 WS4) and `uplink` (M1 WS6)
fields. `confirmation` and document `number` are **sensitive fields**: the wallet
stores them so it works offline, masks them until an explicit reveal, and the
service omits them from a child or anonymous pull. A parent edit pushed from a
redacted copy keeps the stored value unless the parent explicitly blanks it; the
M1 stream map and the file/route configuration footprint are in
[../README.md](../README.md#travel-m1--core-travel-tools).

- `id` is a UUID (hyphenated); `familyId` and `updatedBy` are **re-stamped
  server-side from the authenticated session**, so a client cannot claim
  another family or device.
- Unknown top-level fields are tolerated for forward compatibility, but the
  whole envelope must stay under `maxRecordBytes` (16 KiB).
- `deleted: true` is a tombstone. It is an ordinary record for merging; it is
  never rendered and never silently removed.
- `version` is a per-record Lamport counter. A writer starts the record at 1
  and bumps from the highest version it has seen. The server does not invent a
  version, so a stale offline edit cannot jump ahead accidentally.
- `updatedAt` is the client clock at write time. It is only a tiebreaker; the
  clock is never trusted as a security control.

## 3. Device enrollment and parent/child access

```text
bootstrap code (config, one-time, TTL 24h)
        │
        ▼
POST /api/travel/enroll ──► device { id: d_<24 hex>, role: parent }
        │
        ├─ parent can POST /api/travel/devices/enroll-codes { role: "parent"|"child" }
        │       └─ one-time TRV-XXXX-XXXX, TTL 15 min
        │
        ▼
POST /api/travel/session { deviceId, passcode }
        └─ 64-hex bearer token, TTL 12h, memory-only
```

- Passcodes are supplied at process start and held as salted SHA-256 hashes;
  plaintext never reaches disk. Passcodes are validated against the **device's
  role**, so the kid passcode on a parent device is refused.
- Enrollment codes are one-time, short-lived, stored hashed, and refused
  generically (`invalid_enroll_code`) when unknown. Replaying a used code is
  `code_already_used` during its lifetime; expired codes are refused.
- Sessions are bearer tokens in memory only. Revoking a device deletes its
  sessions immediately. Restarting the service drops all sessions, while
  unused enrollment codes and the hashing salt survive in `family.json`.
- All POSTs require the exact same `Origin` header (CSRF barrier) in addition
  to the bearer token. Cookies are not used, so a cross-site page has no
  ambient credential to ride.

Authorization matrix (enforced in `authorizeMutation()` before any merge):

| Operation | Parent | Child |
|-----------|--------|-------|
| Create/edit/tombstone trips | ✅ | ❌ |
| Append own journal entry | ✅ | ✅ |
| Add own packing item | ✅ | ✅ |
| Tick a packing item they authored or were assigned | ✅ | ✅ |
| Rename/re-categorise/re-assign/move any packing item | ✅ | ❌ |
| Create/edit/tombstone family announcements | ✅ | ❌ |
| Edit another device's record | ✅ | ❌ |
| Tombstone any record | ✅ | ❌ |
| Mint enrollment codes / revoke devices | ✅ | ❌ |
| Pull family records | ✅ | ✅ |

A refused mutation never reaches the store and never burns a pull-log sequence.

## 4. Sync protocol

Endpoints (all JSON, `Cache-Control: no-store`):

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/health` | none | Liveness and schema version |
| `POST` | `/api/travel/enroll` | enrollment code + exact Origin | Create a device |
| `POST` | `/api/travel/session` | device id + passcode + exact Origin | Mint a session |
| `POST` | `/api/travel/devices/enroll-codes` | parent bearer + exact Origin | Mint a one-time code |
| `POST` | `/api/travel/devices/revoke` | parent bearer + exact Origin | Revoke a device |
| `GET` | `/api/travel/devices` | parent bearer | Non-revoked devices as `{ deviceId, name, role }` only, for the packing assignee picker |

A rejected push result carries the hub's current copy (`record`, redacted for the pushing role) or none; the device overwrites its refused local copy with it, or drops it, so it converges on the hub.
| `GET` | `/api/travel/sync/pull?cursor=N&limit=M` | bearer (any role) | Snapshot/delta pull |
| `POST` | `/api/travel/sync/push` | bearer (any role) + exact Origin | Batch push |

Pull:

- `cursor=0` (or a cursor ahead of the server) returns a bounded snapshot of
  current records and `{ snapshot: true, cursor: seq }`.
- A delta returns changelog entries after the cursor, at most `maxPullPage`,
  with `truncated: true` while more remain.
- If the cursor predates the retained changelog window, the service answers
  `409 { error: "cursor_stale", resync: true }`. The client resets to cursor 0
  and immediately re-snapshots in the same sync loop.
- Pull responses include `usage` (live records, tombstones, bytes, cap).

Push:

- Body is `{ "changes": [envelope, ...] }`, at most `maxPushBatch` (50) and
  at most 2 MiB. `Content-Type: application/json` is required.
- The server re-stamps `familyId` and `updatedBy` from the session, validates
  each envelope, applies the role rules, checks the family cap, merges, and
  returns one result per input in order:
  - `applied` — this push is the new authoritative record (or an idempotent
    exact replay);
  - `superseded` — an existing record won; the response includes the winner
    so the client converges;
  - `rejected` — validation/role/cap failure; the reason is explicit.
- Every applied/superseded entry advances the family cursor exactly once.
- A rejected or refused entry never changes the store or the cursor.

Client sequence (`sync-client.js`): authenticate if needed → flush the outbox
in bounded batches → pull until not truncated. A `401` clears the in-memory
session; the outbox is retained for the next successful sign-in. A transport
failure is reported as `offline`, never as success.

## 5. Conflict policy and convergence

`mergeRecords()` is shared by client and server and is total and deterministic:

1. Higher `version` wins, regardless of clock.
2. Equal version: later `updatedAt` wins.
3. Equal version and clock: lexicographically larger `updatedBy` wins.
4. Identical `(version, updatedAt, updatedBy)` is an idempotent replay: the
   incumbent is kept and the push is reported `applied` without burning a
   sequence.

Consequences:

- Push order does not change the winner. A late, losing edit receives
  `superseded` plus the authoritative record.
- Tombstones participate in the same order, so a stale lower-version edit
  cannot resurrect a deleted record.
- The server's author re-stamping means the tiebreak is between real enrolled
  devices, not a client-supplied string.
- There is no automatic field-level merge. Trips and journal text are
  whole-record conflicts; the loser is surfaced rather than silently lost.
  Journal and packing records are append-mostly, so collisions are rare.
- A checklist tick is a normal version bump on the whole packing record. When
  two devices tick the same item at the same version, the later `updatedAt`
  wins and the other device receives `superseded` plus the authoritative
  record. A child may only send a tick that leaves label, category, trip and
  assignment byte-for-byte unchanged, so a stale child write cannot re-assign
  or rename an item.
- Announcements follow the same whole-record rule. An older notice cannot
  resurrect over a newer one, and no record carries a delivery/read state.

## 6. Schema/version policy

- `SCHEMA_VERSION = 1` in the shared module. Every record carries it.
- A record with a **newer** schema is rejected (`schema_version_ahead`) — fail
  closed, never merged by an older build. Older/unsupported is
  `schema_version_unsupported`.
- Persisted `family.json` carries the schema version and family id. A newer
  schema or a different family refuses to start (`fail closed`).
- `migrateRecord()` is the single hook for future upgrades. A future change
  must bump the version, add a migration, and deploy readers before writers
  emit the new schema. v1 is the first schema, so no migration exists yet.
- The M1 itinerary, wallet and safety types are additive: the envelope and
  merge rules did not change, so `SCHEMA_VERSION` stays `1` and no migration is
  required. An older device quarantines an unknown type rather than merging it.
- The M2 packing fields (`category`, `assignedTo`) are optional additions to an
  existing type, and `announcement` is a new additive type. Schema stays `1`;
  no migration is required. A build that predates the notice type quarantines
  it instead of rendering or merging it.
- The service also validates every record/changelog entry when restoring
  persisted state; corrupt state refuses to start instead of silently seeding
  bad data.

## 7. Storage limits

Shared constants live in `web/travel/lib/core.js`:

| Limit | Value | Enforcement |
|-------|-------|-------------|
| `maxRecordBytes` | 16 KiB | Client and server validation |
| `maxRecordsPerFamily` | 2000 live records | Server push; client cache mirrors it |
| `maxPushBatch` | 50 records | Server (`push_batch_too_large`) |
| `maxChangelogEntries` | 10000 | Oldest entries evicted; stale cursors resync |
| `maxPullPage` | 500 records | Server clamps `limit` |
| `clientOutboxCap` | 500 queued writes | Client `OutboxFullError` |
| `maxQuarantineEntries` | 200 | Client quarantine is trimmed oldest-first |
| HTTP body | 2 MiB | `413 body_too_large`; oversized body is drained |
| Browser storage | device quota | `StorageFullError`; UI asks the user to free space |

Tombstones stay in the map/changelog so devices converge, but they do not
consume the **live** family cap; otherwise a family could never replace a
deleted trip. The persisted family snapshot is written to a temporary file and
atomically renamed (`0600`), in a `0700` data directory; saves are serialized so
concurrent pushes cannot write snapshots out of order.

On the device, `localStorage` is only allowed to contain:

```text
dfh.travel.records.v1     trip records
dfh.travel.outbox.v1      queued writes
dfh.travel.device.v1      non-secret device id
dfh.travel.cursor.v1      pull cursor
dfh.travel.quarantine.v1  unreadable/future records (capped)
```

Passcodes, enrollment codes and session tokens are never written there; the
session token lives only inside the sync-client closure. The service worker
cache contains only the static shell and never API responses. This is the
**no credentials in cache** invariant, checked by the offline cold-start test.

## 8. Offline cold start and the HTTPS constraint

A service worker requires a **secure context**. On the router LAN, a plain
`http://` origin does not qualify, and a self-signed HTTPS certificate that the
device does not trust is not a trusted origin either. The app therefore:

- registers the service worker only when `window.isSecureContext` is true;
- otherwise shows an explicit “offline install unavailable” note and does not
  pretend offline support works;
- refuses LAN HTTP at configuration time (`lan_origin_must_be_https`).

Supported deployment choices are documented in
`docs/travel/pwa-offline-deployment.md`: trusted HTTPS (preferred for a PWA) or
a native wrapper fallback (no service worker requirement). A trusted HTTPS
origin is the only PWA path that passes the cold-start acceptance test.

Offline lifecycle proven by `tests/travel/offline-cold-start.test.mjs`:

1. Online: enroll, sign in, create a trip/entry, service worker precaches the
   shell.
2. Airplane mode / all fetches failing: relaunch, shell comes from the service
   worker cache, trips render from `localStorage`, a new entry queues in the
   outbox, and no passcode/enrollment code/token appears in storage or cache.
3. Online again: sign in, outbox flushes, server cursor advances, local cache
   contains the synced entry.

The M2 organization view extends the same lifecycle: packing items and the last
synced notices render from the cache with no LAN, a tick queues in the outbox,
and the notice line says "offline — showing the last saved notices" rather than
claiming a message was delivered. See
[`tests/ws5-packing/packing-app.test.mjs`](../../tests/ws5-packing/packing-app.test.mjs).

## 9. No WAN exposure

- `validateConfig()` accepts only loopback or RFC1918 binds; `0.0.0.0`, `::`,
  public IPs and arbitrary hostnames are refused. `listen()` re-validates the
  host, so a caller mistake cannot bypass the policy.
- A LAN bind requires an `https:` origin. Non-loopback `http:` is refused.
- The service has no UPnP, port-forward or remote-access route. Deployment
  documentation requires the owner not to forward the travel port.
- The preflight refuses a literal public-IP origin and checks the live service
  still refuses unauthenticated pull and originless push.

## 10. Verification

```sh
npm ci
npm test
npm run build
npm run travel:demo                       # loopback reference service
npm run travel:preflight -- --url http://127.0.0.1:8788
```

The demo prints ephemeral passcodes and a one-time bootstrap code, all
generated for that process; nothing secret is committed or persisted. Real
router deployment and hardware cold-start acceptance remain owner-gated.

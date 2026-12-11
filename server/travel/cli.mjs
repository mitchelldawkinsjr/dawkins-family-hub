#!/usr/bin/env node
// Dawkins Family Hub — travel companion demo/dev runner.
// Starts the reference service on loopback with an ephemeral data directory
// and ephemeral, randomly generated passcodes + bootstrap enrollment code
// (printed to the console only — nothing secret is ever written to disk or
// committed). Loopback http://127.0.0.1 is a secure context, so the offline
// PWA works there for development. A real LAN deployment must use trusted
// HTTPS — see docs/travel/pwa-offline-deployment.md.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { createTravelServer } from "./app.mjs";
import { isLoopback } from "./config.mjs";
import { newRecord } from "../../web/travel/lib/core.js";

function randomPasscode() {
  return randomBytes(9).toString("base64url");
}

function randomBootstrapCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const pick = (n) => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join("");
  return `TRV-${pick(4)}-${pick(4)}`;
}

const args = parseArgs({
  options: {
    port: { type: "string", default: "8788" },
    bind: { type: "string", default: "127.0.0.1" },
    "data-dir": { type: "string" },
    "seed-demo": { type: "boolean", default: false },
  },
});

const bind = args.values.bind;
const port = Number.parseInt(args.values.port, 10);
if (!isLoopback(bind)) {
  // This reference process speaks plain HTTP. A LAN bind would either expose
  // passcodes on the wire or claim an https origin it cannot serve. LAN
  // deployments must terminate trusted TLS in front of a loopback service.
  console.error(
    "Refusing a non-loopback bind: this reference service is plain HTTP. " +
      "Use --bind 127.0.0.1 behind a trusted-HTTPS reverse proxy (see docs/travel/pwa-offline-deployment.md)."
  );
  process.exit(2);
}
const origin = `http://${bind}:${port}`;
const dataDir = args.values["data-dir"] ?? (await mkdtemp(join(tmpdir(), "dfh-travel-")));
const parentPasscode = randomPasscode();
const kidPasscode = randomPasscode();
const bootstrapEnrollCode = randomBootstrapCode();

const service = createTravelServer({
  bind,
  port,
  origin,
  familyId: "dawkins",
  dataDir,
  parentPasscode,
  kidPasscode,
  bootstrapEnrollCode,
});

if (args.values["seed-demo"]) {
  const now = Date.now();
  const trip = newRecord({
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Cabin weekend (demo)", destination: "Blue Ridge", startDate: "2026-07-04", notes: "" },
    version: 1,
    updatedAt: now,
    updatedBy: "d_demo_seed",
    deleted: false,
  });
  const entry = newRecord({
    type: "journal-entry",
    id: crypto.randomUUID(),
    fields: { tripId: trip.id, text: "Demo entry — replace with your own.", at: now },
    version: 1,
    updatedAt: now,
    updatedBy: "d_demo_seed",
    deleted: false,
  });
  service.store.push([trip, entry], { deviceId: "d_demo_seed", role: "parent" });
}

await service.hydrate();
const bound = await service.listen();

console.log(`Dawkins Travel Companion — reference service (development/CI only)`);
console.log(`  origin:            ${origin} (actual port ${bound.port})`);
console.log(`  data dir:          ${dataDir}`);
console.log(`  parent passcode:   ${parentPasscode}   (ephemeral, generated for this run)`);
console.log(`  kid passcode:      ${kidPasscode}   (ephemeral, generated for this run)`);
console.log(`  bootstrap code:    ${bootstrapEnrollCode}  (single use, enrolls the first parent device)`);
console.log(`  endpoints:         GET /health, GET /api/travel/sync/pull,`);
console.log(`                     POST /api/travel/enroll, /api/travel/session,`);
console.log(`                     /api/travel/devices/enroll-codes, /api/travel/devices/revoke,`);
console.log(`                     POST /api/travel/sync/push`);
console.log(`  app:               open ${origin}/ and enroll with the bootstrap code`);
console.log(``);
console.log(`  Loopback is a secure context, so the offline PWA works here.`);
console.log(`  A LAN deployment REQUIRES a trusted HTTPS origin — see`);
console.log(`  docs/travel/pwa-offline-deployment.md. No live router deployment by agents.`);
console.log(``);
console.log(`  Press Ctrl+C to stop.`);

const shutdown = async () => {
  await service.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

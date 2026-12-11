// Persistence: the family store survives a restart, passcodes keep working
// (stable salt), and a tampered or future-schema store refuses to start
// (fail closed).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TEST_PARENT_PASSCODE,
  apiFetch,
  enrollParent,
  startTravelServer,
  stopTravelServer,
} from "./helpers/server-util.mjs";

test("devices, records and the pull cursor survive a service restart", async () => {
  const first = await startTravelServer();
  let parent;
  let trip;
  let seqAtShutdown = 0;
  try {
    parent = await enrollParent(first.origin);
    trip = {
      schema: 1,
      type: "trip",
      id: crypto.randomUUID(),
      fields: { title: "Survives restart" },
      version: 1,
      updatedAt: Date.now(),
      updatedBy: parent.deviceId,
      deleted: false,
    };
    const push = await apiFetch(first.origin, "/api/travel/sync/push", {
      method: "POST",
      token: parent.token,
      body: { changes: [trip] },
    });
    assert.equal(push.json.results[0].status, "applied");
    seqAtShutdown = first.service.store.currentSeq();
    await stopTravelServer(first.service);
  } catch (err) {
    await stopTravelServer(first.service).catch(() => {});
    throw err;
  }

  // Restart with the same dataDir: new process, same family.
  const second = await startTravelServer({ dataDir: first.dataDir });
  try {
    assert.equal(second.service.store.getRecord(trip.id).fields.title, "Survives restart");
    assert.equal(second.service.store.currentSeq(), seqAtShutdown);
    // The persisted device can sign in again with the SAME passcode.
    const session = await apiFetch(second.origin, "/api/travel/session", {
      method: "POST",
      body: { deviceId: parent.deviceId, passcode: TEST_PARENT_PASSCODE },
    });
    assert.equal(session.status, 200, "persisted salt must keep passcodes valid");
    // And it can pull the persisted record.
    const pull = await apiFetch(second.origin, "/api/travel/sync/pull?cursor=0", { token: session.json.sessionToken });
    assert.ok(pull.json.changes.some((c) => c.id === trip.id));
  } finally {
    await stopTravelServer(second.service);
  }
});

test("an unused enrollment code survives a restart (salt/code hash persistence)", async () => {
  const first = await startTravelServer();
  let parent;
  let code;
  try {
    parent = await enrollParent(first.origin);
    const minted = await apiFetch(first.origin, "/api/travel/devices/enroll-codes", {
      method: "POST",
      token: parent.token,
      body: { role: "child" },
    });
    assert.equal(minted.status, 200);
    code = minted.json.code;
    await stopTravelServer(first.service);
  } catch (err) {
    await stopTravelServer(first.service).catch(() => {});
    throw err;
  }

  const second = await startTravelServer({ dataDir: first.dataDir });
  try {
    const enroll = await apiFetch(second.origin, "/api/travel/enroll", {
      method: "POST",
      body: { code, deviceName: "Child After Restart" },
    });
    assert.equal(enroll.status, 200, JSON.stringify(enroll.json));
    assert.match(enroll.json.deviceId, /^d_[0-9a-f]{24}$/);
  } finally {
    await stopTravelServer(second.service);
  }
});

test("a store written by a newer schema refuses to start (fail closed)", async () => {
  const first = await startTravelServer();
  const dataDir = first.dataDir;
  try {
    await enrollParent(first.origin); // create family.json
    await stopTravelServer(first.service);
  } catch (err) {
    await stopTravelServer(first.service).catch(() => {});
    throw err;
  }

  const file = join(dataDir, "family.json");
  const parsed = JSON.parse(await readFile(file, "utf-8"));
  parsed.schemaVersion = 99; // tampered / from a future build
  await writeFile(file, JSON.stringify(parsed), "utf-8");

  await assert.rejects(
    () => startTravelServer({ dataDir }),
    (err) => /newer schema|fail closed/i.test(err.message)
  );
});

test("a store belonging to a different family refuses to start (fail closed)", async () => {
  const first = await startTravelServer();
  const dataDir = first.dataDir;
  try {
    await enrollParent(first.origin);
    await stopTravelServer(first.service);
  } catch (err) {
    await stopTravelServer(first.service).catch(() => {});
    throw err;
  }
  const file = join(dataDir, "family.json");
  const parsed = JSON.parse(await readFile(file, "utf-8"));
  parsed.familyId = "another-family";
  await writeFile(file, JSON.stringify(parsed), "utf-8");
  await assert.rejects(
    () => startTravelServer({ dataDir }),
    (err) => /another family|fail closed/i.test(err.message)
  );
});

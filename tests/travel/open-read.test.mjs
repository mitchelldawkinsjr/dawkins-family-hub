// Open viewing: anonymous READ only when the operator turns it on; writes always need a joined device.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiFetch, startTravelServer, stopTravelServer } from "./helpers/server-util.mjs";

test("anonymous pull is refused by default", async () => {
  const { service, origin } = await startTravelServer();
  try {
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0")).status, 401);
  } finally {
    await stopTravelServer(service);
  }
});

test("openRead allows anonymous pull but never anonymous push or a bad token", async () => {
  const { service, origin } = await startTravelServer({ openRead: true });
  try {
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0")).status, 200);
    assert.equal((await apiFetch(origin, "/api/travel/sync/pull?cursor=0", { token: "not-a-token" })).status, 401);
    const push = await apiFetch(origin, "/api/travel/sync/push", { method: "POST", body: { changes: [] } });
    assert.equal(push.status, 401);
  } finally {
    await stopTravelServer(service);
  }
});

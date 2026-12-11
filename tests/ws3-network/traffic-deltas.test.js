import test from "node:test";
import assert from "node:assert/strict";

import { createTrafficTracker } from "../../web/network.js";

function row(id, rxBytes, txBytes = 0) {
  return { id, rxBytes, txBytes };
}

function snapshot(at, interfaces, uptimeSeconds = 3600) {
  return { observedAtMs: at, uptimeSeconds, interfaces };
}

test("the first sample is a baseline with no invented deltas", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  const sample = tracker.sample(
    snapshot(1_000, [row("wan", 1_000, 500), row("lan", 2_000, 800)]),
  );
  assert.ok(sample);
  assert.equal(sample.elapsedMs, null);
  assert.equal(sample.reset, false);
  assert.equal(sample.resetCount, 0);
  for (const iface of sample.interfaces) {
    assert.equal(iface.baseline, true);
    assert.equal(iface.rxDelta, null);
    assert.equal(iface.txDelta, null);
    assert.equal(iface.rxRate, null);
    assert.equal(iface.txRate, null);
  }
});

test("the second sample computes per-interface deltas and rates", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 1_000, 500)]));
  const sample = tracker.sample(snapshot(3_000, [row("wan", 3_000, 1_500)]));
  assert.equal(sample.elapsedMs, 2_000);
  assert.equal(sample.reset, false);
  const wan = sample.interfaces[0];
  assert.equal(wan.rxDelta, 2_000);
  assert.equal(wan.txDelta, 1_000);
  assert.equal(wan.rxRate, 1_000);
  assert.equal(wan.txRate, 500);
  assert.equal(wan.reset, false);
  assert.equal(wan.baseline, false);
});

test("a decreasing counter flags a reset and never reports a negative rate", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 5_000, 2_000)]));
  const resetSample = tracker.sample(snapshot(2_000, [row("wan", 100, 50)]));

  assert.equal(resetSample.reset, true);
  assert.equal(resetSample.resetCount, 1);
  const wan = resetSample.interfaces[0];
  assert.equal(wan.reset, true);
  assert.equal(wan.rxDelta, null);
  assert.equal(wan.txDelta, null);
  assert.equal(wan.rxRate, null);
  assert.equal(wan.txRate, null);

  // The reset sample is the new baseline.
  const recovered = tracker.sample(snapshot(4_000, [row("wan", 2_100, 1_050)]));
  assert.equal(recovered.reset, false);
  assert.equal(recovered.resetCount, 1);
  assert.equal(recovered.interfaces[0].rxDelta, 2_000);
  assert.equal(recovered.interfaces[0].rxRate, 1_000);
});

test("a WAN reset does not disturb LAN or Wi-Fi deltas", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(
    snapshot(1_000, [
      row("wan", 5_000, 2_000),
      row("lan", 10_000, 4_000),
      row("wlan", 3_000, 1_000),
    ]),
  );
  const sample = tracker.sample(
    snapshot(2_000, [
      row("wan", 10, 5),
      row("lan", 11_000, 4_500),
      row("wlan", 3_500, 1_250),
    ]),
  );

  const byId = new Map(sample.interfaces.map((iface) => [iface.id, iface]));
  assert.equal(byId.get("wan").reset, true);
  assert.equal(byId.get("wan").rxDelta, null);
  assert.equal(byId.get("lan").reset, false);
  assert.equal(byId.get("lan").rxDelta, 1_000);
  assert.equal(byId.get("lan").rxRate, 1_000);
  assert.equal(byId.get("wlan").reset, false);
  assert.equal(byId.get("wlan").rxDelta, 500);
  assert.equal(sample.resetCount, 1);
});

test("a decreasing uptime (reboot) resets every interface", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(
    snapshot(1_000, [row("wan", 5_000, 2_000), row("lan", 8_000, 3_000)], 3_600),
  );
  const sample = tracker.sample(
    snapshot(2_000, [row("wan", 6_000, 2_500), row("lan", 9_000, 3_500)], 120),
  );

  assert.equal(sample.reboot, true);
  assert.equal(sample.reset, true);
  assert.equal(sample.resetCount, 2);
  for (const iface of sample.interfaces) {
    assert.equal(iface.reset, true);
    assert.equal(iface.rxDelta, null);
  }
});

test("a new interface starts at a baseline while existing ones keep counting", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 1_000, 500)]));
  const sample = tracker.sample(
    snapshot(2_000, [row("wan", 2_000, 1_000), row("lan", 7_000, 8_000)]),
  );

  const byId = new Map(sample.interfaces.map((iface) => [iface.id, iface]));
  assert.equal(byId.get("wan").rxDelta, 1_000);
  assert.equal(byId.get("lan").newInterface, true);
  assert.equal(byId.get("lan").rxDelta, null);
  assert.equal(sample.reset, false);
});

test("an interface that disappears is dropped and restarts as new", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(
    snapshot(1_000, [row("wan", 1_000, 500), row("lan", 2_000, 600)]),
  );

  const withoutLan = tracker.sample(snapshot(2_000, [row("wan", 2_000, 1_000)]));
  assert.deepEqual(
    withoutLan.interfaces.map((iface) => iface.id),
    ["wan"],
  );

  const lanBack = tracker.sample(
    snapshot(3_000, [row("wan", 3_000, 1_500), row("lan", 2_500, 700)]),
  );
  const byId = new Map(lanBack.interfaces.map((iface) => [iface.id, iface]));
  assert.equal(byId.get("lan").newInterface, true);
  assert.equal(byId.get("lan").baseline, false);
  assert.equal(byId.get("lan").rxDelta, null);
  assert.equal(byId.get("wan").rxDelta, 1_000);
});

test("a rejected snapshot leaves the previous baseline intact", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 1_000, 500)]));

  const duplicate = tracker.sample({
    observedAtMs: 2_000,
    interfaces: [row("wan", 2_000, 1_000), row("wan", 3_000, 2_000)],
  });
  assert.equal(duplicate, null);

  const next = tracker.sample(snapshot(3_000, [row("wan", 3_000, 1_500)]));
  assert.equal(next.interfaces[0].rxDelta, 2_000);
  assert.equal(next.interfaces[0].rxRate, 1_000);
});

test("invalid counters and unknown-only payloads are rejected", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  for (const interfaces of [
    [row("wan", -1, 0)],
    [row("wan", 1.5, 0)],
    [{ id: "wan", rxBytes: "10", txBytes: 0 }],
    [{ id: "eth9", rxBytes: 10, txBytes: 0 }],
    [],
  ]) {
    assert.equal(tracker.sample({ interfaces }), null);
  }
});

test("identical samples produce zero deltas, not a reset", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 1_000, 500)]));
  const sample = tracker.sample(snapshot(2_000, [row("wan", 1_000, 500)]));
  assert.equal(sample.reset, false);
  assert.equal(sample.interfaces[0].rxDelta, 0);
  assert.equal(sample.interfaces[0].rxRate, 0);
});

test("a zero-length interval reports deltas without dividing by zero", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 1_000, 500)]));
  const sample = tracker.sample(snapshot(1_000, [row("wan", 1_500, 700)]));
  assert.equal(sample.elapsedMs, 0);
  assert.equal(sample.interfaces[0].rxDelta, 500);
  assert.equal(sample.interfaces[0].rxRate, null);
  assert.ok(Number.isFinite(sample.interfaces[0].rxDelta));
});

test("a backwards clock is treated as a reset", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(2_000, [row("wan", 1_000, 500)]));
  const sample = tracker.sample(snapshot(1_000, [row("wan", 2_000, 800)]));
  assert.equal(sample.elapsedMs, -1_000);
  assert.equal(sample.reset, true);
  assert.equal(sample.resetCount, 1);
  assert.equal(sample.interfaces[0].rxDelta, null);
  assert.equal(sample.interfaces[0].rxRate, null);
});

test("reset clears baselines and the reset counter", () => {
  const tracker = createTrafficTracker({ now: () => 0 });
  tracker.sample(snapshot(1_000, [row("wan", 5_000, 2_000)]));
  tracker.sample(snapshot(2_000, [row("wan", 10, 5)]));
  assert.equal(tracker.getResetCount(), 1);

  tracker.reset();
  assert.equal(tracker.getResetCount(), 0);
  const baseline = tracker.sample(snapshot(3_000, [row("wan", 100, 50)]));
  assert.equal(baseline.interfaces[0].baseline, true);
  assert.equal(baseline.reset, false);
});

test("an ISO timestamp is accepted and the injected clock is the fallback", () => {
  const tracker = createTrafficTracker({ now: () => 42_000 });
  const withIso = tracker.sample({
    observedAt: "2026-12-11T20:00:00.000Z",
    interfaces: [row("wan", 1, 1)],
  });
  assert.equal(withIso.sampledAtMs, Date.parse("2026-12-11T20:00:00.000Z"));

  const fallback = tracker.sample({
    interfaces: [row("wan", 2, 2)],
  });
  assert.equal(fallback.sampledAtMs, 42_000);
});

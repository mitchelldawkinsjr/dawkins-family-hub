import test from "node:test";
import assert from "node:assert/strict";

import {
  CINEMA_APPS,
  MAX_VOLUMES,
  buildCinemaInstructions,
  buildJoinGuidance,
  buildServerDetails,
  buildSproutsGuidance,
  normalizeHost,
  parseMediaStatus,
} from "../../web/family/portal.js";
import {
  USB_SECRET,
  mediaFixture,
  unavailableMediaFixture,
} from "./helpers.js";

test("a valid media result is normalized and unrelated fields are dropped", () => {
  const parsed = parseMediaStatus(mediaFixture());

  assert.equal(parsed.available, true);
  assert.equal(parsed.usb.state, "ready");
  assert.equal(parsed.usb.volumes.length, 1);
  assert.deepEqual(parsed.usb.volumes[0], {
    label: "Cinema",
    filesystem: "ext4",
    totalBytes: 2_000_000_000_000,
    freeBytes: 500_000_000_000,
    readOnly: false,
  });
  assert.deepEqual(parsed.cinema.smb, { available: true, share: "Cinema" });
  assert.deepEqual(parsed.cinema.dlna, {
    available: true,
    name: "Beryl Cinema",
  });
  assert.equal(parsed.observedAtMs, Date.parse("2026-12-11T20:00:00.000Z"));

  const rendered = JSON.stringify(parsed);
  assert.doesNotMatch(rendered, new RegExp(USB_SECRET));
  assert.doesNotMatch(rendered, /TOKEN-MUST-NOT-RENDER/);
  assert.doesNotMatch(rendered, /mountPath|token/);
});

test("available:false is a supported answer and never trusts extra fields", () => {
  const parsed = parseMediaStatus({
    ...unavailableMediaFixture(),
    usb: {
      state: "ready",
      volumes: [{ label: "Hostile", totalBytes: 1, freeBytes: 1, readOnly: false }],
    },
  });

  assert.equal(parsed.available, false);
  assert.deepEqual(parsed.usb, { state: "unavailable", volumes: [] });
  assert.deepEqual(parsed.cinema.smb, { available: false, share: null });
  assert.deepEqual(parsed.cinema.dlna, { available: false, name: null });
});

test("untrusted shapes are refused instead of rendered", () => {
  for (const value of [
    null,
    undefined,
    [],
    "ready",
    {},
    { available: "yes" },
    { available: true, usb: null, cinema: null },
  ]) {
    assert.equal(parseMediaStatus(value), null, JSON.stringify(value));
  }
});

test("inconsistent or malformed USB evidence fails closed", () => {
  const base = mediaFixture();
  const cases = [
    { ...base, usb: { state: "unknown", volumes: [] } },
    { ...base, usb: { state: "ready", volumes: [] } },
    {
      ...base,
      usb: { state: "empty", volumes: base.usb.volumes },
    },
    {
      ...base,
      usb: {
        state: "ready",
        volumes: [{ ...base.usb.volumes[0], freeBytes: 2_000_000_000_001 }],
      },
    },
    {
      ...base,
      usb: {
        state: "ready",
        volumes: [{ ...base.usb.volumes[0], freeBytes: -1 }],
      },
    },
    {
      ...base,
      usb: {
        state: "ready",
        volumes: [{ ...base.usb.volumes[0], totalBytes: 1.5 }],
      },
    },
    {
      ...base,
      usb: {
        state: "ready",
        volumes: [{ ...base.usb.volumes[0], readOnly: "no" }],
      },
    },
    {
      ...base,
      usb: { state: "ready", volumes: [null] },
    },
    {
      ...base,
      usb: {
        state: "ready",
        volumes: Array.from({ length: MAX_VOLUMES + 1 }, () => ({
          ...base.usb.volumes[0],
        })),
      },
    },
  ];

  for (const value of cases) {
    assert.equal(parseMediaStatus(value), null);
  }
});

test("safe USB text is normalized; unknown filesystems and labels do not inject markup", () => {
  const parsed = parseMediaStatus(
    mediaFixture({
      usb: {
        state: "ready",
        volumes: [
          {
            label: "<b>Cinema</b>",
            filesystem: "../../etc/passwd",
            totalBytes: 10,
            freeBytes: 4,
            readOnly: true,
          },
        ],
      },
    }),
  );

  assert.equal(parsed.usb.volumes[0].label, "<b>Cinema</b>");
  assert.equal(parsed.usb.volumes[0].filesystem, "unknown");
  assert.equal(parsed.usb.volumes[0].readOnly, true);

  const blank = parseMediaStatus(
    mediaFixture({
      usb: {
        state: "ready",
        volumes: [
          {
            label: "   ",
            filesystem: "vfat",
            totalBytes: 10,
            freeBytes: 4,
            readOnly: false,
          },
        ],
      },
    }),
  );
  assert.equal(blank.usb.volumes[0].label, "USB storage");
});

test("a malformed SMB or DLNA entry is substituted evidence", () => {
  const base = mediaFixture();
  for (const cinema of [
    null,
    { smb: { available: true }, dlna: { available: false } },
    { smb: { available: false }, dlna: { available: true } },
    { smb: { available: "yes", share: "Cinema" }, dlna: { available: false } },
    { smb: { available: false } },
  ]) {
    assert.equal(parseMediaStatus({ ...base, cinema }), null);
  }
});

test("SMB server details use the page host, never a firmware URL", () => {
  const media = parseMediaStatus(mediaFixture());
  const details = buildServerDetails({ media, host: "192.168.8.1" });

  assert.equal(details.host, "192.168.8.1");
  assert.equal(details.share, "Cinema");
  assert.equal(details.smbUrl, "smb://192.168.8.1/Cinema");
  assert.equal(details.dlnaName, "Beryl Cinema");

  assert.equal(normalizeHost("https://evil.example"), null);
  assert.equal(normalizeHost("evil.example/path"), null);
  assert.equal(normalizeHost("a b"), null);
  assert.equal(normalizeHost("\u0000"), null);
  assert.equal(normalizeHost(""), null);

  const ipv6 = buildServerDetails({
    media: parseMediaStatus(mediaFixture({ cinema: { smb: { available: true, share: "Family Movies" }, dlna: { available: false } } })),
    host: "fd00::1",
  });
  assert.equal(ipv6.smbUrl, "smb://[fd00::1]/Family%20Movies");
});

test("without verified media the instruction builder never invents a server", () => {
  const details = buildServerDetails({ media: null, host: "192.168.8.1" });
  assert.equal(details.share, null);
  assert.equal(details.dlnaName, null);
  assert.equal(details.smbUrl, null);

  const apps = buildCinemaInstructions(details);
  assert.equal(apps.length, CINEMA_APPS.length);
  for (const app of apps) {
    assert.ok(app.steps.length > 0);
    assert.doesNotMatch(app.steps.join(" "), /smb:\/\/undefined/);
  }
});

test("instructions cover Kodi, Infuse, Roku and VLC with concrete targets", () => {
  const media = parseMediaStatus(mediaFixture());
  const details = buildServerDetails({ media, host: "192.168.8.1" });
  const apps = buildCinemaInstructions(details);

  assert.deepEqual(
    apps.map((app) => app.id),
    ["kodi", "infuse", "roku", "vlc"],
  );
  assert.deepEqual(
    apps.map((app) => app.label),
    ["Kodi", "Infuse", "Roku", "VLC"],
  );

  const byId = new Map(apps.map((app) => [app.id, app.steps.join(" ")]));
  assert.match(byId.get("kodi"), /SMB/);
  assert.match(byId.get("kodi"), /smb:\/\/192\.168\.8\.1\/Cinema/);
  assert.match(byId.get("infuse"), /smb:\/\/192\.168\.8\.1\/Cinema/);
  assert.match(byId.get("roku"), /DLNA/);
  assert.match(byId.get("roku"), /Beryl Cinema/);
  assert.doesNotMatch(byId.get("roku"), /smb:\/\//);
  assert.match(byId.get("vlc"), /smb:\/\/192\.168\.8\.1\/Cinema/);

  for (const id of ["kodi", "infuse", "vlc"]) {
    assert.doesNotMatch(byId.get(id), /https?:\/\//, `${id} must stay local`);
  }
});

test("Little Sprouts guidance distinguishes offline play from a down LAN", () => {
  const offline = buildSproutsGuidance({ lan: "up", internet: "offline" });
  assert.equal(offline.status, "offline_ready");
  assert.equal(offline.tone, "good");
  assert.match(offline.detail, /Internet is offline/);
  assert.match(offline.detail, /does not need internet|keep working/i);
  assert.ok(offline.steps.length >= 3);

  const online = buildSproutsGuidance({ lan: "up", internet: "online" });
  assert.equal(online.status, "online");
  assert.match(online.detail, /does not need internet/);

  const down = buildSproutsGuidance({ lan: "down", internet: "unknown" });
  assert.equal(down.status, "lan_down");
  assert.equal(down.tone, "bad");

  const unknown = buildSproutsGuidance(null);
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.tone, "muted");
});

test("join guidance recommends a printed QR and never carries a secret", () => {
  const guidance = buildJoinGuidance();
  assert.match(guidance.qrRecommendation, /Print the Wi-Fi QR/);
  assert.equal(guidance.steps.length, 3);
  const text = JSON.stringify(guidance);
  assert.doesNotMatch(text, /WIFI:/);
  assert.doesNotMatch(text, /hub_session|csrfToken|csrf/i);
});

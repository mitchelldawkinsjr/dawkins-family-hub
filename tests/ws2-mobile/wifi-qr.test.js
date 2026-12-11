import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  WIFI_SECURITY,
  buildWifiPayload,
  createQrMatrix,
  escapeWifiValue,
  qrToSvg,
  unescapeWifiValue,
} from "../../web/wifi-qr.js";

function hashMatrix(matrix) {
  const rows = matrix.modules.map((row) => Array.from(row).join("")).join("\n");
  return createHash("sha256").update(rows).digest("hex");
}

// Minimal parser used only to prove the escaped payload round-trips.
function splitFields(payload) {
  assert.equal(payload.slice(0, 5), "WIFI:");
  const fields = [];
  let current = "";
  for (let index = 5; index < payload.length; index += 1) {
    const character = payload[index];
    if (character === "\\" && index + 1 < payload.length) {
      current += character + payload[index + 1];
      index += 1;
      continue;
    }
    if (character === ";") {
      fields.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  return fields.filter((field) => field !== "");
}

function parseWifiPayload(payload) {
  const values = {};
  for (const field of splitFields(payload)) {
    let separator = -1;
    for (let index = 0; index < field.length; index += 1) {
      if (field[index] === "\\") {
        index += 1;
        continue;
      }
      if (field[index] === ":") {
        separator = index;
        break;
      }
    }
    assert.notEqual(separator, -1, `field has no separator: ${field}`);
    const key = field.slice(0, separator);
    values[key] = unescapeWifiValue(field.slice(separator + 1));
  }
  return values;
}

test("escapeWifiValue escapes every WIFI metacharacter", () => {
  assert.equal(escapeWifiValue("a;b"), "a\\;b");
  assert.equal(escapeWifiValue("a,b"), "a\\,b");
  assert.equal(escapeWifiValue('a"b'), 'a\\"b');
  assert.equal(escapeWifiValue("a:b"), "a\\:b");
  assert.equal(escapeWifiValue("a\\b"), "a\\\\b");
  assert.equal(
    escapeWifiValue('Family; "5G", net:1'),
    'Family\\; \\"5G\\"\\, net\\:1',
  );
  assert.equal(escapeWifiValue("Café"), "Café");
});

test("unescapeWifiValue restores escaped fields", () => {
  const raw = 'Dawkins\\; Family\\, \\"5G\\"\\: guest \\\\ net';
  assert.equal(
    unescapeWifiValue(raw),
    'Dawkins; Family, "5G": guest \\ net',
  );
});

test("buildWifiPayload produces the standard WPA payload", () => {
  const payload = buildWifiPayload({
    ssid: "Family",
    password: "hunter22",
    security: WIFI_SECURITY.WPA,
  });
  assert.equal(payload, "WIFI:T:WPA;S:Family;P:hunter22;;");
  assert.deepEqual(parseWifiPayload(payload), {
    T: "WPA",
    S: "Family",
    P: "hunter22",
  });
});

test("buildWifiPayload cannot be split by hostile SSIDs or passwords", () => {
  const ssid = 'Dawkins; Family, "5G": \n';
  const password = "p;w:d,1\\2";
  assert.throws(
    () => buildWifiPayload({ ssid, password: "long-enough", security: "WPA" }),
    /control characters/,
  );

  const safeSsid = 'Dawkins; Family, "5G": guest';
  const payload = buildWifiPayload({
    ssid: safeSsid,
    password,
    security: WIFI_SECURITY.WPA,
  });
  const parsed = parseWifiPayload(payload);
  assert.equal(parsed.S, safeSsid);
  assert.equal(parsed.P, password);
  assert.equal(parsed.T, "WPA");
  assert.equal(Object.keys(parsed).length, 3);
});

test("buildWifiPayload omits the password for open networks", () => {
  const payload = buildWifiPayload({
    ssid: "Cafe",
    security: WIFI_SECURITY.NOPASS,
    password: "ignored",
  });
  assert.equal(payload, "WIFI:T:nopass;S:Cafe;;");
  assert.deepEqual(parseWifiPayload(payload), { T: "nopass", S: "Cafe" });
});

test("buildWifiPayload marks hidden networks and round-trips unicode", () => {
  const payload = buildWifiPayload({
    ssid: "Café — Family",
    password: "correct horse battery",
    hidden: true,
  });
  assert.equal(
    payload,
    "WIFI:T:WPA;S:Café — Family;P:correct horse battery;H:true;;",
  );
  assert.deepEqual(parseWifiPayload(payload), {
    T: "WPA",
    S: "Café — Family",
    P: "correct horse battery",
    H: "true",
  });
});

test("buildWifiPayload enforces Wi-Fi limits and fails closed", () => {
  assert.throws(() => buildWifiPayload({ ssid: "" }), /empty/);
  assert.throws(
    () => buildWifiPayload({ ssid: "x".repeat(33), password: "password1" }),
    /32 bytes/,
  );
  assert.throws(
    () => buildWifiPayload({ ssid: "Family", password: "short" }),
    /8-63 characters/,
  );
  assert.throws(
    () => buildWifiPayload({ ssid: "Family", password: "p".repeat(64) }),
    /8-63 characters|64 hexadecimal/,
  );
  // A 64-hex raw PSK is valid for WPA.
  assert.doesNotThrow(() =>
    buildWifiPayload({ ssid: "Family", password: "a".repeat(64) }),
  );
  assert.throws(
    () =>
      buildWifiPayload({
        ssid: "Family",
        password: "password1",
        security: "WPA4",
      }),
    /WPA, WEP or nopass/,
  );
  assert.throws(
    () => buildWifiPayload({ ssid: "Family", password: "tab\there" }),
    /control characters/,
  );
  assert.throws(
    () => buildWifiPayload({ ssid: "Family", password: "password1", hidden: "yes" }),
    /boolean/,
  );
});

test("QR matrices have valid geometry and function patterns", () => {
  const matrix = createQrMatrix("WIFI:T:WPA;S:Family;P:hunter22;;", {
    errorCorrectionLevel: "M",
  });
  assert.equal(matrix.size, 17 + matrix.version * 4);
  assert.ok(matrix.version >= 1 && matrix.version <= 10);
  assert.ok(matrix.mask >= 0 && matrix.mask <= 7);
  assert.equal(matrix.modules.length, matrix.size);
  for (const row of matrix.modules) assert.equal(row.length, matrix.size);

  const finder = [
    [1, 1, 1, 1, 1, 1, 1],
    [1, 0, 0, 0, 0, 0, 1],
    [1, 0, 1, 1, 1, 0, 1],
    [1, 0, 1, 1, 1, 0, 1],
    [1, 0, 1, 1, 1, 0, 1],
    [1, 0, 0, 0, 0, 0, 1],
    [1, 1, 1, 1, 1, 1, 1],
  ];
  const corners = [
    [0, 0],
    [matrix.size - 7, 0],
    [0, matrix.size - 7],
  ];
  for (const [offsetX, offsetY] of corners) {
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        assert.equal(
          matrix.modules[offsetY + y][offsetX + x],
          finder[y][x],
          `finder (${offsetX},${offsetY}) at ${x},${y}`,
        );
      }
    }
  }

  for (let index = 8; index < matrix.size - 8; index += 1) {
    assert.equal(matrix.modules[6][index], index % 2 === 0 ? 1 : 0);
    assert.equal(matrix.modules[index][6], index % 2 === 0 ? 1 : 0);
  }
});

test("QR encoding is deterministic and version-aware", () => {
  const payload = buildWifiPayload({
    ssid: "Family",
    password: "hunter22",
  });
  const first = createQrMatrix(payload, { errorCorrectionLevel: "M" });
  const second = createQrMatrix(payload, { errorCorrectionLevel: "M" });
  assert.deepEqual(
    first.modules.map((row) => Array.from(row)),
    second.modules.map((row) => Array.from(row)),
  );

  const largePayload = buildWifiPayload({
    ssid: "A".repeat(32),
    password: "P".repeat(63),
  });
  const large = createQrMatrix("x".repeat(160), { errorCorrectionLevel: "L" });
  assert.ok(large.version >= 7, "expected version info to be exercised");
  assert.equal(large.size, 17 + large.version * 4);
  // The 802.11 maximum payload fits comfortably in the supported range.
  const maximum = createQrMatrix(largePayload, { errorCorrectionLevel: "L" });
  assert.ok(maximum.version >= 1 && maximum.version <= 10);

  assert.throws(
    () => createQrMatrix("x".repeat(400), { errorCorrectionLevel: "H" }),
    /too large/,
  );
  assert.throws(() => createQrMatrix("x", { errorCorrectionLevel: "Z" }), /L, M, Q or H/);
  assert.throws(() => createQrMatrix("x", { mask: 8 }), /0 to 7/);
});

// Golden vectors. `qrcode@1.5.3` (byte mode) produced identical matrices for
// every forced mask 0-7 at these sizes; jsQR decoded every generated symbol.
// Regenerate deliberately if the encoder changes:
//   createQrMatrix(payload, { errorCorrectionLevel, mask })
// and hash rows joined with "\n".
const GOLDEN = [
  {
    name: "basic WPA",
    payload: buildWifiPayload({ ssid: "Mock-Family", password: "correct-horse-battery" }),
    options: { errorCorrectionLevel: "M" },
    version: 4,
    mask: 2,
    sha256: "2c41137bb8f010bd713ad54bc4b339041fcc4a173d75b703034112f1444de563",
  },
  {
    name: "escaped SSID and password",
    payload: buildWifiPayload({
      ssid: 'Dawkins; Family, "5G"',
      password: "p@ss:word\\with;specials",
    }),
    options: { errorCorrectionLevel: "Q" },
    version: 6,
    mask: 6,
    sha256: "b8a07a0b32b704404728aa829a17ce018ad59151baa37935cb847161f2d1e00a",
  },
  {
    name: "unicode SSID",
    payload: buildWifiPayload({ ssid: "Café — Family", password: "12345678" }),
    options: { errorCorrectionLevel: "H" },
    version: 5,
    mask: 2,
    sha256: "be5786c5b05da91bc5b6a46b6b1be4999c88866ffdf0076b0c002ea6df34524a",
  },
  {
    name: "maximum SSID and password",
    payload: buildWifiPayload({
      ssid: "A".repeat(32),
      password: "P".repeat(63),
    }),
    options: { errorCorrectionLevel: "L" },
    version: 6,
    mask: 1,
    sha256: "2c04ed89c89c37d72e2ba58aa6706d85ce2d898304c8b1662c710c5db0c853d5",
  },
  {
    name: "forced mask 3 (reference-verified)",
    payload: buildWifiPayload({
      ssid: 'Dawkins; Family, "5G"',
      password: "p@ss:word\\with;specials",
    }),
    options: { errorCorrectionLevel: "Q", mask: 3 },
    version: 6,
    mask: 3,
    sha256: "934936fdb917190aae7e345fcd36d3002b6bb28c7702267ba27de001d31c213b",
  },
  {
    name: "short payload",
    payload: "x",
    options: { errorCorrectionLevel: "H" },
    version: 1,
    mask: 0,
    sha256: "3d43dbf554176d8c12933624250c277806750d424b749ed2f9323fc584dac67b",
  },
];

for (const vector of GOLDEN) {
  test(`QR golden vector: ${vector.name}`, () => {
    const matrix = createQrMatrix(vector.payload, vector.options);
    assert.equal(matrix.version, vector.version);
    assert.equal(matrix.mask, vector.mask);
    assert.equal(hashMatrix(matrix), vector.sha256);
  });
}

test("qrToSvg renders margins and never embeds the secret payload", () => {
  const password = "correct-horse-battery";
  const payload = buildWifiPayload({ ssid: "Family", password });
  const matrix = createQrMatrix(payload, { errorCorrectionLevel: "M" });
  const svg = qrToSvg(matrix, { moduleSize: 4, margin: 4 });

  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="Wi-Fi QR code"/);
  assert.ok(!svg.includes(password), "SVG must not contain the password");
  assert.ok(!svg.includes("WIFI:"), "SVG must not contain the payload");

  const total = (matrix.size + 8) * 4;
  assert.ok(svg.includes(`viewBox="0 0 ${total} ${total}"`));
  assert.ok(svg.includes(`width="${total}"`));
  assert.throws(() => qrToSvg({}), /QR matrix/);
  assert.throws(() => qrToSvg(matrix, { moduleSize: 0 }), /moduleSize/);
  assert.throws(() => qrToSvg(matrix, { margin: -1 }), /margin/);

  const hostile = qrToSvg(matrix, {
    label: '"><script>alert(1)</script>',
    dark: '"/><script>alert(2)</script>',
  });
  assert.ok(!hostile.includes("<script>"));
  assert.match(hostile, /aria-label="&quot;&gt;&lt;script&gt;/);
});

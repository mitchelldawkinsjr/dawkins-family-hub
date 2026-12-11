/**
 * Wi-Fi join payloads and a dependency-free QR Code encoder (WS2).
 *
 * Why hand-rolled: the hub bundle must stay lightweight and must run on the
 * router without npm, a bundler, a CDN, or runtime Node. This module is plain
 * ES2020 and works in a browser and in `node --test`.
 *
 * Security notes:
 * - `buildWifiPayload` escapes the WIFI: metacharacters (`\ ; , " :`) so an
 *   SSID or passphrase can never inject or terminate a payload field.
 * - The QR image is generated locally from the payload; nothing is uploaded.
 * - `qrToSvg` never embeds the payload text, only numeric module coordinates,
 *   so a rendered QR does not put the secret in the DOM as readable text.
 *
 * Encoder scope: byte mode, versions 1-10, all four error-correction levels.
 * That covers the 802.11 maximum of 32 SSID bytes plus a 63-character
 * passphrase with generous headroom. Larger payloads fail closed with a
 * RangeError instead of silently truncating.
 */

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const WIFI_METACHARACTERS = new Set(["\\", ";", ",", '"', ":"]);
const textEncoder = new TextEncoder();

export const WIFI_SECURITY = Object.freeze({
  WPA: "WPA",
  WEP: "WEP",
  NOPASS: "nopass",
});

const SECURITY_TYPES = new Set(Object.values(WIFI_SECURITY));

function assertString(value, name) {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string`);
  }
}

export function utf8Length(value) {
  assertString(value, "value");
  return textEncoder.encode(value).length;
}

/**
 * Escape one field of a `WIFI:` payload per the de-facto ZXing format:
 * backslash, semicolon, comma, double quote, and colon are prefixed with a
 * backslash. Control characters are rejected by `buildWifiPayload` because the
 * payload is line-oriented and cannot represent them safely.
 */
export function escapeWifiValue(value) {
  assertString(value, "value");
  let escaped = "";
  for (const character of value) {
    if (WIFI_METACHARACTERS.has(character)) escaped += "\\";
    escaped += character;
  }
  return escaped;
}

/**
 * Unescape one `WIFI:` field. Exported for round-trip tests and for a future
 * import path; the dashboard itself never parses payloads.
 */
export function unescapeWifiValue(value) {
  assertString(value, "value");
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\" && index + 1 < value.length) {
      index += 1;
      result += value[index];
    } else {
      result += character;
    }
  }
  return result;
}

function normalizeSecurity(security) {
  if (security === undefined || security === null) return WIFI_SECURITY.WPA;
  if (!SECURITY_TYPES.has(security)) {
    throw new TypeError(
      "security must be one of WPA, WEP or nopass (WPA covers WPA2/WPA3 PSK)",
    );
  }
  return security;
}

/**
 * Build the standard `WIFI:T:...;S:...;P:...;;` QR payload.
 *
 * `nopass` omits the passphrase field entirely. Hidden networks add
 * `H:true;`. The payload always ends with `;;`.
 */
export function buildWifiPayload({
  ssid,
  password = "",
  security = WIFI_SECURITY.WPA,
  hidden = false,
} = {}) {
  assertString(ssid, "ssid");
  if (ssid.length === 0) throw new RangeError("ssid must not be empty");
  if (CONTROL_CHARACTERS.test(ssid)) {
    throw new RangeError("ssid must not contain control characters");
  }
  if (utf8Length(ssid) > 32) {
    throw new RangeError("ssid must be at most 32 bytes of UTF-8");
  }

  const type = normalizeSecurity(security);
  if (typeof hidden !== "boolean") {
    throw new TypeError("hidden must be a boolean");
  }

  let payload = `WIFI:T:${type};S:${escapeWifiValue(ssid)};`;

  if (type !== WIFI_SECURITY.NOPASS) {
    assertString(password, "password");
    if (password.length === 0) {
      throw new RangeError("a passphrase is required for this security type");
    }
    if (CONTROL_CHARACTERS.test(password)) {
      throw new RangeError("password must not contain control characters");
    }
    const isRawHexKey = /^[0-9A-Fa-f]{64}$/.test(password);
    if (
      type === WIFI_SECURITY.WPA &&
      !isRawHexKey &&
      (password.length < 8 || password.length > 63)
    ) {
      throw new RangeError(
        "a WPA passphrase must be 8-63 characters or 64 hexadecimal digits",
      );
    }
    const maxBytes = isRawHexKey ? 64 : 63;
    if (utf8Length(password) > maxBytes) {
      throw new RangeError(
        `password must be at most ${maxBytes} bytes of UTF-8`,
      );
    }
    payload += `P:${escapeWifiValue(password)};`;
  }

  if (hidden) payload += "H:true;";
  return `${payload};`;
}

// ---------------------------------------------------------------------------
// QR Code encoder
// ---------------------------------------------------------------------------

const QR_MAX_VERSION = 10;
const EC_LEVELS = Object.freeze({
  L: Object.freeze({ index: 0, formatBits: 1 }),
  M: Object.freeze({ index: 1, formatBits: 0 }),
  Q: Object.freeze({ index: 2, formatBits: 3 }),
  H: Object.freeze({ index: 3, formatBits: 2 }),
});

// Total number of codewords (data + error correction) per version.
const TOTAL_CODEWORDS = Object.freeze([
  26, 44, 70, 100, 134, 172, 196, 242, 292, 346,
]);

// Error-correction codewords per block, indexed by level then version - 1.
const EC_CODEWORDS_PER_BLOCK = Object.freeze({
  L: Object.freeze([7, 10, 15, 20, 26, 18, 20, 24, 30, 18]),
  M: Object.freeze([10, 16, 26, 18, 24, 16, 18, 22, 22, 26]),
  Q: Object.freeze([13, 22, 18, 26, 18, 24, 18, 22, 20, 24]),
  H: Object.freeze([17, 28, 22, 16, 22, 28, 26, 26, 24, 28]),
});

// Number of error-correction blocks, indexed by level then version - 1.
const BLOCK_COUNT = Object.freeze({
  L: Object.freeze([1, 1, 1, 1, 1, 2, 2, 2, 2, 4]),
  M: Object.freeze([1, 1, 1, 2, 2, 4, 4, 4, 5, 5]),
  Q: Object.freeze([1, 1, 2, 2, 4, 4, 6, 6, 8, 8]),
  H: Object.freeze([1, 1, 2, 4, 4, 4, 5, 6, 8, 8]),
});

const ALIGNMENT_POSITIONS = Object.freeze([
  Object.freeze([]),
  Object.freeze([6, 18]),
  Object.freeze([6, 22]),
  Object.freeze([6, 26]),
  Object.freeze([6, 30]),
  Object.freeze([6, 34]),
  Object.freeze([6, 22, 38]),
  Object.freeze([6, 24, 42]),
  Object.freeze([6, 26, 46]),
  Object.freeze([6, 28, 50]),
]);

function getBit(value, index) {
  return ((value >>> index) & 1) !== 0 ? 1 : 0;
}

function dataCodewordCount(version, level) {
  const ecPerBlock = EC_CODEWORDS_PER_BLOCK[level][version - 1];
  const blocks = BLOCK_COUNT[level][version - 1];
  return TOTAL_CODEWORDS[version - 1] - ecPerBlock * blocks;
}

function byteModeCharCountBits(version) {
  return version <= 9 ? 8 : 16;
}

function chooseVersion(payloadBytes, level) {
  for (let version = 1; version <= QR_MAX_VERSION; version += 1) {
    const neededBits =
      4 + byteModeCharCountBits(version) + payloadBytes.length * 8;
    if (neededBits <= dataCodewordCount(version, level) * 8) return version;
  }
  throw new RangeError(
    `payload is too large for a version ${QR_MAX_VERSION} QR code at level ${level}`,
  );
}

// --- Galois field GF(256) with the QR primitive polynomial 0x11D -----------

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    GF_EXP[index] = value;
    GF_LOG[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let index = 255; index < 512; index += 1) {
    GF_EXP[index] = GF_EXP[index - 255];
  }
}

function gfMultiply(left, right) {
  if (left === 0 || right === 0) return 0;
  return GF_EXP[GF_LOG[left] + GF_LOG[right]];
}

const divisorCache = new Map();

// Coefficients of the generator polynomial of the requested degree, highest
// power last, excluding the implicit leading 1.
function reedSolomonDivisor(degree) {
  const cached = divisorCache.get(degree);
  if (cached) return cached;

  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let index = 0; index < degree; index += 1) {
    for (let position = 0; position < degree; position += 1) {
      result[position] = gfMultiply(result[position], root);
      if (position + 1 < degree) result[position] ^= result[position + 1];
    }
    root = gfMultiply(root, 2);
  }
  divisorCache.set(degree, result);
  return result;
}

function reedSolomonRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let index = 0; index < result.length; index += 1) {
      result[index] ^= gfMultiply(divisor[index], factor);
    }
  }
  return result;
}

// --- Bit stream and codeword interleaving ----------------------------------

function buildDataCodewords(payloadBytes, version, level) {
  const totalDataCodewords = dataCodewordCount(version, level);
  const bits = [];

  const appendBits = (value, length) => {
    for (let index = length - 1; index >= 0; index -= 1) {
      bits.push((value >>> index) & 1);
    }
  };

  appendBits(0b0100, 4); // byte mode
  appendBits(payloadBytes.length, byteModeCharCountBits(version));
  for (const byte of payloadBytes) appendBits(byte, 8);

  const capacityBits = totalDataCodewords * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let index = 0; index < terminator; index += 1) bits.push(0);

  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0;
    for (let offset = 0; offset < 8; offset += 1) {
      byte = (byte << 1) | bits[index + offset];
    }
    codewords.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (codewords.length < totalDataCodewords) {
    codewords.push(padBytes[padIndex % 2]);
    padIndex += 1;
  }
  return Uint8Array.from(codewords);
}

function interleaveCodewords(dataCodewords, version, level) {
  const blocks = BLOCK_COUNT[level][version - 1];
  const ecPerBlock = EC_CODEWORDS_PER_BLOCK[level][version - 1];
  const rawCodewords = TOTAL_CODEWORDS[version - 1];

  const shortBlockLength = Math.floor(dataCodewords.length / blocks);
  const longBlocks = dataCodewords.length % blocks;
  const firstLongBlock = blocks - longBlocks;
  const divisor = reedSolomonDivisor(ecPerBlock);

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let block = 0; block < blocks; block += 1) {
    // Group 1 (shorter blocks) precedes group 2 (one byte longer).
    const length = shortBlockLength + (block >= firstLongBlock ? 1 : 0);
    const data = dataCodewords.subarray(offset, offset + length);
    offset += length;
    dataBlocks.push(data);
    ecBlocks.push(reedSolomonRemainder(data, divisor));
  }
  if (offset !== dataCodewords.length) {
    throw new Error("internal QR block split mismatch");
  }

  const result = new Uint8Array(rawCodewords);
  let cursor = 0;
  const longestData = shortBlockLength + (longBlocks > 0 ? 1 : 0);
  for (let index = 0; index < longestData; index += 1) {
    for (const block of dataBlocks) {
      if (index < block.length) result[cursor++] = block[index];
    }
  }
  for (let index = 0; index < ecPerBlock; index += 1) {
    for (const block of ecBlocks) result[cursor++] = block[index];
  }
  if (cursor !== rawCodewords) {
    throw new Error("internal QR interleave mismatch");
  }
  return result;
}

// --- Symbol construction ----------------------------------------------------

function createEmptySymbol(size) {
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  return { size, modules, reserved };
}

function setFunctionModule(symbol, x, y, dark) {
  if (x < 0 || y < 0 || x >= symbol.size || y >= symbol.size) return;
  symbol.modules[y][x] = dark ? 1 : 0;
  symbol.reserved[y][x] = 1;
}

function drawFinderPattern(symbol, centerX, centerY) {
  for (let deltaY = -4; deltaY <= 4; deltaY += 1) {
    for (let deltaX = -4; deltaX <= 4; deltaX += 1) {
      const distance = Math.max(Math.abs(deltaX), Math.abs(deltaY));
      setFunctionModule(
        symbol,
        centerX + deltaX,
        centerY + deltaY,
        distance !== 2 && distance !== 4,
      );
    }
  }
}

function drawAlignmentPattern(symbol, centerX, centerY) {
  for (let deltaY = -2; deltaY <= 2; deltaY += 1) {
    for (let deltaX = -2; deltaX <= 2; deltaX += 1) {
      const distance = Math.max(Math.abs(deltaX), Math.abs(deltaY));
      setFunctionModule(
        symbol,
        centerX + deltaX,
        centerY + deltaY,
        distance !== 1,
      );
    }
  }
}

function drawFunctionPatterns(symbol, version) {
  const { size } = symbol;

  // Timing patterns.
  for (let index = 0; index < size; index += 1) {
    setFunctionModule(symbol, 6, index, index % 2 === 0);
    setFunctionModule(symbol, index, 6, index % 2 === 0);
  }

  // Finder patterns with separators at three corners.
  drawFinderPattern(symbol, 3, 3);
  drawFinderPattern(symbol, size - 4, 3);
  drawFinderPattern(symbol, 3, size - 4);

  // Alignment patterns, skipping the three that collide with finders.
  const positions = ALIGNMENT_POSITIONS[version - 1];
  for (const centerY of positions) {
    for (const centerX of positions) {
      const nearTopLeft = centerX === 6 && centerY === 6;
      const nearTopRight = centerX === size - 7 && centerY === 6;
      const nearBottomLeft = centerX === 6 && centerY === size - 7;
      if (nearTopLeft || nearTopRight || nearBottomLeft) continue;
      drawAlignmentPattern(symbol, centerX, centerY);
    }
  }

  // Format information cells are reserved before data placement; their values
  // are written once the mask is chosen.
  reserveFormatAreas(symbol);

  drawVersionBits(symbol, version);
}

function reserveFormatAreas(symbol) {
  const { size } = symbol;
  for (let index = 0; index <= 5; index += 1) {
    setFunctionModule(symbol, 8, index, false);
  }
  setFunctionModule(symbol, 8, 7, false);
  setFunctionModule(symbol, 8, 8, false);
  setFunctionModule(symbol, 7, 8, false);
  for (let index = 9; index < 15; index += 1) {
    setFunctionModule(symbol, 14 - index, 8, false);
  }
  for (let index = 0; index < 8; index += 1) {
    setFunctionModule(symbol, size - 1 - index, 8, false);
  }
  for (let index = 8; index < 15; index += 1) {
    setFunctionModule(symbol, 8, size - 15 + index, false);
  }
  // The module above the bottom-left finder is always dark.
  setFunctionModule(symbol, 8, size - 8, true);
}

function drawFormatBits(symbol, level, mask) {
  const { size } = symbol;
  const errorLevelBits = EC_LEVELS[level].formatBits;
  const data = (errorLevelBits << 3) | mask;

  let remainder = data;
  for (let index = 0; index < 10; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  const bits = ((data << 10) | remainder) ^ 0x5412;

  for (let index = 0; index <= 5; index += 1) {
    setFunctionModule(symbol, 8, index, getBit(bits, index));
  }
  setFunctionModule(symbol, 8, 7, getBit(bits, 6));
  setFunctionModule(symbol, 8, 8, getBit(bits, 7));
  setFunctionModule(symbol, 7, 8, getBit(bits, 8));
  for (let index = 9; index < 15; index += 1) {
    setFunctionModule(symbol, 14 - index, 8, getBit(bits, index));
  }

  for (let index = 0; index < 8; index += 1) {
    setFunctionModule(symbol, size - 1 - index, 8, getBit(bits, index));
  }
  for (let index = 8; index < 15; index += 1) {
    setFunctionModule(symbol, 8, size - 15 + index, getBit(bits, index));
  }
  // The module above the bottom-left finder is always dark.
  setFunctionModule(symbol, 8, size - 8, true);
}

function drawVersionBits(symbol, version) {
  if (version < 7) return;
  let remainder = version;
  for (let index = 0; index < 12; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | remainder;

  for (let index = 0; index < 18; index += 1) {
    const dark = getBit(bits, index);
    const a = symbol.size - 11 + (index % 3);
    const b = Math.floor(index / 3);
    setFunctionModule(symbol, a, b, dark);
    setFunctionModule(symbol, b, a, dark);
  }
}

function placeCodewords(symbol, codewords) {
  const { size } = symbol;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (
          symbol.reserved[y][x] === 0 &&
          bitIndex < totalBits
        ) {
          const byte = codewords[bitIndex >>> 3];
          symbol.modules[y][x] = (byte >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
      }
    }
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      throw new RangeError("mask must be an integer from 0 to 7");
  }
}

function applyMask(symbol, mask) {
  for (let y = 0; y < symbol.size; y += 1) {
    for (let x = 0; x < symbol.size; x += 1) {
      if (symbol.reserved[y][x] === 0 && maskBit(mask, x, y)) {
        symbol.modules[y][x] ^= 1;
      }
    }
  }
}

function cloneSymbol(symbol) {
  return {
    size: symbol.size,
    modules: symbol.modules.map((row) => Uint8Array.from(row)),
    reserved: symbol.reserved,
  };
}

function penaltyScore(modules) {
  const size = modules.length;
  let score = 0;

  // N1: five or more same-coloured modules in a row or column.
  for (let y = 0; y < size; y += 1) {
    let runLength = 1;
    for (let x = 1; x < size; x += 1) {
      if (modules[y][x] === modules[y][x - 1]) {
        runLength += 1;
      } else {
        if (runLength >= 5) score += 3 + (runLength - 5);
        runLength = 1;
      }
    }
    if (runLength >= 5) score += 3 + (runLength - 5);
  }
  for (let x = 0; x < size; x += 1) {
    let runLength = 1;
    for (let y = 1; y < size; y += 1) {
      if (modules[y][x] === modules[y - 1][x]) {
        runLength += 1;
      } else {
        if (runLength >= 5) score += 3 + (runLength - 5);
        runLength = 1;
      }
    }
    if (runLength >= 5) score += 3 + (runLength - 5);
  }

  // N2: 2x2 blocks of one colour.
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const value = modules[y][x];
      if (
        value === modules[y][x + 1] &&
        value === modules[y + 1][x] &&
        value === modules[y + 1][x + 1]
      ) {
        score += 3;
      }
    }
  }

  // N3: finder-like 1:1:3:1:1 patterns with four light modules beside them.
  const patternForward = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const patternBackward = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matchesPattern = (getter, start) => {
    let forward = true;
    let backward = true;
    for (let offset = 0; offset < 11; offset += 1) {
      const value = getter(start + offset);
      if (value !== patternForward[offset]) forward = false;
      if (value !== patternBackward[offset]) backward = false;
      if (!forward && !backward) return false;
    }
    return true;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x <= size - 11; x += 1) {
      if (matchesPattern((index) => modules[y][index], x)) score += 40;
    }
  }
  for (let x = 0; x < size; x += 1) {
    for (let y = 0; y <= size - 11; y += 1) {
      if (matchesPattern((index) => modules[index][x], y)) score += 40;
    }
  }

  // N4: deviation of the dark-module proportion from 50% in 5% steps.
  let dark = 0;
  for (const row of modules) {
    for (const value of row) dark += value;
  }
  const total = size * size;
  const k = Math.floor(Math.abs((dark * 100) / total - 50) / 5);
  if (k > 0) score += k * 10;

  return score;
}

/**
 * Encode `text` as a QR Code symbol.
 *
 * @param {string} text UTF-8 payload
 * @param {{errorCorrectionLevel?: "L"|"M"|"Q"|"H", mask?: number}} [options]
 * @returns {{size:number, modules:Uint8Array[], version:number,
 *            mask:number, errorCorrectionLevel:string}}
 */
export function createQrMatrix(text, options = {}) {
  assertString(text, "text");
  if (text.length === 0) throw new RangeError("text must not be empty");

  const level = options.errorCorrectionLevel ?? "M";
  if (!Object.hasOwn(EC_LEVELS, level)) {
    throw new TypeError("errorCorrectionLevel must be L, M, Q or H");
  }
  if (
    options.mask !== undefined &&
    (!Number.isInteger(options.mask) || options.mask < 0 || options.mask > 7)
  ) {
    throw new RangeError("mask must be an integer from 0 to 7");
  }

  const payloadBytes = textEncoder.encode(text);
  const version = chooseVersion(payloadBytes, level);
  const size = 17 + version * 4;

  const dataCodewords = buildDataCodewords(payloadBytes, version, level);
  const codewords = interleaveCodewords(dataCodewords, version, level);

  const base = createEmptySymbol(size);
  drawFunctionPatterns(base, version);
  placeCodewords(base, codewords);

  const candidates =
    options.mask === undefined
      ? [0, 1, 2, 3, 4, 5, 6, 7]
      : [options.mask];

  let best = null;
  for (const mask of candidates) {
    const candidate = cloneSymbol(base);
    applyMask(candidate, mask);
    drawFormatBits(candidate, level, mask);
    const score = penaltyScore(candidate.modules);
    if (!best || score < best.score) best = { mask, candidate, score };
  }

  return {
    size,
    modules: best.candidate.modules,
    version,
    mask: best.mask,
    errorCorrectionLevel: level,
  };
}

/**
 * Render a matrix as an inline SVG string. The payload is never included; the
 * only dynamic values are numeric coordinates and escaped presentation values.
 */
export function qrToSvg(
  matrix,
  {
    moduleSize = 4,
    margin = 4,
    dark = "#10231a",
    light = "#ffffff",
    label = "Wi-Fi QR code",
  } = {},
) {
  if (!matrix || !Array.isArray(matrix.modules) || !Number.isInteger(matrix.size)) {
    throw new TypeError("a QR matrix from createQrMatrix is required");
  }
  if (!Number.isInteger(moduleSize) || moduleSize < 1) {
    throw new RangeError("moduleSize must be a positive integer");
  }
  if (!Number.isInteger(margin) || margin < 0) {
    throw new RangeError("margin must be a non-negative integer");
  }

  const total = (matrix.size + margin * 2) * moduleSize;
  let path = "";
  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.modules[y];
    let x = 0;
    while (x < matrix.size) {
      if (row[x] !== 1) {
        x += 1;
        continue;
      }
      let run = 1;
      while (x + run < matrix.size && row[x + run] === 1) run += 1;
      path += `M${(x + margin) * moduleSize} ${(y + margin) * moduleSize}h${
        run * moduleSize
      }v${moduleSize}h${-run * moduleSize}z`;
      x += run;
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}"`,
    ` width="${total}" height="${total}" role="img"`,
    ` aria-label="${escapeAttribute(label)}" shape-rendering="crispEdges">`,
    `<rect width="${total}" height="${total}" fill="${escapeAttribute(light)}"/>`,
    `<path d="${path}" fill="${escapeAttribute(dark)}"/>`,
    "</svg>",
  ].join("");
}

function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

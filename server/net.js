/**
 * LAN-only request guard.
 *
 * The hub must never accept administration traffic from WAN or public
 * addresses. Forwarding headers are deliberately ignored because they are
 * attacker-controlled unless a trusted proxy is configured (which WS1 does
 * not support).
 */
import { isIP } from "node:net";

export function normalizeRemoteAddress(address) {
  if (typeof address !== "string") return null;
  let value = address.trim().toLowerCase();
  if (value === "") return null;
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
  if (value.startsWith("::ffff:")) {
    const mapped = value.slice("::ffff:".length);
    if (isIP(mapped) === 4) return mapped;
  }
  return value;
}

export function isLanAddress(address) {
  const value = normalizeRemoteAddress(address);
  if (!value) return false;

  const version = isIP(value);

  if (version === 4) {
    const octets = value.split(".").map(Number);
    const [first, second] = octets;
    if (first === 127) return true; // loopback
    if (first === 10) return true; // RFC1918
    if (first === 172 && second >= 16 && second <= 31) return true; // RFC1918
    if (first === 192 && second === 168) return true; // RFC1918
    if (first === 169 && second === 254) return true; // link-local
    return false;
  }

  if (version === 6) {
    if (value === "::1") return true; // loopback
    if (value === "::") return false; // unspecified, never a peer
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true; // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]:/.test(value)) return true; // fe80::/10 link-local
    return false;
  }

  return false;
}

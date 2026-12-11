/**
 * Firmware capability discovery.
 *
 * Fail closed: only the literal string "supported" from a successful probe
 * marks a capability as available. Missing values, unknown states, malformed
 * probe responses, and probe errors all resolve to "unsupported".
 */
import { OPERATIONS } from "../operations.js";

function unsupportedCapabilities() {
  const capabilities = {};
  for (const operation of OPERATIONS) {
    capabilities[operation.capability] = "unsupported";
  }
  return capabilities;
}

function readFirmware(raw) {
  if (!raw || typeof raw !== "object") return {};
  if (!raw.firmware || typeof raw.firmware !== "object") return {};
  return raw.firmware;
}

export async function probeFirmware(adapter, { now = () => Date.now() } = {}) {
  let raw;
  try {
    raw = await adapter.probeCapabilities();
  } catch {
    return {
      reachable: false,
      source: "unknown",
      firmware: { model: "unknown", version: "unknown" },
      capabilities: unsupportedCapabilities(),
      probedAt: new Date(now()).toISOString(),
    };
  }

  const firmware = readFirmware(raw);
  const declared =
    raw && typeof raw === "object" && raw.capabilities &&
    typeof raw.capabilities === "object"
      ? raw.capabilities
      : {};

  const capabilities = {};
  for (const operation of OPERATIONS) {
    capabilities[operation.capability] =
      declared[operation.capability] === "supported"
        ? "supported"
        : "unsupported";
  }

  return {
    reachable: true,
    source: typeof firmware.source === "string" ? firmware.source : "unknown",
    firmware: {
      model: typeof firmware.model === "string" ? firmware.model : "unknown",
      version:
        typeof firmware.version === "string" ? firmware.version : "unknown",
    },
    capabilities,
    probedAt: new Date(now()).toISOString(),
  };
}

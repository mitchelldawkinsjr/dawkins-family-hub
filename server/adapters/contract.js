/**
 * Firmware adapter contract (WS1).
 *
 * Implementations must expose these methods. The HTTP layer only calls them
 * through `server/operations.js`, after capability gating. A live firmware
 * adapter is intentionally not shipped in WS1.
 */
export const ADAPTER_METHODS = Object.freeze([
  "probeCapabilities",
  "readSystemStatus",
  "readWifiStatus",
  "restartWifi",
]);

export function assertAdapterContract(adapter) {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError("Firmware adapter must be an object");
  }
  for (const method of ADAPTER_METHODS) {
    if (typeof adapter[method] !== "function") {
      throw new TypeError(
        `Firmware adapter is missing required method: ${method}`,
      );
    }
  }
  return adapter;
}

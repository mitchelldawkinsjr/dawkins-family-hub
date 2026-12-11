/**
 * Mock firmware adapter used by WS1 tests and local demos.
 *
 * Every mutation is in-memory only. The adapter never reads or writes router
 * state and never shells out.
 */
export const MOCK_CAPABILITIES = Object.freeze({
  "system.status": "supported",
  "wifi.status": "supported",
  "wifi.restart": "supported",
});

export function createMockAdapter({
  capabilities = MOCK_CAPABILITIES,
  now = () => Date.now(),
  failProbe = false,
} = {}) {
  let declared = { ...capabilities };
  let probeCalls = 0;
  let wifiRestarts = 0;
  const calls = [];
  const restartArgs = [];

  return {
    calls,
    restartArgs,
    get probeCalls() {
      return probeCalls;
    },
    get wifiRestarts() {
      return wifiRestarts;
    },
    setCapabilities(next) {
      declared = { ...next };
    },
    async probeCapabilities() {
      probeCalls += 1;
      calls.push("probeCapabilities");
      if (failProbe) throw new Error("mock firmware probe failed");
      return {
        firmware: {
          model: "GL-MT3600BE",
          version: "mock-1.0.0",
          source: "mock",
        },
        capabilities: { ...declared },
      };
    },
    async readSystemStatus() {
      calls.push("readSystemStatus");
      return {
        hostname: "family-hub-mock",
        model: "GL-MT3600BE",
        uptimeSeconds: 3600,
        observedAt: now(),
      };
    },
    async readWifiStatus() {
      calls.push("readWifiStatus");
      return { enabled: true, ssid: "Mock-Family", clients: 2 };
    },
    async restartWifi(...args) {
      calls.push("restartWifi");
      restartArgs.push(args);
      wifiRestarts += 1;
      return { restarted: true, restartedAt: now() };
    },
  };
}

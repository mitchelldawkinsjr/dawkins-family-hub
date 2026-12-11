/**
 * Allowlisted operations. This is the only place an HTTP request can reach a
 * firmware adapter method. There is no generic "run this" operation and no
 * request-supplied command, argument list, or shell string.
 */
export const OPERATIONS = Object.freeze([
  Object.freeze({
    id: "system.status",
    capability: "system.status",
    mutating: false,
    execute: (adapter) => adapter.readSystemStatus(),
  }),
  Object.freeze({
    id: "wifi.status",
    capability: "wifi.status",
    mutating: false,
    execute: (adapter) => adapter.readWifiStatus(),
  }),
  Object.freeze({
    id: "wifi.restart",
    capability: "wifi.restart",
    mutating: true,
    execute: (adapter) => adapter.restartWifi(),
  }),
]);

const OPERATIONS_BY_ID = new Map(OPERATIONS.map((operation) => [operation.id, operation]));

export function findOperation(id) {
  return OPERATIONS_BY_ID.get(id) ?? null;
}

# V1 product specification
Target Beryl 7 stock firmware; no replacement firmware, no runtime cloud dependencies. Family portal separate from authenticated administrator dashboard.
- WS1: firmware capability discovery, threat model, adapter contracts, mocked fixtures, isolated HTTP service and reversible installer design. Verify actual GL.iNet interfaces; don't guess endpoints.
- WS2: responsive dashboard, Wi-Fi SSID, authenticated credential reveal and real locally generated Wi-Fi QR (escape special characters). No secret caching, logging or public QR.
- WS3: LAN/WAN/internet status, uptime, DHCP/wireless clients, traffic deltas with counter resets and interface distinction. Offline status distinct from LAN status.
- WS4: WireGuard, AdGuard Home and Tailscale status/toggles via verified firmware service adapters; Tailscale auth status, IP and exit node selection, safe conflict detection; no authentication tokens in UI. Fail closed, preserve LAN, no remote access by default.
- WS5: family portal with Cinema SMB/DLNA instructions for Kodi, Infuse, Roku and VLC, USB storage status and Little Sprouts offline room instructions. No game/server changes. Printed Wi-Fi QR recommended for initial join.
- WS6: integration, CI, install/update/uninstall with backups and rollback, LAN-only firewall scope, manual hardware acceptance guide. No live device changes by agents.
Acceptance: mock tests for unsupported firmware, unauthorized requests, CSRF, command injection, offline WAN, service errors, traffic resets, QR escaping; no WAN listener or credentials in repository. Real router acceptance remains owner-gated. Keep bundle lightweight, no runtime Node/Docker. Optional future profiles, subnet routes and exit-node advertising deferred.

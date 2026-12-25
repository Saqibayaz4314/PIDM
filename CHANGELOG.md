# Changelog

All notable changes to PIDM are documented here.

## Unreleased (0.3.0 hardening)

### Security
- Replaced string-based private IP checks with Node `net.BlockList` + IPv4-mapped IPv6 hex parsing (`isPrivateIp`), blocking `::ffff:7f00:1`, `::`, `ff00::/8`, and reserved ranges in both HTTP/API and FTP paths.
- Added manual redirect re-validation (`fetchAllowed`) for `/api/probe` and site grabber crawling, plus `referer`/`origin` URL checks on `/api/jobs` and `/api/jobs/batch`.
- Added `Host` header validation on `/api/` endpoints to defend against DNS rebinding.
- Stopped returning plaintext session proxy passwords from `GET /api/settings` (exposes `hasPassword` boolean instead and preserves session password across partial updates).
- Added Electron `will-navigate` guard and trusted-sender origin validation on IPC handlers.
- Added native messaging frame length validation (1 MiB cap) in `src/native-host.cjs`.
- Replaced shell-interpolated `execSync` in `scripts/build-extension.cjs` with `execFileSync`.

### Fixed
- Resolved `PYTHON_DOWNLOADER_PATH` in `src/server.js` via `runtimeResources().pythonDownloader` instead of `process.cwd()`.
- Made `DownloadManager.setSettings()` validate patches atomically before mutating in-memory state, and rejected enabling proxy with an empty host.
- Changed `_queuePaused` from a `Set` to a `Map` (`id -> queue`) so resuming one queue no longer unpauses jobs paused by another queue.
- Returned HTTP `404` instead of `500` when targeting a missing/already-removed download ID.
- Handled `206` probe responses with unknown total length (`bytes 0-0/*`) cleanly.
- Checked staging volume free space in `checkSpace()` when `dataDir` and `root` span different volumes.
- Hardened `executeFetch` proxy mode with buffered SOCKS5 framing, hostname length checks, abort cleanup, and redirect following.
- Fixed Python downloader `_single_stream()` to report cumulative progress and `fsync` before replace.
- Omitted public DHT entry-point flag when `TorrentEngine` runs in `localOnly` mode.
- Fixed duplicate `#open-settings` click listener, menu `aria-expanded` state, `File -> Exit` with `closeToTray`, atomic `window-state.json` writes, tray menu refresh flicker, status bar fake `1.0 GB` denominator, `#sb-network` offline status, and `aria2c.exe` check in `scripts/corresponding-source.cjs`.
- Wired extension content script (`extension/content.js`) to respect `integrationEnabled`, `mediaHover`, and `linkHover` storage preferences, and used native `open-manager` messaging for the "Open PIDM" button.
- Normalized `recentlySent` duplicate suppression key to `cleanUrl` in `extension/background.js`.
- Disabled/cleaned unwired settings controls in Settings -> General and synced `#set-notifications-gen` with `settings.notifications`.
- Added `@media (prefers-reduced-motion: reduce)` and widened compact-mode search input to prevent placeholder clipping.

### Documentation & CI
- Added `CODE_OF_CONDUCT.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md`, and `.github/` issue/PR templates.
- Added `test/hardening.test.js` regression tests for SSRF, atomic settings, queue pause isolation, and proxy redirects/SOCKS5 framing.

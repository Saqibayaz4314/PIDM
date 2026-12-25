# PIDM Architecture

PIDM (Personal Internet Download Manager) is an Electron desktop application backed by a loopback-only Node.js HTTP service and optional bundled media/torrent binaries.

## Component Map

```text
Browser Extension (extension/)
  background.js   — context menus, webRequest media sniffing, download interception
  content.js      — hover button, link bar, quality dialog, site grabber (respects storage toggles)
  connection.js   — pinned-origin pairing & native-messaging auto-launch fallback
  popup.js        — live speeds, active queue controls, detected tab streams
  options.js      — interception filters & extension preferences
        |
        | HTTP loopback (127.0.0.1:17341) + X-Download-Token
        v
Electron Main Process (src/desktop.cjs) + Preload Bridge (src/preload.cjs)
  - Single-instance lock, window state persistence (atomic write)
  - Sandboxed BrowserWindow (nodeIntegration: false, contextIsolation: true, sandbox: true)
  - will-navigate & IPC sender-origin guards
  - System tray, clipboard watcher, native notifications
        |
        v
Local HTTP API (src/server.js)
  - Timing-safe X-Download-Token authentication
  - Host-header validation & pinned CORS origin for Chrome/Edge extension
  - SSRF protection via shared net.BlockList helper (isPrivateIp) and redirect re-validation (fetchAllowed)
  - Rate limiting (600 req/min/IP with stale entry pruning)
  - Serves web/ UI with strict CSP
        |
        v
DownloadManager (src/downloads.js)
  - Named queues, per-queue pause tracking (Map), priority ordering, scheduler & pause windows
  - Global rate limiter (shared token clock across HTTP/FTP workers)
  - Pre-flight disk-space checks across root and staging volumes
  - Positioned single-file staging (.parts/<id>.data) with fsync'd checkpoints & ETag/Last-Modified validation
  - Hardlink/atomic publish with auto-rename or atomic replace
  - Optional SHA-256 verification before publish
        |
        +-- TransferPool (src/transfer.js)      — HTTP/HTTPS leases, Retry-After, stall detection, HTTP/SOCKS5 proxy + redirects
        +-- FTP/FTPS (src/ftp.js)               — EPSV/PASV, explicit/implicit TLS, SIZE/MDTM/REST resume, BlockList SSRF guard
        +-- Media (src/media.js)                — yt-dlp protocol lines, FFmpeg merge, HTML stream discovery
        +-- Stream Relay (src/stream-relay.js)  — loopback HLS playlist rewriter, 429 cooldown, 403/410 token refresh
        +-- Torrent (src/torrent.js)            — loopback aria2c JSON-RPC daemon, metadata follow, integrity checks
        +-- Python Booster (tools/pidm_downloader.py) — opt-in multi-connection Python downloader
        +-- Persistence (src/history.js)        — atomic temp+sync+rename JSON writes with lock retries & corrupt backup
        +-- Updater (src/updater.js)            — opt-in GitHub release checker (PIDM_UPDATE_REPOSITORY)
```

## Security Boundaries

- **Renderer isolation:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP (`default-src 'self'`), denied popups (`setWindowOpenHandler`), and blocked cross-origin navigation (`will-navigate`).
- **Local API:** Bound to `127.0.0.1`, requires 256-bit `X-Download-Token`, validates `Host` header, and pins pairing CORS to the shipped extension key.
- **Remote fetches:** Blocks loopback, link-local, CGNAT, RFC1918, ULA, and IPv4-mapped IPv6 hex addresses unless `PIDM_ALLOW_PRIVATE_URLS=1` is explicitly enabled for local test fixtures.
- **Credentials:** Proxy passwords are never persisted to `settings.json` and are omitted from `GET /api/settings` responses (`hasPassword` boolean only).

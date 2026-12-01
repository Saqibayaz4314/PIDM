# PIDM Development Progress Report

This file tracks the staged upgrade of PIDM to IDM-grade quality, per the master audit-and-upgrade prompt. It exists so work can continue across sessions. Audit findings and the full feature inventory live in [AUDIT.md](AUDIT.md).

## Current status

- Stage 10 (audit): done
- Stage 11 (cleanup): done
- Stage 12 (engine repair): done
- **Stage 13 (main UI redesign): done 2026-10-31**
- Stage 14 (dialogs and popup ecosystem): done 2026-10-31
- **Stage 15 (queues, scheduler, categories): done 2026-10-31**
- **Stage 16 (intelligence, integrity, analytics): done 2026-10-31**
- **Stage 17 (settings panel, system tray, security hardening): done 2026-10-31**
- **Stage 18 (testing, packaging, documentation): done 2026-10-31** — the staged upgrade is complete
- **UI redesign, IDM-inspired (UI-R1 through UI-R15): done 2026-10-31** — the redesigned UI replaces the pre-redesign web UI inside the existing app and is connected to the existing engine, database and services; no separate prototype was built
- **Final audit (A1–A14, 17-phase master prompt): in progress** — A1 inventory/baseline done, A2 E2E download matrix done, **A3 functional control audit done 2026-11-01**

Rules from the master prompt that shape all work: never fake progress/speed; never create nonfunctional buttons or decorative settings; never auto-execute downloaded programs; never bypass DRM/auth/access controls; treat downloaded files as untrusted; never destroy history records or remove functionality without understanding it; preserve user data; never disable failing tests to get a green report.

## IDM-inspired UI redesign (UI-R1 – UI-R15, 2026-10-31)

Per the redesign master prompt ("You must update the actual existing application and connect every UI component to the existing backend, download engine, database, and application services"), the web UI was rebuilt inside the existing Electron app — same server, engine, database and pairing-token security model. Progress per stage:

- **UI-R1 — design tokens + theme system**: navy #10264A / #173B70, blue #087CE5, light-blue #EAF3FF, bg #F4F7FC, surface #FFFFFF, text #14233B, muted #65758B, success #25A65A, warning #E7A326, error #E34D4D, border #DCE5F0; dark variants on `[data-theme=dark]`. web/style.css and web/theme.js rewritten (3-way light/dark/system theme, matchMedia listener, localStorage pre-paint choice synced with engine settings).
- **UI-R2 — header + menu bar**: navy gradient titlebar (drag region, brand, version, connection pill, 3 theme buttons, settings shortcut, min/max/close via preload `pidm.window`); functional File/Downloads/View/Tools/Help menu bar with hover-switch dropdowns — every entry wired (Add URL, Batch, Import/Export, Exit, Resume/Pause/Stop/Delete, Properties/Open File/Open Folder, View toggles for toolbar/sidebar/status bar/compact/theme/columns, Scheduler, Queue Manager, Grabber, Speed Limiter, History, Diagnostics, Analytics, Integration, Docs, About, Updates).
- **UI-R3 — toolbar + search**: 12 labeled toolbar buttons (Add URL, Batch, Resume, Pause, Stop, Stop All, Delete, Delete All, Scheduler, Grabber, Settings, History), all real; search box with scope selector (everything/name/url/category/status), clear button, live filtering and empty state.
- **UI-R4 — category sidebar**: status filters (all/downloading/queued/paused/completed/failed) and 7 built-in categories with live counts; custom categories create/rename/delete via the prompt dialog, persisted in settings; category moves via context menu.
- **UI-R5 — download table**: 10 columns; checkbox multi-select with select-all/indeterminate, Ctrl+A, shift-range; 8 sortable columns with arrow indicators; column resize (drag), reorder (header drag) and visibility (View menu), persisted in `pidm.columns`; virtualization (spacer + absolutely positioned rows, ±6 overscan, 150-view cap, stale-view purge); right-click context menu with Category/Move-to-queue/Priority submenus, Copy URL/path, Properties, Remove; double-click opens properties; keyboard shortcuts Ctrl+A / Del / Enter / Space.
- **UI-R6 — status bar + bandwidth graph**: real /api/stats values (speed, active, queued, transferred, library summary), connection dot, live mini bandwidth graph.
- **UI-R7 — Add URL dialog + probe**: URL + paste, type auto/direct/video, category, connections, queue, priority, start immediately, destination + native folder browse (preload pickDirectory), advanced (SHA-256 checksum, speed limit, start-at, Python booster, auto-shutdown); `POST /api/probe` fills real filename/size metadata; video pages offer real extractor quality choices.
- **UI-R8 — progress window + completion/error popups**: progress dialog live-updates while open (percent, received, speed, average, ETA, connections, queue, category, speed chart) with pause/resume/remove/open-folder; completion dialog with Open file/Open folder/Copy path + session suppression; failure toasts with Retry.
- **UI-R9 — settings window**: 7 tabs (General/Downloads/Connection/Appearance/Notifications/Schedule/Advanced); every control persists through /api/settings or its dedicated endpoint (download dir with migration, overwrite rename/replace, default queue/segments, speed limit, main-queue max, pause window with days, notifications, clipboard, toast duration/position, silent mode, compact, row height, font size, launch at login, start minimized, close to tray, Python booster, reset settings).
- **UI-R10 — history window**: search + status filter + CSV export + clear; clearing removes analytics records only — downloaded files are never touched.
- **UI-R11 — scheduler**: month calendar with task dots; task form (date, time, action start/stop/pause/resume, repeat once/daily/weekly, enabled); engine scheduledTasks with unref'd timers re-armed on init; /api/scheduler routes.
- **UI-R12 — queue manager**: per-queue max downloads and priority, start/pause; create custom queues, delete (built-ins protected); queue chips bar on the main view.
- **UI-R13 — site grabber**: `POST /api/grabber` same-origin BFS crawler (depth 0–2, 25-page/500-resource caps, 15 s timeouts) with type filters, result grid, select-all and Download selected — restricted to authorized, publicly accessible same-site resources by the existing SSRF guard.
- **UI-R14 — browser popup + tray + window persistence**: integration dialog with extension-folder shortcut (real MV3 extension already bundled); system tray with live tooltip and Show/Pause all/Resume all/Open folder/Quit; window size/position/maximized state persisted.
- **UI-R15 — final testing**: scripts/verify-ui.cjs fully rewritten for the new layout (22 automated checks, 3 theme-correct screenshots), full regression, documentation updates, installer rebuild. Installer rebuilt 2026-10-31 into a fresh output dir (`release-build-ui3`, per the Qoder file-lock workaround) and copied into `release/` with EBUSY retry: `PIDM-Setup-0.3.0-x64.exe` (183 MB) + `win-unpacked/`, `SHA256SUMS.txt` regenerated (ca963da2…78a8). `npm run test:packaged` passes against the rebuilt app (app started, 720p with merged audio, extension bundled, externalNodeOnPath false). Stale Qoder-locked temp dirs on disk for later deletion: release/pack-new, release-pack-tmp, release-build-2, release-build-ui3.

### Files modified (redesign)
- web/index.html, web/app.js, web/style.css, web/theme.js, web/icons.svg — rewritten for the new layout
- src/server.js — /api/probe, /api/grabber, /api/scheduler, /api/queues/create + delete, DELETE preflight, batch category/queue/paused passthrough, savedPath in reveal/open, settings reset, empty-body-tolerant readBody, PIDM_ALLOW_PRIVATE_URLS honored by the CLI entry
- src/downloads.js — preferences/overwriteMode/downloadDir (init migration never deletes)/savedPath/scheduledTasks/custom queues/resetSettings; runPython booster capture
- tools/pidm_downloader.py — `_probe` requires 206 + Content-Range (see fixes)
- scripts/verify-ui.cjs — rewritten for the new layout
- test/advanced.test.js — probe, grabber, scheduler, queue CRUD, settings reset coverage
- PROGRESS.md — this section

### Files added
- none

### Files removed
- none

### Tests run
- `npm test`: 85 tests, 80 pass, 0 fail, 5 environment-gated skips — stable across repeated runs
- `npm run lint`: clean
- `npm run test:ui`: all 22 checks pass (dialogs hidden at load, header/menu/toolbar, theme + persistence + screenshots, sorting, context menu, properties, pause, filters + counts, search + empty state, integration dialog, completion dialog, checksum field, diagnostics, analytics, settings persistence, compact layout, reload persistence)
- Live browser verification (browser-use MCP, temp-root harness): every dialog exercised end-to-end — Add URL created a real job, probe returned real metadata, progress dialog showed real values, completion popup fired on real transition, properties listed 18 real rows, context-menu category move persisted, batch with dedup, keyboard shortcuts, grabber end-to-end (3 jobs, exact byte counts), history with real analytics, scheduler calendar, queue manager, settings persistence across restart, category create/rename/delete, zero console errors
- `npm run test:packaged`: pass
- Pixel-sampled screenshots confirm light/dark/compact captures match the design tokens

### Failures found and fixed during the redesign
- Five dialog classes (.history-window/.settings-window/.queue-manager/.scheduler-window/.grabber-window) set `display:flex` directly, overriding the UA `dialog:not([open]){display:none}` rule → all dialogs rendered stacked at load. Fixed with `dialog.dialog:not([open]){display:none}`; verified via computed-style probe of all 17 dialogs.
- Python booster failed every segment with "Error: HTTP 200" on range-less servers — `_probe` returned Content-Length from a 200 response to a Range request, so the segmented path ran against a server that ignores Range. Fixed to require 206 + Content-Range; the single-stream fallback then handles range-less servers (verified end-to-end).
- Standalone server rejected private URLs — server.js CLI entry ignored PIDM_ALLOW_PRIVATE_URLS while desktop.cjs honored it. Fixed; default remains false (no security regression).
- Grabber "Download selected" posted `url: undefined` (read the icon span's title) → fixed to `span[title]`; verified 3 jobs with exact byte counts.
- Context-menu category move double-posted (empty-body POST → 500, then the real POST) → single POST with body via act(); readBody tolerates empty bodies; verified a single clean 200.
- Toolbar + table overflow at 1280×880: fixed px column tracks (1046 px total) overflowed the card and clipped the actions column, and toolbar labels pushed the search box off-screen → grid tracks now `minmax(0, Npx)`, toolbar collapses to icon-only ≤1380 px, search input shrinkable; verified scrollWidth ≤ innerWidth at 1280 and 860 px.
- Failed rows showed "Paused" as their status subtext → now "Failed".
- verify-ui screenshots captured stale compositor frames from hidden windows (light/dark shots came out swapped) → a 1 px resize nudge forces a frame before each capture; verified by pixel sampling.

## Stage 16 — Intelligence, integrity, analytics (2026-10-31)

### Completed work
- Engine (src/downloads.js): append-only analytics log — every job that reaches a terminal state (completed/failed) is recorded from run()'s finally path with timestamp, status, bytes (total for completed, received for failed), name, mode and numeric quality; capped at 5000 entries; persisted to analytics.json through the same writeHistory/checkpoint discipline as downloads.json; loads on init (missing/corrupt file falls back to empty); close() waits for the pending save. `getAnalytics()` exposes the log; `close()` is now idempotent (second call is a no-op), which made test teardown safe to call unconditionally.
- Integrity (engine existed since stage 12, UI now wires it): the new-download form gained a SHA-256 checksum field; client validates the 64-hex format before POSTing; the engine verifies the downloaded file before publish and fails the job on mismatch (corrupt files are never published — verified live); the properties dialog shows an Integrity row (Verified / Verification failed / Will verify on completion).
- Server (src/server.js): `GET /api/analytics` (last 1000 events + total count) and `GET /api/diagnostics` (version, platform, arch, uptime, download folder, free disk space, video engine/FFmpeg/Python capability booleans, speed limit, auto-shutdown, per-status totals + derived total/active counts, success rate, average/peak speed, total bytes transferred).
- Web UI (web/app.js, web/index.html, web/style.css, web/icons.svg): Diagnostics dialog (shield icon in the header) with 17 capability rows and Available/Missing status chips; Analytics dashboard (chart icon) with four summary chips (total downloaded, completed, failed, success rate), a 14-day daily-bytes bar chart, a category distribution chart (files categorized by extension/mode), and CSV/JSON export via Blob download. Both dialogs share the established dialog styles; charts are pure CSSOM (CSP-safe).

### Files modified
- src/downloads.js (analytics log + getAnalytics + idempotent close + numeric-only quality in events)
- src/server.js (GET /api/analytics, GET /api/diagnostics)
- web/app.js (checksum validation + submit, Integrity row, diagnostics + analytics dialog handlers, exports)
- web/index.html (header buttons, checksum input, diagnostics + analytics dialogs)
- web/style.css (checksum input, status chips, analytics summary/chips/charts, dialog-status)
- web/icons.svg (chart icon)
- scripts/verify-ui.cjs (stage-16 checks: checksumField, diagnosticsDialog, analyticsDashboard)
- test/advanced.test.js (2 new tests — see below)

### Files added
- none (temporary live-test harness pidm-live-harness.mjs created in the OS temp dir and deleted after verification)

### Files removed
- none

### Tests run
- New engine test: analytics records completion + checksum-verified failure, bad file never published, log survives a manager restart — pass
- New server test: /api/analytics and /api/diagnostics return documented shapes (version/platform/arch/uptime/root/diskFree/extractor/ffmpeg/python/speedLimit/autoShutdown/totals.total+active/totalBytes) — pass
- `npm test`: 83 tests, 78 pass, 0 fail, 5 environment-gated skips
- `npm run lint`: clean
- `npm run test:ui`: all checks pass including checksumField, diagnosticsDialog, analyticsDashboard
- Live browser verification (browser-use MCP against a temp-root harness on 127.0.0.1:17341 with seeded analytics + a local 64 KB fixture): diagnostics dialog shows real system values (v0.3.0, win32 · x64, 23.8 GB free, all three engines Available); analytics dashboard renders 79.0 MB total / 5 completed / 1 failed / 83% from the seed, 14 daily bars with today at 100%, category chart ordered Videos > Archives > Audio > Documents > Images; invalid checksum input rejected client-side with a clear message; a real download with a deliberately wrong 64-hex checksum downloaded the file, failed verification with the exact mismatch error, was never published to the download folder, and its failure appeared in the dashboard (2 failed, 71%) and in the persisted analytics.json; zero console errors.

### Failures found and fixed this stage
- `manager.analytics()` was a prototype method shadowed by the `this.analytics` array property, so the /api/analytics endpoint 500'd and the new engine test failed with "analytics is not a function" → renamed the method to `getAnalytics()` (engine + server + test).
- `GET /api/diagnostics` passed `stats().totals` straight through, but that object only has per-status counts — the UI needed `total`/`active` → the endpoint now derives them.
- Flaky ENOTEMPTY teardown races in test/downloads.test.js (Windows rmdir racing lingering manager handles; intermittent failures across several runs) → every test now awaits `manager.close()` before removing the temp root, `close()` was made idempotent so duplicate/conditional calls are safe, and advanced.test.js got the same safe-close treatment before every `rm`; the manager declarations needed hoisting out of the try blocks so finally can close them.

## Stage 17 — Settings panel, system tray, security hardening (2026-10-31)

### Completed work
- Engine (src/downloads.js): a validated settings whitelist — theme (light/dark/system), notifications, clipboardWatching, defaultQueue, defaultSegments (integer 1–8), launchAtLogin, startMinimized, closeToTray — loaded from settings.json on init (missing keys keep defaults, bad values are ignored), persisted through the checkpointed persistSettings path. `getSettings()` returns the full snapshot (including speedLimit/scheduleAt/autoShutdown/autoPause/queues); `setSettings(patch)` validates every key and throws `Unknown setting:` for anything not whitelisted, so a bad request can never silently half-apply.
- Server (src/server.js): `GET /api/settings` and `POST /api/settings`; the POST wires `onLaunchAtLogin` only when the value actually changed (no redundant OS calls); validation errors from settings and the schedule/window + queue-limit handlers are now surfaced as 400 via the `invalid()` helper instead of leaking as 500s.
- Desktop shell (src/desktop.cjs): system tray (16px icon, refreshed every 2 s) with a live tooltip (`PIDM — 1.2 MB/s · 3 active`) and context menu (Show PIDM / Pause all / Resume all / Open downloads folder / Quit); tray click toggles window visibility; close-to-tray (window close hides instead of quitting, real quit via tray/menu) and start-minimized; desktop notifications gated by the notifications setting; clipboard polling gated by clipboardWatching; launch-at-login applied via app.setLoginItemSettings.
- Web UI (web/app.js, web/index.html, web/style.css, web/theme.js, web/icons.svg): three-way theme switch (light/dark/system with a monitor icon) — system resolves via matchMedia and reacts to OS theme changes live; the engine settings are the source of truth on load (localStorage only carries the pre-paint choice, then syncs). Settings dialog (gear button) with instant-apply controls: appearance, notifications, clipboard watching, default queue + default segments, speed limit (KB/s), main-queue max downloads, pause window (start/stop/days/enabled with validation), auto-shutdown, launch at login, start minimized, close to tray — each persists through /api/settings or its dedicated endpoint with a status line for confirmation/errors. The clipboard popup's "Disable watching" now persists (posts `clipboardWatching: false`) instead of being session-only — a real setting, not a decorative one.
- Security hardening: settings POST validates every key (no unknown keys silently ignored); clipboard watching can be disabled persistently; all validation failures return 400 with the exact reason, shown in the dialog status line.

### Files modified
- src/downloads.js (settings whitelist, getSettings/setSettings, persistence; analytics race fix — see below)
- src/server.js (GET/POST /api/settings, onLaunchAtLogin hook, 400-status validation fixes)
- src/desktop.cjs (tray, close-to-tray, start-minimized, notification + clipboard gating, launch-at-login)
- web/app.js (settings dialog wiring, persistent clipboard disable, 3-way theme)
- web/index.html (settings dialog markup, gear button, theme-switch expansion)
- web/style.css (settings dialog styles, settings-grid, theme buttons, pause-window days)
- web/theme.js (rewritten: system-aware 3-way theme with matchMedia listener + settings sync)
- web/icons.svg (gear, monitor icons)
- scripts/verify-ui.cjs (stage-17 checks + settingsDialog flag in the summary JSON)
- test/advanced.test.js (2 new tests — see below)

### Files added
- none (a temporary live-test harness live-settings-harness.mjs was created under .cache/ and deleted after verification)

### Files removed
- none

### Tests run
- New engine test: settings validate, apply and survive a manager restart — 5 rejection cases (unknown key, invalid theme, non-string queue, out-of-range segments) and persistence across close/reinit — pass
- New server test: settings endpoints expose and update preferences, wiring launch-at-login changes (spy fires only on actual change, 400 on invalid theme, 401 unauthorized) — pass
- `npm test`: 85 tests, 80 pass, 0 fail, 5 environment-gated skips (real yt-dlp/FFmpeg fixtures) — stable across repeated runs
- `npm run lint`: clean
- `npm run test:ui`: all checks pass including settingsDialog (6 theme choices, dialog populates with 4+ queues / segments 4 / window 22:00, segments change persists through /api/settings, close-to-tray toggle, compact layout)
- Live browser verification (browser-use MCP against a temp-root harness on 127.0.0.1:17341 with a seeded settings.json): page loads with the seeded light theme; dialog populates correctly (main/video/music/night queues, segments 4, window 22:00–07:00, speed 0, main max 3); theme → system resolves to dark (OS preference) with aria-pressed sync; /api/settings confirms theme=system, clipboardWatching=false after toggling it off, and autoPause {enabled, 23:00–06:00, day 6} after applying the pause window; POSTing an invalid theme returns 400 and the dialog status line shows the error.

### Failures found and fixed this stage
- verify-ui async evaluate passed a bare `async () => {...}` string, which evaluates to the function object itself — executeJavaScript then fails with "An object could not be cloned" → wrapped in an IIFE so the promise result is returned.
- Analytics race: run() recorded analytics in the finally block after awaits (persist/clearParts), so an observer polling job status could see completed/failed before the analytics event existed — the new server test caught this intermittently (totalEvents 0) → recording now happens synchronously at each terminal-status site (completed in publish, failed in the catch), still fire-and-forget with the write checkpointed; the finally-based recording was removed.

## Stage 18 — Testing, packaging, documentation (2026-10-31)

### Completed work
- Final verification run: `npm test` 85 tests / 80 pass / 0 fail / 5 environment-gated skips (stable across repeated runs), `npm run lint` clean, `npm run test:ui` all checks including the settings dialog.
- Installer rebuilt: `PIDM-Setup-0.3.0-x64.exe` (NSIS, x64) plus `win-unpacked/`, with a fresh `SHA256SUMS.txt`. The build ran into the known Qoder file-lock issue twice (release/ and then the reused temp output dir) — solved by building into a fresh output dir each time and copying the artifacts into release/ with EBUSY retry.
- Packaged smoke test found and fixed a real gap: `npm run test:packaged` had never been runnable against the SSRF guard because the app rejects loopback fixture URLs. The desktop shell now honors `PIDM_ALLOW_PRIVATE_URLS=1` (test-only escape hatch, documented in the README) and the smoke script sets it for the app it spawns. After the fix the smoke test passes end-to-end: app starts without external Node.js, 720p DASH fixture inspected, downloaded, audio merged (verified with FFprobe), extension bundled, test job removed.
- Documentation finished: README features/endpoints/tests/troubleshooting/privacy updated for stages 13–17; AUDIT.md gained the post-upgrade feature comparison (section 5), removed/added file justification (section 6), known limitations and remaining issues (section 7), and the final verification checklist (section 8).

### Files modified
- src/desktop.cjs (PIDM_ALLOW_PRIVATE_URLS test hook)
- scripts/smoke-packaged.cjs (sets the hook for its spawned app)
- README.md (features, API table, tests, troubleshooting, privacy, smoke-test hook)
- AUDIT.md (post-upgrade status, file justifications, limitations, final checklist)
- PROGRESS.md (this section)

### Files added
- none

### Files removed
- none (stale Qoder-locked build-temp dirs release/pack-new, release-pack-tmp, release-build-2 remain on disk and are documented for deletion once the locks drop)

### Tests run
- `npm test`: 85 tests, 80 pass, 0 fail, 5 environment-gated skips
- `npm run lint`: clean
- `npm run test:ui`: all checks pass
- `npm run test:packaged`: pass — app started, 720p with merged audio, extension bundled, externalNodeOnPath: false

### Failures found and fixed this stage
- Packaged smoke test failed with "URL is not publicly reachable" — the SSRF guard (correctly) rejects the loopback fixture URL, and the smoke harness had no way to opt in → added the `PIDM_ALLOW_PRIVATE_URLS=1` environment hook to the desktop shell (normal launches keep the guard) and set it in the smoke script.
- Installer rebuild hit `EBUSY unlink app.asar` when reusing the first temp output dir — Qoder indexes and locks new dirs under the project, so each build now uses a fresh output dir and artifacts are copied into release/ with EBUSY retry.

## Stage 15 — Queues, scheduler, categories (2026-10-31)

### Completed work
- Engine (src/downloads.js): four named queue presets (`main` 3 slots, `video` 1, `music` 1, `night` paused-by-default 2) with per-queue pause and max-downloads limit, persisted in settings.json; per-job `queue`, `priority` and `startAt` fields; priority-sorted start order (priority, then oldest); per-job start timers (`armJobSchedule`); one-shot stop time (`stopAt` → `stopNow` pauses everything active, then clears itself); recurring pause window (`autoPause` with daily/days-of-week/overnight HH:MM ranges) that auto-pauses running jobs at window start and re-queues exactly the jobs it paused (`_autoPaused`) at window end; exported pure helper `pauseWindowActive(now, window)` for testability.
- Fix during test run: unpausing a queue now resumes the jobs that the queue pause had paused (tracked in `_queuePaused`, released on unpause even if the job was moved to another queue meanwhile); `remove()` cleans both tracking sets.
- Server (src/server.js): `GET /api/queues` (presets with per-status counts + schedule/stop/window state), `POST /api/queues/:name/pause|resume|limit`, `POST /api/jobs/:id/priority`, `POST /api/jobs/:id/queue`, `POST /api/schedule/stop`, `POST /api/schedule/window` (validated HH:MM, days 0–6); `POST /api/jobs` accepts `queue`/`priority`/`startAt` and passes them through.
- Web UI (web/app.js, web/index.html): queue chip bar under the composer (pause/resume per queue with active counts), queue picker in the new-download form; queue state refreshed every 5th refresh tick to stay inside the 240/min rate budget.

### Files modified
- src/downloads.js
- src/server.js
- web/app.js
- web/index.html
- test/advanced.test.js (9 new tests: per-queue concurrency gating, paused-queue holding, queue-pause pausing running jobs + resume, priority ordering, per-job startAt, stop time incl. past-time rejection, pause-window pure logic, window auto-pause/auto-resume, queue API incl. invalid-limit and invalid-window rejection)

### Files added
- none (temporary live-test harness tmp-queue-harness.mjs created and deleted after verification)

### Files removed
- none

### Tests run
- Targeted run of the 9 new tests: 9 pass, 0 fail (after three fixes below)
- `npm test`: 79 tests, 74 pass, 0 fail, 5 environment-gated skips
- `npm run lint`: clean
- `npm run test:ui`: all checks pass
- Live browser verification (browser-use MCP against a temp-root harness on 127.0.0.1:17341 with a slow 2 MB fixture): queue chips render with correct presets (night paused by default); adding a job to the music queue flips the chip to "1 active"; clicking the chip pauses the queue and its running job (job → paused, chip → paused); clicking again resumes and the job completes with the chip returning to idle (a transient "1 active" reading was just the 5 s queue-refresh lag, confirmed settling to idle); zero console errors/warnings.

### Failures found and fixed this stage
- `setStopAt` rejects past times with a synchronous throw, but the test used `assert.rejects` (expects a promise) → changed to `assert.throws`.
- Queue API test created the server without `allowPrivateUrls: true`, so the loopback fixture URL was rejected by the SSRF guard (400 on POST /api/jobs) → added the option.
- Three slow-fixture tests timed out (2 KB chunks every 2 ms delivered only ~0.3 MB/s on this machine due to per-chunk fsync checkpoints) → fixtures now write 8 KB chunks and poll budgets were raised; then the two queue-pause/resume tests exposed the real engine gap (unpausing a queue left its paused jobs paused) → fixed in the engine with `_queuePaused` tracking, which also fixed the queue API test.

## Stage 13 — Main UI redesign (2026-10-31)

### Completed work
- Toolbar actions in the library header: Pause all / Resume all (existing engine endpoints, now reachable in one click) and Remove completed (new `POST /api/jobs/remove-completed` bulk endpoint) with a sticky confirm toast showing the count — finished files stay on disk, only list entries are removed.
- Sortable columns: FILE NAME / STATUS & SPEED / QUALITY / PROGRESS headings are now buttons (aria-sort + ▲/▼ indicators); default order remains newest-first until a column is chosen.
- Reworked job row into a true five-column grid matching the heading (previously rows had 3 grid children under a 5-column heading — misaligned); progress bar and size now live in the dedicated PROGRESS column, and each row shows speed + ETA while downloading, scheduled time for queued jobs, or the added date otherwise.
- Per-row context menu (⋯): Copy URL, Copy file path (completed), Retry (paused/failed), Properties — with click-outside/Escape dismissal and viewport-aware positioning.
- Properties dialog: 17 fields (URLs, status, size, mode, quality, queue, priority, speed, ETA, SHA-256, timestamps, saved path, error).
- Completion dialog: on a completed transition, a modal shows file name, size and path with Open file / Open folder / Copy path actions and a session-only "don't show again" checkbox; suppressed mode falls back to the previous completion toast so no functionality is lost. Engine list() now exposes the local `path` of each job.
- Fixes found during verification: the integration dialog had zero CSS rules (default browser dialog rendering) — added shared dialog styles used by all three dialogs; the context-menu opener click was immediately re-closing the menu via the document-level outside-click handler — now ignored for menu buttons; at narrow widths the old CSS padded rows differently from the heading — aligned via matching padding plus a transparent 3 px border-left on the heading to offset rows' accent border; column alignment verified geometrically in the browser (exact match).

### Files modified
- src/downloads.js (list() exposes `path`)
- src/server.js (POST /api/jobs/remove-completed)
- web/index.html (toolbar buttons, sortable headings, properties + completion dialogs, context menu element)
- web/app.js (sorting, toolbar handlers, context menu, properties dialog, completion dialog + suppression fallback, per-row meta line)
- web/style.css (toolbar/sort/menu/dialog styles, grid realignment incl. responsive + border fix)
- web/icons.svg (new `more` icon)
- scripts/verify-ui.cjs (7 new automated checks: sortableColumns, toolbarActions, contextMenu, propertiesDialog, completionDialog, plus row structure)
- test/advanced.test.js (2 new tests: path in listing; remove-completed keeps active jobs)

### Files added
- none (temporary live-test harness tmp-ui13-harness.mjs created and deleted after verification)

### Files removed
- none

### Tests run
- New tests: 2 pass
- `npm test`: 81 tests, 76 pass, 0 fail, 5 environment-gated skips
- `npm run lint`: clean
- `npm run test:ui`: all checks pass, including the 7 new stage-13 checks
- Live browser verification (browser-use MCP against a temp-root harness): toolbar rendered; duplicate URL+name correctly rejected (409); two jobs sorted ascending/descending by name; context menu items correct per status; properties dialog shows 17 populated fields; completion dialog appears on transition with correct title/summary, suppression checkbox closes it and the next completion falls back to the toast; Remove completed confirmed via sticky toast and cleared the list; Pause all → paused, Resume all → completed; zero console errors/warnings; heading/row columns align exactly.

## Stage 14 — Dialogs and popup ecosystem (2026-10-31)

### Completed work
- Desktop shell (src/desktop.cjs): `onOpenFile` wiring (shell.openPath); Electron `Notification` on job completion/failure detected via `onChange` status-transition diff (no notifications for jobs already finished at startup); clipboard polling every 1.5 s (Electron `clipboard.readText`, http(s) filter, dedupe) feeding `running.setClipboardCandidate`.
- Server (src/server.js): `POST /api/jobs/:id/open` (completed only, 400 otherwise, 404 unknown); `POST /api/jobs/pause-all` and `/resume-all`; `GET /api/clipboard` and `POST /api/clipboard/clear` (clear accepts optional `{url}` and only clears a matching candidate, so a newer copied link survives dismissing an older popup); rate limit raised 120→240/min because the UI legitimately polls jobs+stats every second plus clipboard checks (previously the UI rate-limited itself — real bug found by live browser test).
- Web UI (web/app.js, web/index.html, web/style.css): stacked toast manager (tone variants, auto-dismiss, close button, action buttons); job-transition detection on refresh → completion toast with Open file/Open folder and failure toast with Retry; IDM-style clipboard popup (Download / Ignore / Disable watching for the session) polled every other refresh tick (~2 s) to stay inside the rate budget; popup re-polls immediately after dismissal so a newer candidate is not dropped.
- Fix discovered during verification: composer controls (speed limit, start-at, auto-shutdown, use-python) used inline `style=` attributes blocked by the CSP (`style-src 'self'`), so they rendered unstyled — converted to classes (`.option-*`, `.download-options.advanced`) in style.css; console is now clean.

### Files modified
- src/desktop.cjs
- src/server.js
- web/app.js
- web/index.html
- web/style.css
- test/advanced.test.js (3 new tests: open endpoint incl. 404/400 paths, pause-all/resume-all incl. open-on-unfinished 400, clipboard get/set/clear incl. invalid-URL rejection)

### Files added
- PROGRESS.md (this file)

### Files removed
- tmp-ui-harness.mjs (temporary live-test harness with temp download root; deleted after verification)

### Tests run
- `npm test`: 70 tests, 65 pass, 0 fail, 5 environment-gated skips (real yt-dlp/FFmpeg fixtures)
- `npm run lint`: clean
- `npm run test:ui`: all checks pass
- Live browser verification (browser-use MCP against a harness on 127.0.0.1:17341 with a temp root): clipboard popup appears → Download adds job → completion toast with Open file/Open folder → failing fixture produces failure toast with Retry → dismissing a popup surfaces a newer clipboard candidate → Disable watching suppresses later popups → connection stays healthy past the rate-limit window → zero console errors.

### Known follow-ups for later stages
- "Disable watching" is session-only by design (no decorative persisted setting); a persisted preference belongs in the stage-17 settings panel if desired.
- Tray icon (speed tooltip, pause-all/resume-all/open-folder/quit) is scheduled in stage 17.
- Composer styling now uses classes, but the composer will be restructured in stage 13.

## Stages 10–12 (completed earlier, summarized)

- Stage 10 — audit: full repository inspection; feature inventory classified COMPLETE/PARTIALLY IMPLEMENTED/MISSING/DUPLICATED/UNUSED/SECURITY ISSUE/PERFORMANCE ISSUE in AUDIT.md. Architecture traced end-to-end; codebase found healthy (no BROKEN items); gaps are MISSING features, not defects.
- Stage 11 — cleanup: removed ~118 MB of provably unused artifacts (FFmpeg download cache, Electron scratch profile). No functional code removed.
- Stage 12 — engine repair: friendly HTTP error descriptions with per-status hints (src/transfer.js); job lifecycle timestamps, per-job speed + ETA, peak/average speed and success-rate stats; duplicate-download prevention (409 on same URL+name); SHA-256 checksum verification before publish; disk-space preflight + ENOSPC mapping; injectable `freeSpace` for tests. 5 new tests in test/downloads.test.js.

## Verification checklist (rolling)

| Area | Status |
| --- | --- |
| Segmented downloads reconstruct exact bytes | COMPLETE AND VERIFIED (tests) |
| Pause/resume with validator checks | COMPLETE AND VERIFIED (tests) |
| IDM-style in-page confirm popup (extension) | COMPLETE AND VERIFIED (tests) |
| Desktop notifications on completion/failure | IMPLEMENTED BUT NOT FULLY VERIFIED (Electron shell, not exercised in a live session) |
| Clipboard popup ecosystem | COMPLETE AND VERIFIED (live browser) |
| Toast manager (stacking, actions) | COMPLETE AND VERIFIED (live browser) |
| Checksum verification | COMPLETE AND VERIFIED (tests) |
| Disk-space preflight | COMPLETE AND VERIFIED (tests) |
| Rate limiting without self-blocking | COMPLETE AND VERIFIED (live browser) |
| Named queues, recurring scheduler, per-job schedule | COMPLETE AND VERIFIED (tests) |
| Toolbar actions, sortable columns, context menu, dialogs | COMPLETE AND VERIFIED (live browser + UI harness) |
| Checksum field + integrity verification UI | COMPLETE AND VERIFIED (live browser + tests) |
| Diagnostics panel | COMPLETE AND VERIFIED (live browser + UI harness) |
| Analytics dashboard (daily chart, categories, exports) | COMPLETE AND VERIFIED (live browser + UI harness) |
| Settings panel (instant-apply, persisted, validated) | COMPLETE AND VERIFIED (live browser + UI harness) |
| System tray (tooltip, pause/resume, quit) | IMPLEMENTED BUT NOT FULLY VERIFIED (Electron shell wiring, not exercised in a live desktop session) |
| Theme (3-way system-aware, synced to settings) | COMPLETE AND VERIFIED (live browser + UI harness) |
| Launch at login, close-to-tray, start minimized | IMPLEMENTED BUT NOT FULLY VERIFIED (requires an interactive desktop session) |
| Packaged app (installer EXE + smoke test) | COMPLETE AND VERIFIED (npm run test:packaged) |
| Documentation (README, AUDIT, PROGRESS, docs) | COMPLETE AND VERIFIED |
| Redesigned UI — header, menu bar, toolbar, sidebar, table | COMPLETE AND VERIFIED (live browser + UI harness) |
| Redesigned UI — dialogs (add/progress/completion/properties/settings/history/scheduler/queues/grabber) | COMPLETE AND VERIFIED (live browser + UI harness) |
| Redesigned UI — themes, persistence, no-overflow layouts | COMPLETE AND VERIFIED (UI harness + pixel sampling) |
| Redesigned UI — virtualization, multi-select, sorting, column state | COMPLETE AND VERIFIED (live browser + UI harness) |
| Redesigned UI — probe, grabber, scheduler, custom queues wired to backend | COMPLETE AND VERIFIED (tests + live browser) |

## Final audit stage A1 — Phase 1 inventory re-baseline (2026-11-01)

### Completed work
- Created the full source backup checkpoint `.backup-final-audit-2026-11-01/` (src, web, extension, tools, scripts, test, fixtures, assets, distribution, docs, bin, configs, docs) before any audit-driven modification.
- Re-verified the baseline: `npm test` → 85 tests, 80 pass, 0 fail, 5 environment-gated skips; ESLint clean; `npm run test:ui` → 22/22 checks pass with JSON summary.
- Refreshed AUDIT.md: header re-dated for the 2026-11-01 audit; added section 9 "Post-redesign re-baseline" reclassifying every stale §5/§7 item using the final-audit vocabulary (Fully functional / Partially functional / Broken / Missing / Implemented but inaccessible / Incorrectly integrated / Unsupported), with evidence columns and pointers to re-verify items (desktop notifications, popup DND) in later audit phases.
- Reclassified (pre-redesign → now): multi-select, sortable columns, history view, custom categories → Fully functional; floating progress popup → Fully functional as progress window; popup settings, desktop notifications → Partially functional; segment visualization, proxy, sounds, auth/custom-headers, backup/restore → Missing; FTP/torrent/Firefox/browser-wide interception → Unsupported (documented).
- Established the 14-task audit plan (A1–A14) covering all 17 phases of the final master prompt.

### Files modified
- `AUDIT.md` — header refresh + new section 9 (post-redesign re-baseline table).

### Tests run
- `npm test` → 85 tests, 80 pass, 0 fail, 5 skipped (environment-gated).
- `npm run test:ui` → 22/22 checks pass.

### Failures found and fixed this stage
- None. The re-baseline confirmed the pre-audit state is green; sections 5/7/8 of AUDIT.md were stale relative to the redesign and are now superseded by section 9.

## Final audit stage A2 — E2E download matrix (Phases 4–5, 2026-11-01)

### Completed work
- Added `test/e2e-matrix.test.js`: 20 matrix tests covering all 20 Phase-4 download scenarios against the real application stack (HTTP API → DownloadManager → transfer pool) with a controlled local fixture server and byte-exact verification of every completed file.
- Fixture server behaviors: range support on/off, redirects (1-hop + chain), 401 auth, referer guard, Content-Disposition filename, chunked unknown size, mid-stream cut, streaming pause/resume, 410/404/500/transient-500, ETag change via phase flip, 416 rejection, checksum routes, 24 MiB segmented payload.
- Coverage: 01 small, 02 large (24 MiB × 4 connections), 03 simultaneous (per-host cap peak ≤ 2 verified), 04 segment boundaries (sorted 206 ranges proven contiguous, non-overlapping, full coverage), 05 no-range fallback, 06 range detection (job.ranges flag), 07 redirects, 08 auth → documented login hint (capability unsupported), 09 referer honored/missing → 403 hint, 10 server filename, 11 unknown size, 12 interrupted connection retry, 13 pause → app restart → resume (downloads.json persisted record + .parts cleanup verified), 15 ENOSPC preflight (injected freeSpace, no partial publish), 16 conflict auto-rename `dup (2).bin` + overwriteMode replace, 17 410/404 hints, 18 persistent vs transient 500, 19 changed validator → safe restart with new content exclusively, 20 checksum pass/fail (corrupt file never published), 21 416 fails with restart hint then retry completes.
- Scenario 14 (computer restart) is documented as covered by scenario 13: the persistence + positioned-resume path is identical; an OS reboot only adds timing.

### Files added
- `test/e2e-matrix.test.js` — the 20-scenario E2E matrix.

### Tests run
- `node --test test/e2e-matrix.test.js` → 20/20 pass.
- `npm test` → 105 tests, 100 pass, 0 fail, 5 skipped (environment-gated).
- ESLint clean.

### Failures found and fixed this stage
- Initial matrix run: 3 failures, all fixture defects (the engine correctly refused them): the cut handlers answered 200 to ranged requests, tripping the engine's `Server range response changed; cannot safely resume` guard — evidence the guard works. Fixed the fixtures to cut proper 206 responses; scenario 19 redesigned to pause → flip server ETag → resume, exercising the real probe-time clearParts restart path (line 1124). Probe `bytes=0-0` responses were also excluded from the boundary-contiguity accounting.
- No application defects found: all 20 scenarios pass against the shipped engine without modification.

## Final audit stage A3 — Functional control audit (Phases 2–3, 2026-11-01)

### Completed work
- Built `scripts/verify-controls.cjs`: a 26-check execution harness that drives every interactive control in the real UI (hidden Electron window + real preload + real HTTP API + local fixture server) and asserts the resulting state — dialog open/close, API state, persistence, or bytes on disk. Phases: Add URL dialog → real segmented download with dialog-chosen category/queue → completion dialog; invalid-URL error path (dialog stays open, message shown); inline speed-limit control in the add dialog; clipboard popup accept + disable; batch add with dedup; import file (JSON); context menu (open file/open folder/copy URL/copy path); menu open-file/open-folder with real reveal/open callbacks; downloads export; view toggles (toolbar/sidebar/status bar/compact/theme); column visibility toggle; speed-limiter dialog applies and persists; settings panel (global speed limit input populated + applies + removes, python booster toggle, reset settings); scheduler form + clear does not delete + task delete; queue manager create/pause/start/limit/delete; site grabber crawl depth-1 (img2.png linked only from page2 proves depth) + select-all toggle + download with exact byte counts; progress dialog (live values, open-folder disabled until completed, remove toast); bulk toolbar actions (select-all/pause/resume/delete-all → empty state, finished files stay on disk); keyboard shortcuts Ctrl+N/Escape + window maximize/minimize through the real preload IPC; every remaining menu entry opens and closes its dialog; history search/filter/CSV export/clear + analytics JSON export.
- The harness executes ~100 UI-driven actions end to end; every check is an assertion on real behavior, not code presence.

### Files modified
- `scripts/verify-controls.cjs` — the 26-check harness (new this stage, evolved over the runs)
- `web/index.html` — renamed duplicate-ID controls: settings speed-limit input `set-speed-limit` → `set-global-limit`; add-dialog category select `add-category` → `add-category-select`
- `web/app.js` — settings speed-limit input wiring to `set-global-limit`; add-dialog category select wiring (populate + submit); cached `loadCategories()` promise awaited by `openAddDialog` and startup (kills the empty-categories race); toast dismiss fallback (`setTimeout` removal so hidden-window/reduced-motion toasts cannot linger); `api()` retries once on 429
- `src/desktop.cjs` — `pidm:window` now accepts `maximize-toggle` (the action the UI has always sent) alongside `maximize`
- `src/server.js` — API rate-limit budget 240/min → 600/min with measured-baseline rationale
- `scripts/verify-ui.cjs` — add-dialog open check now waits (async openAddDialog race)

### Tests run
- `scripts/verify-controls.cjs` → 26/26 checks pass, exit 0
- `npm run test:ui` → verify-ui (22 checks) + verify-controls (26 checks) both pass
- `npm test` → 106 tests, 101 pass, 0 fail, 5 environment-gated skips
- `npm run lint` → clean

### Failures found and fixed this stage (all real product defects, root-caused)
- **Duplicate ID `set-speed-limit` (decorative setting)**: the settings Connection-page speed-limit input was never populated and its `change` listener was bound to the Add-dialog Apply button — the settings control did nothing. Root cause: `$()` returns the first match, so both the input and the button shared one ID. Fixed by renaming the settings input to `set-global-limit`; the harness now proves the input is populated from saved settings, applies 100 KB/s to the API, and removes the limit.
- **Duplicate ID `add-category` (dead dropdown)**: `populateAddCategory` filled the sidebar create-category button while the submit handler read the button's `.value` — the dialog's category choice was always null. Fixed by renaming the select to `add-category-select`; the harness asserts a dialog-chosen `archives` category lands on the created job.
- **Add-dialog category race**: with the rename fixed, options were still empty when the dialog opened early — the startup categories fetch hadn't finished. Fixed with a cached `loadCategories()` promise awaited by `openAddDialog` and startup.
- **Maximize button dead**: the UI sent `maximize-toggle` but the main process only handled `maximize` — the titlebar maximize control silently did nothing in the real app. Fixed in `desktop.cjs` (both actions accepted); the harness maximizes/unmaximizes/minimizes through the real preload IPC.
- **API rate limiter tripped by normal use**: measured UI baseline polling is ~160 req/min (jobs+stats 1 Hz, clipboard 0.5 Hz, queues 0.2 Hz) and the audit harness — acting as a heavy user — pushed a minute over the old 240/min budget, making history/queues return "Too many requests" and the status bar show Disconnected. Fixed by raising the budget to 600/min (still bounds runaway clients at 10 req/s; no test pins the old value) and adding a one-shot 429 retry to the UI `api()` helper.
- **Toasts lingering in the DOM**: dismissal removal depended on `animationend`, which never fires in hidden windows or under reduced motion — stale toast buttons could capture later clicks (the root cause of an earlier flaky delete-all). Fixed with a 1500 ms removal fallback in `toast()`.

### Files removed
- `.cache/clip-probe.cjs`, `.cache/clip-probe-results.txt`, `.cache/clip-probe-profile` — leftovers from the prior session (stale Electron processes holding the profile lock were terminated first).

## Final audit stage A4 — Settings persistence audit (Phase 8, 2026-11-01)

### Completed work
- Traced every settings control → handler → API endpoint → engine → persistence path and built `scripts/verify-settings.cjs`: a 147-check, 13-phase harness with two real server restarts, real downloads, and on-disk verification. Phases: 21 baseline-default checks; 16 invalid-input 400 checks (engine untouched after each); defaultSegments chain (engine-level add, batch default, per-item override wins, top-level batch value); defaultQueue chain (engine add, custom queue as default, engine add lands in it); add-dialog reflection of both defaults; clipboard popup applies both defaults (fetch-capture of the real POST body + job verification); silent mode (toast instead of completion dialog); 20-setting matrix (theme, notifications, clipboard, overwrite, toast prefs, silent, compact, font size/row height, speed limit, auto-shutdown, launch-at-login, start-minimized, close-to-tray, pause window, queue limits, custom queue) → real restart → everything persisted + jobs survived + DOM theme/compact/CSS vars applied; settings dialog reflects all 16 persisted values; download-folder change via the real `pidm:pick-directory` IPC → download lands in the new folder → restart → folder + all records survive; overwrite 'replace' (one file, same path) and 'rename' (both files, new path); auto-shutdown wiring; toast auto-dismiss at the persisted duration; completion dialog appears when silent is off and closes; full settings reset (defaults restored, custom queue removed, downloadDir back to null, launch-at-login turned off) while all 14 download records and every file on disk survive → restart → all still correct; on-disk sanity of settings.json/downloads.json at the anchor root.
- Added `verify-settings.cjs` to `test:ui` (runs after verify-ui and verify-controls).

### Files modified
- `src/downloads.js` — add() now defaults to `this.defaultSegments`; queue selection honors `this.defaultQueue`; constructor stores `dataRoot`; new `settingsSnapshot()`; `setDownloadDir()` rewritten (migrates the live DB into the target folder, writes an anchor pointer at the data root, refuses while downloads are active — but only when the folder actually changes); `resetSettings()` begins with `setDownloadDir(null)` so a reset also migrates records back to the default folder
- `src/server.js` — batch endpoint no longer hardcodes 8 segments (item ?? top-level ?? engine default)
- `web/app.js` — `populateSegmentSelect()` (1–8 options, honors defaultSegments); `openAddDialog()` awaits a cached `loadSettings()`; clipboard popup sends defaultQueue; `detectTransitions()` treats first-sight-completed jobs created this page session as completions (fast downloads no longer swallow the completion toast/dialog); reset action reports errors in the settings status line
- `web/index.html` — static segments select expanded to 1–8 so prefill works for every saved default
- `scripts/verify-settings.cjs` — the new harness
- `package.json` — test:ui includes verify-settings

### Tests run
- `scripts/verify-settings.cjs` → 147/147 checks pass, exit 0
- `npm run test:ui` → verify-ui + verify-controls (26) + verify-settings (147), exit 0
- `npm test` → 106 tests, 101 pass, 0 fail, 5 environment-gated skips
- `npm run lint` → clean

### Failures found and fixed this stage (root-caused)
- **Add dialog hardcoded 4 connections** — `populateSegmentSelect` did not exist; the static select only had 1/2/4/8 and the default was ignored. Now 1–8 with the saved default selected.
- **Clipboard popup ignored the default queue** — it sent `'main'` unconditionally. Now sends `settings.defaultQueue`.
- **Batch endpoint hardcoded 8 connections** — `item.segments ?? segments ?? 8` bypassed the user's default. Now falls through to the engine default.
- **Engine ignored the default queue** — API/extension adds always landed in `main`. Now `defaultQueue` applies.
- **CRITICAL: download-folder change lost records after restart** — `setDownloadDir` saved the new folder in the moved `settings.json` but never updated the anchor copy at the data root, so the next start re-read the stale anchor and every record added after the change vanished. Fixed by copying the live DB into the target folder and writing a pointer at the data root; `resetSettings` now migrates back. Regression-covered by phases 9/12/13 (folder change + reset + restart + on-disk checks).
- **Fast downloads swallowed completion events** — a <1s localhost download completes between two 1-second polls; `detectTransitions` first saw it as 'completed' with no prior status and skipped it, so no completion toast/dialog appeared. Fixed with `pageStartedAt` gating (historical rows never replay).
- **Settings reset could fail silently with active downloads** — the reset toast action had no error handling, and the folder-migration guard fired even when the folder wasn't changing. Fixed both (guard only on real folder change; errors now surface in the settings status line).

## Final audit stage A5 — Database and state consistency (Phase 9, 2026-11-01)

### Completed work
- Phase 9 checklist covered end to end: download records, segment records, categories, queue assignments, scheduler tasks, application settings, download history, analytics; plus application restart, crash recovery, database migration, interrupted writes, duplicate records, deleted downloads, deleted categories, queue updates, settings persistence, and recovery of incomplete downloads.
- Built `scripts/verify-state.cjs` — a 61-check, 9-section pure-node engine harness (no UI) with a globally-throttled byte-exact fixture (ETag + Last-Modified so checkpoint resume is genuinely exercised): (1) restart persistence — completed/paused-mid-transfer/failed/queued records, segments, queue + category + priority fields, custom categories, queue limits, scheduler tasks, settings matrix, analytics, then resume-after-restart completes byte-exact (sha-256 vs fixture); (2) downloadDir migration — anchor pointer followed, records move, settings land in the new root; (3) crash recovery — `scripts/verify-state-crash.cjs` worker process downloads until a checkpoint is durable on disk, then `process.exit(7)` with no cleanup; the parent verifies the in-flight job returns as `paused` with its prefix intact, other records untouched, and resume completes byte-exact; (4) interrupted writes — leftover `.tmp` files ignored; corrupt downloads.json/settings.json/analytics.json each quarantined to a `.corrupt-<timestamp>` backup with the app booting clean, fresh valid files rewritten, and the original bytes preserved in the backup; (5) duplicates — active re-add blocked (409), re-add after completion allowed and auto-renamed (`dup (2).bin`), duplicate ids in the file degrade to last-record-wins without a crash; (6) deletions — record + staging parts removed while the published file is preserved on disk (removing a record never silently destroys the user's file), absent after restart; (7) category rename/delete propagate to jobs and survive restart; (8) queues — deletion blocked while referenced, succeeds after drain, pause flag and job queue assignments survive restart; (9) graceful close — downloads.json on disk holds only paused/completed/failed states, no records lost, settings.json valid.
- Verified absence, documented as a limitation (not a defect to fake): "Authentication profiles" and dedicated "browser integration settings" do not exist in this product (grep across src/ finds only HTTP status names; the browser-integration surface is the clipboard watch + token, already covered by A4). No placeholder data was used to fill that gap.

### Product defect found and fixed this stage
- **CRITICAL: corrupt state files made the app unbootable** — `init()` used raw `JSON.parse` on downloads.json/settings.json/analytics.json; any torn or corrupt file threw and the app failed to start with no recovery path. Fixed with `readHistory()` in `src/history.js`: unparseable or wrong-shape files are renamed to `<name>.corrupt-<timestamp>` (a backup, never a delete), the engine boots with defaults/empty state, and valid replacement files are written immediately while the corrupt original stays beside them. No data is silently lost and no destructive change happens without a preserved copy.

### Files modified
- `src/history.js` — new `readHistory(root, name, fallback, validate)` with quarantine-on-corruption
- `src/downloads.js` — `init()` loads all four state files through `readHistory` with shape validation (settings object, downloads/analytics arrays), tracks `recovered`, and rewrites valid settings.json + analytics.json after any quarantine; removed the now-unused `readFile` import
- `scripts/verify-state.cjs` — new 61-check harness
- `scripts/verify-state-crash.cjs` — new crash worker (real abrupt process exit mid-transfer)
- `package.json` — `test:ui` now runs verify-state first (plain node, engine-level)

### Tests run
- `node scripts/verify-state.cjs` → 61/61 checks pass, exit 0 (includes the real crash/recovery round-trip)
- `npm run test:ui` → full chain exit 0 (verify-state 61 + verify-ui + verify-controls 26 + verify-settings 147)
- `npm test` → 106 tests, 101 pass, 0 fail, 5 environment-gated skips
- `npm run lint` → clean

### Failures found and fixed this stage (root-caused)
- **verify-state first run: crash worker reported "no checkpoint reached"** — not a product bug: the fixture throttled per connection, so 4 concurrent segments delivered ~3.2 MB/s aggregate and the 2 MB download finished before the engine's first 1-second checkpoint could persist `parts[].done`. Fixed the fixture with a global token bucket (400 KB/s aggregate); the engine checkpoint behavior was confirmed correct. (Harness bug, not product.)
- **`duplicates.reAddAfterCompletion` expected two same-named records** — product correctly auto-renames the second copy to `dup (2).bin` (overwrite-rename design); harness now asserts the rename instead.
- **`close.settingsFileValid` crashed on ENOENT** — a root with zero settings changes legitimately has no settings.json; harness now performs a settings change before close. (Harness bug, not product.)
- **Corrupt-state unbootability** — the product defect above, fixed with quarantine recovery.

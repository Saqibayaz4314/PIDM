# Security and privacy

## Reporting a vulnerability

Please use the repository Security tab and private vulnerability reporting if enabled. If that option is unavailable, open a public issue asking the maintainers for a private contact channel without posting exploit details. Include the PIDM version, affected component, reproduction steps, impact, and any proposed repair.

Use synthetic or public test files. Redact authorization headers, cookies, signed URLs, API tokens, tracker credentials, personal file paths, and download history. Do not attach real profile directories.

## Local service

PIDM exposes a loopback service used by its desktop UI and browser extension. Keep it on loopback, and do not forward its port or disclose its API token. Review extension permissions and site filters before enabling interception. Only download content you are authorized to access.

## Releases

Check the version, origin and published SHA-256 before running a release installer. Known limitations and distribution notes are in [DISTRIBUTION.md](docs/DISTRIBUTION.md). An unsigned installer and an outdated bundled downloader require particular care. Security guarantees depend on the specific release tested.

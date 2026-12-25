"""
PIDM High-Speed Python Downloader

A multi-connection, segmented downloader that maximizes internet throughput
by opening parallel HTTP range requests across a file. Designed to be invoked
by the PIDM desktop app (Node.js) as a helper process for large direct file
transfers where the Python HTTP stack can sustain higher concurrency.

Features:
- Segmented range downloads (configurable connections)
- Per-host connection pooling with keep-alive
- Retry with exponential backoff and Retry-After support
- Resume via ETag / Last-Modified validators
- Progress callback for UI integration
- SHA-256 integrity verification
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from dataclasses import dataclass, field
from http.client import HTTPResponse
from typing import Callable, Optional
from urllib.parse import urlparse

import urllib.request
import urllib.error


@dataclass
class Segment:
    start: int
    end: int  # inclusive
    done: int = 0


@dataclass
class DownloadResult:
    path: str
    size: int
    sha256: str
    duration_ms: float
    requests: int = 0


class TransferError(Exception):
    def __init__(self, message: str, retryable: bool = False, retry_after: float = 0.0):
        super().__init__(message)
        self.retryable = retryable
        self.retry_after = retry_after


class PythonDownloader:
    def __init__(
        self,
        connections: int = 8,
        per_host: int = 8,
        retries: int = 3,
        backoff_ms: int = 250,
        stall_ms: int = 30000,
        chunk_size: int = 256 * 1024,
        timeout_s: int = 30,
        user_agent: str = "PIDM/0.3.0 (+python)",
    ):
        self.connections = max(1, connections)
        self.per_host = max(1, per_host)
        self.retries = max(0, retries)
        self.backoff_ms = max(0, backoff_ms)
        self.stall_ms = max(0, stall_ms)
        self.chunk_size = max(16 * 1024, chunk_size)
        self.timeout_s = max(5, timeout_s)
        self.user_agent = user_agent
        self._active = 0
        self._hosts: dict[str, int] = {}
        self._lock = __import__("threading").Lock()
        self._cond = __import__("threading").Condition(self._lock)

    # ------------------------------------------------------------------ public
    def download(
        self,
        url: str,
        output: str,
        *,
        on_progress: Optional[Callable[[int, Optional[int]], None]] = None,
        resume: bool = True,
        etag: Optional[str] = None,
        last_modified: Optional[str] = None,
        expected_sha256: Optional[str] = None,
    ) -> DownloadResult:
        import threading

        parsed = urlparse(url)
        host = parsed.hostname or ""
        total, etag, last_modified = self._probe(url, etag=etag, last_modified=last_modified)

        if total is None:
            # No range support: single stream
            return self._single_stream(url, output, on_progress=on_progress, expected_sha256=expected_sha256)

        segments = self._plan_segments(total, self.connections)
        os.makedirs(os.path.dirname(os.path.abspath(output)), exist_ok=True)

        staging = output + ".pidm-part"
        # File length alone cannot identify gaps between parallel writes.
        manifest = staging + ".json"
        identity = [hashlib.sha256(url.encode()).hexdigest(), total, etag, last_modified]
        completed = {}

        def digest(seg):
            remaining = seg.end - seg.start + 1
            h = hashlib.sha256()
            with open(staging, "rb") as fh:
                fh.seek(seg.start)
                while remaining:
                    chunk = fh.read(min(self.chunk_size, remaining))
                    if not chunk:
                        return None
                    h.update(chunk)
                    remaining -= len(chunk)
            return h.hexdigest()

        if resume and (etag or last_modified) and os.path.isfile(staging):
            try:
                with open(manifest, encoding="utf-8") as fh:
                    saved = json.load(fh)
                if isinstance(saved, dict) and saved.get("identity") == identity and isinstance(saved.get("parts"), dict):
                    for seg in segments:
                        key = f"{seg.start}-{seg.end}"
                        expected = saved["parts"].get(key)
                        if expected and digest(seg) == expected:
                            completed[key] = expected
                            seg.done = seg.end - seg.start + 1
            except (FileNotFoundError, ValueError):
                pass
        with open(staging, "r+b" if completed else "wb") as fh:
            fh.truncate(total)

        received = sum(s.done for s in segments)
        stop = threading.Event()
        first_error: Optional[BaseException] = None
        lock = threading.Lock()
        requests = 0

        def progress(n):
            nonlocal received
            with lock:
                received += n
                _tick(on_progress, received, total)

        def worker(seg: Segment) -> None:
            nonlocal requests, first_error, received
            try:
                if seg.done:
                    return
                self._download_segment(
                    url, staging, seg, host, total=total,
                    etag=etag, last_modified=last_modified,
                    on_progress=progress,
                    stop=stop,
                )
                if resume and (etag or last_modified):
                    checksum = digest(seg)
                    with lock:
                        completed[f"{seg.start}-{seg.end}"] = checksum
                        with open(manifest + ".tmp", "w", encoding="utf-8") as fh:
                            json.dump({"identity": identity, "parts": completed}, fh)
                            fh.flush()
                            os.fsync(fh.fileno())
                        os.replace(manifest + ".tmp", manifest)
            except BaseException as exc:  # noqa: BLE001
                with lock:
                    if first_error is None:
                        first_error = exc
                    stop.set()

        threads = [threading.Thread(target=worker, args=(s,), daemon=True) for s in segments]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        if first_error is not None:
            raise first_error

        # Publish
        if os.path.abspath(staging) != os.path.abspath(output):
            if os.path.exists(output):
                raise TransferError(f"File already exists: {output}", retryable=False)
            try:
                os.link(staging, output)
            except FileExistsError:
                raise TransferError(f"File already exists: {output}", retryable=False)
            except OSError:
                import shutil
                with open(staging, "rb") as source, open(output, "xb") as target:
                    shutil.copyfileobj(source, target)
            os.remove(staging)
            try:
                os.remove(manifest)
            except FileNotFoundError:
                pass
        else:
            os.replace(staging, output)

        size = os.path.getsize(output)
        sha256 = _sha256_file(output)
        if expected_sha256 and sha256 != expected_sha256.lower():
            os.remove(output)
            raise TransferError("SHA-256 mismatch", retryable=False)

        if on_progress:
            on_progress(size, total)

        return DownloadResult(path=output, size=size, sha256=sha256, duration_ms=0.0, requests=requests)

    # ----------------------------------------------------------- segment logic
    def _download_segment(
        self,
        url: str,
        staging: str,
        seg: Segment,
        host: str,
        *,
        total: int,
        etag: Optional[str],
        last_modified: Optional[str],
        on_progress: Optional[Callable[[int], None]],
        stop,
    ) -> None:
        import threading

        start = seg.start + seg.done
        end = seg.end
        if start > end:
            return

        headers = {
            "Range": f"bytes={start}-{end}",
            "Accept-Encoding": "identity",
            "User-Agent": self.user_agent,
        }
        if etag:
            headers["If-Range"] = etag
        elif last_modified:
            headers["If-Range"] = last_modified

        attempt = 0
        while True:
            self._acquire(host)
            try:
                req = urllib.request.Request(url, headers=headers, method="GET")
                with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:  # noqa: S313
                    status = resp.status
                    # A segmented request must be honoured exactly. Accepting a
                    # 200 response here can overwrite a different segment with
                    # the complete file and produce a corrupt final artifact.
                    if status != 206:
                        raise TransferError(f"HTTP {status}", retryable=True)
                    content_range = resp.headers.get("Content-Range", "")
                    expected_range = f"bytes {start}-{end}/{total}"
                    if content_range != expected_range:
                        raise TransferError("Range mismatch", retryable=True)
                    remaining = end - start + 1
                    with open(staging, "r+b") as fh:
                        fh.seek(start)
                        while True:
                            if stop.is_set():
                                raise TransferError("Cancelled", retryable=False)
                            chunk = resp.read(self.chunk_size)
                            if not chunk:
                                break
                            if len(chunk) > remaining:
                                raise TransferError("Server sent bytes outside the requested range", retryable=True)
                            fh.write(chunk)
                            remaining -= len(chunk)
                            if on_progress:
                                on_progress(len(chunk))
                    if remaining != 0:
                        raise TransferError("Incomplete range response", retryable=True)
                    return
            except TransferError:
                raise
            except urllib.error.HTTPError as exc:  # noqa: BLE001
                retry_after = _parse_retry_after(exc.headers)
                code = exc.code
                if code in (408, 429, 500, 502, 503, 504) and attempt < self.retries:
                    attempt += 1
                    delay = max(retry_after or 0, self.backoff_ms * (2 ** (attempt - 1)) / 1000.0)
                    time.sleep(min(delay, 120))
                    continue
                raise TransferError(f"HTTP {code}", retryable=False)
            except (OSError, urllib.error.URLError) as exc:  # noqa: BLE001
                if attempt < self.retries:
                    attempt += 1
                    time.sleep(self.backoff_ms * (2 ** (attempt - 1)) / 1000.0)
                    continue
                raise TransferError(str(exc), retryable=True)
            finally:
                self._release(host)

    def _single_stream(
        self,
        url: str,
        output: str,
        *,
        on_progress: Optional[Callable[[int, Optional[int]], None]],
        expected_sha256: Optional[str],
    ) -> DownloadResult:
        import threading

        req = urllib.request.Request(url, headers={"User-Agent": self.user_agent, "Accept-Encoding": "identity"})
        with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:  # noqa: S313
            total = int(resp.headers.get("Content-Length") or -1)
            os.makedirs(os.path.dirname(os.path.abspath(output)), exist_ok=True)
            tmp = output + ".pidm-part"
            received = 0
            h = hashlib.sha256()
            with open(tmp, "wb") as fh:
                while True:
                    chunk = resp.read(self.chunk_size)
                    if not chunk:
                        break
                    fh.write(chunk)
                    h.update(chunk)
                    received += len(chunk)
                    if on_progress:
                        on_progress(received, total if total > 0 else None)
                fh.flush()
                os.fsync(fh.fileno())
        if os.path.abspath(tmp) != os.path.abspath(output):
            os.replace(tmp, output)
        sha256 = h.hexdigest()
        if expected_sha256 and sha256 != expected_sha256.lower():
            os.remove(output)
            raise TransferError("SHA-256 mismatch", retryable=False)
        if on_progress:
            on_progress(received, total if total > 0 else None)
        return DownloadResult(path=output, size=received, sha256=sha256, duration_ms=0.0)

    def _probe(self, url: str, *, etag: Optional[str], last_modified: Optional[str]) -> tuple[Optional[int], Optional[str], Optional[str]]:
        headers = {"Range": "bytes=0-0", "Accept-Encoding": "identity", "User-Agent": self.user_agent}
        if etag:
            headers["If-Range"] = etag
        elif last_modified:
            headers["If-Range"] = last_modified
        try:
            req = urllib.request.Request(url, headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:  # noqa: S313
                # A 200 to a Range request means the server ignored the range
                # header; treat it as no range support so the single-stream
                # path is used instead of failing every segment with HTTP 200.
                if resp.status == 206:
                    cr = resp.headers.get("Content-Range", "")
                    if cr and "/" in cr:
                        tag = resp.headers.get("ETag")
                        if tag and tag.startswith("W/"):
                            tag = None
                        return int(cr.split("/")[-1]), tag, resp.headers.get("Last-Modified")
        except (OSError, ValueError):
            pass
        return None, None, None

    @staticmethod
    def _plan_segments(total: int, count: int) -> list[Segment]:
        size = max(1, total // count)
        segs: list[Segment] = []
        start = 0
        while start < total:
            end = min(total - 1, start + size - 1)
            segs.append(Segment(start=start, end=end))
            start = end + 1
        return segs

    # --------------------------------------------------------------- concurrency
    def _acquire(self, host: str) -> None:
        with self._cond:
            while self._active >= self.connections or self._hosts.get(host, 0) >= self.per_host:
                self._cond.wait()
            self._active += 1
            self._hosts[host] = self._hosts.get(host, 0) + 1

    def _release(self, host: str) -> None:
        with self._cond:
            self._active = max(0, self._active - 1)
            cur = self._hosts.get(host, 0)
            if cur > 1:
                self._hosts[host] = cur - 1
            else:
                self._hosts.pop(host, None)
            self._cond.notify_all()

    # --------------------------------------------------------------- utils
def _tick(on_progress, n, total):
    if on_progress:
        try:
            on_progress(n, total)
        except TypeError:
            on_progress(n)

def _parse_retry_after(headers) -> float:
    val = headers.get("Retry-After") if headers else None
    if not val:
        return 0.0
    try:
        return float(val)
    except ValueError:
        import email.utils
        ts = email.utils.parsedate_to_datetime(val)
        if ts:
            return max(0.0, (ts - __import__("datetime").datetime.now(__import__("datetime").timezone.utc)).total_seconds())
    return 0.0


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("Usage: python pidm_downloader.py <url> <output> [connections]", file=sys.stderr)
        return 2
    url = argv[1]
    output = argv[2]
    connections = int(argv[3]) if len(argv) > 3 else 8
    dl = PythonDownloader(connections=connections)

    def prog(n, total):
        if total:
            pct = n / total * 100
            print(f"\rProgress: {n:,} / {total:,} ({pct:.1f}%)", end="", file=sys.stderr)

    try:
        res = dl.download(url, output, on_progress=prog)
        print(f"\nDone: {res.path} ({res.size:,} bytes, sha256={res.sha256})")
        return 0
    except TransferError as exc:
        print(f"\nError: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

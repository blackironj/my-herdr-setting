#!/usr/bin/env python3
import json
import os
import select
import shutil
import subprocess
import sys
import time


def find_codex() -> str:
    found = shutil.which("codex")
    if found:
        return found
    for candidate in (
        os.path.expanduser("~/.local/bin/codex"),
        os.path.expanduser("~/.codex/packages/standalone/current/bin/codex"),
    ):
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    raise RuntimeError("Codex CLI was not found in WSL.")


def receive_response(proc: subprocess.Popen, target_id: int, deadline: float) -> dict:
    assert proc.stdout is not None
    fd = proc.stdout.fileno()
    buf = b""
    while time.monotonic() < deadline:
        remaining = max(0.0, deadline - time.monotonic())
        ready, _, _ = select.select([fd], [], [], remaining)
        if not ready:
            break
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            text = line.decode("utf-8", errors="replace").strip()
            if not text:
                continue
            try:
                msg = json.loads(text)
            except json.JSONDecodeError:
                continue
            if msg.get("id") == target_id:
                if msg.get("error"):
                    raise RuntimeError("Codex rejected the quota request.")
                return msg.get("result") or {}
    raise TimeoutError("Codex quota request timed out.")


def main() -> int:
    executable = find_codex()
    proc = subprocess.Popen(
        [executable, "app-server", "--listen", "stdio://"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + 15.0
    try:
        assert proc.stdin is not None
        proc.stdin.write(
            b'{"id":1,"method":"initialize","params":{"clientInfo":{"name":"herdr_agent_quota","version":"1.0.0"}}}\n'
        )
        proc.stdin.flush()
        receive_response(proc, 1, deadline)
        proc.stdin.write(b'{"method":"initialized"}\n')
        proc.stdin.write(b'{"id":2,"method":"account/rateLimits/read"}\n')
        proc.stdin.flush()
        quota = receive_response(proc, 2, deadline)

        by_id = quota.get("rateLimitsByLimitId") or {}
        bucket = by_id.get("codex") or quota.get("rateLimits") or {}
        windows = []
        for key in ("primary", "secondary"):
            window = bucket.get(key)
            if isinstance(window, dict) and window.get("usedPercent") is not None:
                windows.append(
                    {
                        "minutes": window.get("windowDurationMins"),
                        "usedPercent": window.get("usedPercent"),
                        "resetsAt": window.get("resetsAt"),
                    }
                )
        plan = bucket.get("planType") or (quota.get("rateLimits") or {}).get("planType")
        output = {
            "at": int(time.time() * 1000),
            "plan": plan,
            "windows": windows,
        }
        sys.stdout.write(json.dumps(output, separators=(",", ":")))
        return 0
    finally:
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=0.75)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())

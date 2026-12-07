#!/usr/bin/env python3
import json
import os
import sys
import time


def main() -> int:
    cache_root = os.environ.get("HERDR_WSL_QUOTA_CACHE") or os.path.expanduser(
        "~/.cache/herdr-agent-quota/claude.json"
    )
    cache_path = os.path.abspath(cache_root)
    tmp_path = f"{cache_path}.{os.getpid()}.tmp"
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            return 0
        payload = json.loads(raw)
        rate_limits = payload.get("rate_limits") or {}
        windows = []
        for period, minutes in (("five_hour", 300), ("seven_day", 10080)):
            window = rate_limits.get(period)
            if isinstance(window, dict) and window.get("used_percentage") is not None:
                windows.append(
                    {
                        "minutes": minutes,
                        "usedPercent": window["used_percentage"],
                        "resetsAt": window.get("resets_at"),
                    }
                )
        if windows:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            snapshot = {
                "at": int(time.time() * 1000),
                "windows": windows,
            }
            with open(tmp_path, "w", encoding="utf-8") as handle:
                json.dump(snapshot, handle, separators=(",", ":"))
            os.replace(tmp_path, cache_path)
    except Exception:
        pass
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
import json
import os
import sys
import time


def read_cached_windows(cache_path: str) -> list:
    try:
        with open(cache_path, encoding="utf-8") as handle:
            windows = json.load(handle).get("windows")
        return windows if isinstance(windows, list) else []
    except (OSError, ValueError, AttributeError):
        return []


# Every Claude Code session reports the limits from its own last API response, so an idle
# session repeats older numbers. Within one window usage only grows, and a later reset is a newer window.
def is_newer(incoming: dict, cached: dict) -> bool:
    incoming_reset = incoming.get("resetsAt") or 0
    cached_reset = cached.get("resetsAt") or 0
    if incoming_reset != cached_reset:
        return incoming_reset > cached_reset
    return incoming["usedPercent"] >= (cached.get("usedPercent") or 0)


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
            cached = read_cached_windows(cache_path)
            merged = []
            for minutes in (300, 10080):
                incoming = next((w for w in windows if w["minutes"] == minutes), None)
                previous = next((w for w in cached if isinstance(w, dict) and w.get("minutes") == minutes), None)
                kept = incoming if incoming and (not previous or is_newer(incoming, previous)) else previous
                if kept:
                    merged.append(kept)
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            snapshot = {
                "at": int(time.time() * 1000),
                "windows": merged,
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

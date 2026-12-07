#!/usr/bin/env python3
"""Configure WSL Claude Code statusLine and Claude/Codex lazy-restore hooks.

Zero external dependencies (Python 3 stdlib only). Idempotent and preserves
existing HUD commands and user hooks, creating timestamped backups before writes.
"""

import json
import os
import shutil
import sys
import time
from pathlib import Path

STATUSLINE_MARKER = " | { : herdr-quota-original; "
STATUSLINE_END = "; }"
REVIVE_HOOK_MARKER = "herdr-wsl-revive/revive-wsl.py"


def sh_single_quote(value: str) -> str:
    return "'" + value.replace("'", "'\"'\"'") + "'"


def read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def write_json_with_backup(path: Path, data: dict, backup_tag: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        stamp = time.strftime("%Y%m%d-%H%M%S")
        backup = Path(f"{path}.{backup_tag}-{stamp}")
        shutil.copy2(path, backup)
        print(f"    Backed up {path} to {backup}")
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def configure_statusline(settings_path: Path, collector_path: Path, *, without_hud: bool = False) -> bool:
    data = read_json(settings_path)
    status_line = data.get("statusLine") if isinstance(data.get("statusLine"), dict) else {}
    previous = str(status_line.get("command") or "")
    if previous.startswith("herdr_quota_payload="):
        idx = previous.find(STATUSLINE_MARKER)
        if idx >= 0 and previous.endswith(STATUSLINE_END):
            previous = previous[idx + len(STATUSLINE_MARKER) : -len(STATUSLINE_END)]
        else:
            previous = ""

    collector_posix = str(collector_path).replace("\\", "/")
    cmd = f'herdr_quota_payload="$(cat)"; printf \'%s\' "$herdr_quota_payload" | python3 {sh_single_quote(collector_posix)}'
    if previous and not without_hud:
        cmd += f"; printf '%s' \"$herdr_quota_payload\"{STATUSLINE_MARKER}{previous}{STATUSLINE_END}"

    if status_line.get("command") == cmd and status_line.get("type") == "command":
        print(f"    WSL {settings_path} statusLine already up to date")
        return False

    status_line.setdefault("type", "command")
    status_line["command"] = cmd
    data["statusLine"] = status_line
    write_json_with_backup(settings_path, data, "herdr-backup")
    print(f"    Updated WSL {settings_path} statusLine")
    return True


def configure_revive_hooks(path: Path, revive_script: Path, agent: str, *, use_matcher: bool) -> bool:
    data = read_json(path)
    before = json.dumps(data, sort_keys=True)
    hooks = data.get("hooks")
    if not isinstance(hooks, dict):
        hooks = {}

    revive_posix = str(revive_script).replace("\\", "/")
    cmd = f"python3 {sh_single_quote(revive_posix)} hook --agent {agent}"
    for event, timeout in (("SessionStart", 15), ("SessionEnd", 3)):
        groups = hooks.get(event)
        if not isinstance(groups, list):
            groups = []
        cleaned = []
        for group in groups:
            if not isinstance(group, dict):
                continue
            entries = [
                h
                for h in (group.get("hooks") or [])
                if isinstance(h, dict)
                and REVIVE_HOOK_MARKER not in str(h.get("command") or "").replace("\\", "/")
            ]
            if entries:
                cleaned.append({**group, "hooks": entries})
        entry: dict = {"hooks": [{"type": "command", "command": cmd, "timeout": timeout}]}
        if use_matcher:
            entry = {"matcher": "", **entry}
        cleaned.append(entry)
        hooks[event] = cleaned

    data["hooks"] = hooks
    if json.dumps(data, sort_keys=True) == before:
        print(f"    {agent} revive hooks in {path} already up to date")
        return False

    write_json_with_backup(path, data, "herdr-revive-backup")
    print(f"    Updated {agent} revive hooks in {path}")
    return True


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    without_hud = "--without-claude-hud" in args
    claude_dir = Path(os.environ.get("CLAUDE_CONFIG_DIR") or (Path.home() / ".claude"))
    codex_dir = Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex"))
    collector = Path(
        os.environ.get("HERDR_WSL_QUOTA_COLLECTOR")
        or (Path.home() / ".config" / "herdr-wsl-quota" / "claude-statusline.py")
    )
    revive_script = Path(
        os.environ.get("HERDR_WSL_REVIVE_SCRIPT")
        or (Path.home() / ".config" / "herdr-wsl-revive" / "revive-wsl.py")
    )

    configure_statusline(claude_dir / "settings.json", collector, without_hud=without_hud)
    configure_revive_hooks(claude_dir / "settings.json", revive_script, "claude", use_matcher=True)
    configure_revive_hooks(codex_dir / "hooks.json", revive_script, "codex", use_matcher=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

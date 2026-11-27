"""Resume saved agent sessions only when their space is focused.

Requires `[session] resume_agents_on_restore = false`. Herdr then restores agent
panes as shells but keeps their session references. The startup hook records
those panes, and each `workspace.focused` hook resumes the recorded panes in
the focused space once.
"""

import fcntl
import json
import os
import re
import subprocess
from pathlib import Path

HERDR = os.environ.get("HERDR_BIN_PATH", "herdr")
STATE_DIR = Path(os.environ["HERDR_PLUGIN_STATE_DIR"])
PENDING = STATE_DIR / "pending.json"
RESUME = {"claude": "claude --resume", "codex": "codex resume"}
SESSION_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]*")


def herdr(*args):
    """Run a Herdr command and return its stdout."""
    return subprocess.run([HERDR, *args], capture_output=True, text=True, check=True).stdout


def query(*args):
    return json.loads(herdr(*args))["result"]


def resume_command(pane):
    """Return the resume command for a restored agent pane, or None."""
    session = pane.get("agent_session") or {}
    value = session.get("value") or ""
    if pane.get("agent") or session.get("kind") != "id" or not SESSION_ID.fullmatch(value):
        return None
    prefix = RESUME.get(session.get("agent"))
    return f"{prefix} {value}" if prefix else None


def shell_in_foreground(pane_id):
    info = query("pane", "process-info", "--pane", pane_id)["process_info"]
    return info.get("foreground_process_group_id") == info.get("shell_pid")


def resume(workspace_id, pending):
    for pane in query("pane", "list", "--workspace", workspace_id)["panes"]:
        terminal = pane["terminal_id"]
        if terminal not in pending:
            continue
        del pending[terminal]
        command = resume_command(pane)
        if command and shell_in_foreground(pane["pane_id"]):
            herdr("pane", "run", pane["pane_id"], command)
            print(f"resumed {pane['pane_id']}: {command}")


def main():
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with open(STATE_DIR / "lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if os.environ.get("HERDR_PLUGIN_EVENT") == "startup":
            pending = {
                pane["terminal_id"]: pane["pane_id"]
                for pane in query("pane", "list")["panes"]
                if resume_command(pane)
            }
            workspaces = query("workspace", "list")["workspaces"]
            focused = next((w["workspace_id"] for w in workspaces if w.get("focused")), None)
        else:
            pending = json.loads(PENDING.read_text()) if PENDING.exists() else {}
            focused = os.environ.get("HERDR_WORKSPACE_ID")
            if not focused:
                event = json.loads(os.environ.get("HERDR_PLUGIN_EVENT_JSON") or "{}")
                focused = (event.get("data") or event).get("workspace_id")
        if focused:
            resume(focused, pending)
        PENDING.write_text(json.dumps(pending))


if __name__ == "__main__":
    main()

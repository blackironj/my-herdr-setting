"""Report each space's GitHub pull request status as the `$pr` workspace token.

The startup hook checks every space. Each `workspace.focused` hook rechecks the
focused space at most once per minute. Status labels follow Better Sidebar.
"""

import fcntl
import json
import os
import re
import subprocess
import time
from pathlib import Path

HERDR = os.environ.get("HERDR_BIN_PATH", "herdr")
STATE_DIR = Path(os.environ["HERDR_PLUGIN_STATE_DIR"])
CHECKED = STATE_DIR / "checked.json"
SOURCE = "my-setting:pr-status"
POLL_SECONDS = 60
GITHUB = re.compile(
    r"^(?:https?://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+/[\w.-]+?)(?:\.git)?/?$"
)
FAILED = {"FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"}


def run(*args, cwd=None):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=30)
    return result.stdout.strip() if result.returncode == 0 else None


def query(*args):
    return json.loads(run(HERDR, *args))["result"]


def label(pr):
    if pr["state"] == "MERGED":
        return "Merged"
    if pr["state"] == "CLOSED":
        return "Closed"
    if pr["isDraft"]:
        return "Draft"
    if pr["mergeStateStatus"] == "DIRTY":
        return "Conflicts"
    checks = pr.get("statusCheckRollup") or []
    if any(str(c.get("conclusion") or c.get("state") or c.get("status")).upper() in FAILED for c in checks):
        return "Checks failed"
    if pr["reviewDecision"] == "CHANGES_REQUESTED":
        return "Changes requested"
    if pr["mergeStateStatus"] == "CLEAN" and pr["reviewDecision"] in ("APPROVED", "", None):
        return "Ready"
    return "Open"


def pr_token(cwd):
    branch = run("git", "-C", cwd, "branch", "--show-current")
    remote = run("git", "-C", cwd, "remote", "get-url", "origin")
    repo = GITHUB.match(remote).group(1) if remote and GITHUB.match(remote) else None
    if not branch or not repo:
        return None
    out = run(
        "gh", "pr", "list", "--repo", repo, "--head", branch, "--state", "all", "--limit", "1",
        "--json", "number,state,isDraft,statusCheckRollup,reviewDecision,mergeStateStatus",
    )
    prs = json.loads(out) if out else []
    return f"{label(prs[0])} #{prs[0]['number']}" if prs else None


def refresh(workspace):
    panes = query("pane", "list", "--workspace", workspace["workspace_id"])["panes"]
    active = [p for p in panes if p["tab_id"] == workspace.get("active_tab_id")] or panes
    token = pr_token(active[0]["cwd"]) if active else None
    change = ["--token", f"pr={token}"] if token else ["--clear-token", "pr"]
    args = ["workspace", "report-metadata", workspace["workspace_id"], "--source", SOURCE, *change]
    subprocess.run([HERDR, *args], capture_output=True, check=True, timeout=30)


def main():
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    workspaces = query("workspace", "list")["workspaces"]
    if os.environ.get("HERDR_PLUGIN_EVENT") != "startup":
        focused = os.environ.get("HERDR_WORKSPACE_ID")
        workspaces = [w for w in workspaces if w["workspace_id"] == focused]
    with open(STATE_DIR / "lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        checked = json.loads(CHECKED.read_text()) if CHECKED.exists() else {}
        now = time.time()
        if os.environ.get("HERDR_PLUGIN_EVENT") != "startup":
            workspaces = [w for w in workspaces if now - checked.get(w["workspace_id"], 0) >= POLL_SECONDS]
        for workspace in workspaces:
            checked[workspace["workspace_id"]] = now
        CHECKED.write_text(json.dumps(checked))
    for workspace in workspaces:
        refresh(workspace)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""WSL lazy-restore engine for Claude Code and Codex inside herdr-core (hc).

Zero external dependencies (Python 3 stdlib only, no pwsh/fnm required).
Commands:
  revive-wsl.py hook --agent <claude|codex>
  revive-wsl.py settle <terminal> <session> <shell_pid> <agent_pid>
  revive-wsl.py list
  revive-wsl.py restore <terminal> <session> [retry]
"""

import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

VALID_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
SHELLS = {"sh", "bash", "zsh", "fish", "dash", "ksh", "mksh", "ash"}
AGENT_BINS = {
    "claude": ("claude",),
    "codex": ("codex",),
}
AGENT_APPS = {
    "claude": {"claude", "claude-code"},
    "codex": {"codex"},
}
REVIVE_KEYS = (
    "agent",
    "session",
    "cwd",
    "flags",
    "shell",
    "since",
    "at",
    "ended",
    "resumed",
    "failed",
    "auto",
)


def hc_bin() -> str:
    override = os.environ.get("REVIVE_HC")
    if override:
        return override
    found = shutil.which("hc")
    if found:
        return found
    local = Path.home() / ".local" / "bin" / "hc"
    if local.is_file():
        return str(local)
    return "hc"


def clean_hc_env(drop_terminal_id: bool = False) -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("CLAUDE_CODE_") and k != "CLAUDECODE"
    }
    if drop_terminal_id:
        env.pop("HC_TERMINAL_ID", None)
    local_bin = str(Path.home() / ".local" / "bin")
    path = env.get("PATH", "")
    if local_bin not in path.split(":"):
        env["PATH"] = f"{local_bin}:{path}" if path else local_bin
    return env


def run_hc(args: list[str], *, drop_terminal_id: bool = False, timeout: float = 15.0) -> str:
    proc = subprocess.run(
        [hc_bin(), *args],
        env=clean_hc_env(drop_terminal_id=drop_terminal_id),
        capture_output=True,
        text=True,
        timeout=timeout,
        check=True,
    )
    return proc.stdout


def claims_dir() -> Path:
    base = os.environ.get("REVIVE_WSL_CLAIMS_DIR")
    if base:
        return Path(base)
    state_home = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(state_home) / "herdr-wsl-revive" / "claims"


def claude_dir() -> Path:
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or (Path.home() / ".claude"))


def pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def list_processes() -> dict[int, dict]:
    env = {**os.environ, "LC_ALL": "C"}
    proc = subprocess.run(
        ["ps", "-A", "-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "args="],
        env=env,
        capture_output=True,
        text=True,
        timeout=10.0,
    )
    table: dict[int, dict] = {}
    for line in proc.stdout.splitlines():
        words = line.strip().split()
        if len(words) < 8:
            continue
        try:
            pid = int(words[0])
            ppid = int(words[1])
        except ValueError:
            continue
        table[pid] = {
            "pid": pid,
            "ppid": ppid,
            "since": " ".join(words[2:7]),
            "argv": words[7:],
        }
    return table


def basename_word(word: str) -> str:
    return os.path.basename(word.lstrip("-")).lower()


def detect_agent_argv(argv: list[str]) -> str | None:
    for word in argv[:3]:
        base = basename_word(word)
        for key, bins in AGENT_BINS.items():
            if base in bins:
                return key
    return None


def detect_agent_app(app: str | None) -> str | None:
    if not app:
        return None
    low = app.lower()
    for key, apps in AGENT_APPS.items():
        if low in apps:
            return key
    return None


def is_oneshot(agent: str, argv: list[str]) -> bool:
    if agent == "claude":
        return any(w in ("-p", "--print") for w in argv[1:])
    if agent == "codex":
        for w in argv[1:]:
            if w == "--":
                return False
            if w.startswith("-"):
                continue
            return w in ("exec", "e")
    return False


def descendants_of(table: dict[int, dict], root_pid: int | None) -> list[dict]:
    if not root_pid:
        return []
    children_map: dict[int, list[dict]] = {}
    for proc in table.values():
        children_map.setdefault(proc["ppid"], []).append(proc)
    out: list[dict] = []
    queue = list(children_map.get(root_pid, []))
    seen = {root_pid}
    while queue:
        node = queue.pop(0)
        if node["pid"] in seen:
            continue
        seen.add(node["pid"])
        out.append(node)
        queue.extend(children_map.get(node["pid"], []))
    return out


def hook_owned(table: dict[int, dict], start_pid: int, target_pid: int) -> tuple[bool, int | None]:
    first_agent = None
    ended = False
    pid = start_pid
    for _ in range(64):
        if pid <= 1:
            break
        proc = table.get(pid)
        if not proc:
            return False, first_agent
        is_agent = detect_agent_argv(proc["argv"]) is not None
        if is_agent and ended:
            return False, first_agent
        if is_agent and first_agent is None:
            first_agent = pid
        if not is_agent and first_agent is not None:
            ended = True
        if pid == target_pid:
            return True, first_agent
        pid = proc["ppid"]
    return False, first_agent


def _parse_int(value: object) -> int | None:
    text = str(value) if value is not None else ""
    return int(text) if text.isdigit() else None


def read_record(labels: dict | None) -> dict | None:
    if not isinstance(labels, dict):
        return None
    agent = labels.get("revive.agent")
    session = labels.get("revive.session")
    if agent not in AGENT_BINS or not session or not VALID_ID.match(str(session)):
        return None
    return {
        "agent": agent,
        "session": str(session),
        "cwd": labels.get("revive.cwd") or "",
        "shell": _parse_int(labels.get("revive.shell")),
        "since": labels.get("revive.since") or None,
        "auto": labels.get("revive.auto") != "off",
        "resumed": _parse_int(labels.get("revive.resumed")),
        "failed": _parse_int(labels.get("revive.failed")),
        "at": _parse_int(labels.get("revive.at")),
    }


def clear_labels(terminal_id: str) -> None:
    args = ["label", terminal_id, *[f"revive.{k}=" for k in REVIVE_KEYS]]
    run_hc(args)


def live_agent_from_terminal(term: dict) -> str | None:
    fg = term.get("foreground") or {}
    fg_argv = fg.get("argv") or []
    found = detect_agent_argv(fg_argv)
    if found:
        return found
    status = term.get("status")
    app = status.get("app") if isinstance(status, dict) else None
    fg_pid = fg.get("pid")
    if fg_pid and fg_pid != term.get("pid"):
        return detect_agent_app(app)
    return None


def live_agent_in_terminal(term: dict, table: dict[int, dict]) -> str | None:
    found = live_agent_from_terminal(term)
    if found:
        return found
    for proc in descendants_of(table, term.get("pid")):
        child_agent = detect_agent_argv(proc["argv"])
        if child_agent:
            return child_agent
    return None


def same_shell(rec: dict, shell_pid: int | None, shell_since: str | None) -> bool:
    if rec.get("shell") != shell_pid:
        return False
    return not rec.get("since") or not shell_since or rec["since"] == shell_since


def state_of(rec: dict, live: str | None, shell_pid: int | None, shell_since: str | None) -> str:
    if live == rec["agent"]:
        return "running"
    if rec.get("failed"):
        return "failed"
    if rec.get("shell") is not None and shell_pid is not None and not same_shell(rec, shell_pid, shell_since):
        return "lost"
    return "interrupted"


def claude_project_slug(cwd: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", cwd)


def has_transcript(rec: dict) -> bool:
    if rec["agent"] != "claude":
        return True
    projects = claude_dir() / "projects"
    if not projects.is_dir():
        return False
    target = f"{rec['session']}.jsonl"
    if rec.get("cwd"):
        if (projects / claude_project_slug(rec["cwd"]) / target).is_file():
            return True
    try:
        for child in projects.iterdir():
            if child.is_dir() and (child / target).is_file():
                return True
    except OSError:
        return False
    return False


def valid_cwd(cwd: str) -> str | None:
    if not cwd:
        return None
    try:
        real = os.path.realpath(cwd)
        st = os.stat(real)
        if not os.path.isdir(real):
            return None
        if st.st_uid != os.getuid():
            return None
        if st.st_mode & 0o002:
            return None
        return real
    except OSError:
        return None


def claim_key(entry: dict) -> str:
    raw = json.dumps(
        [entry["address"], entry["pid"], entry["shellSince"], entry["rec"]["session"]],
        separators=(",", ":"),
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def cmd_hook(agent_hint: str | None) -> int:
    try:
        raw = sys.stdin.read() if not sys.stdin.isatty() else "{}"
        payload = json.loads(raw or "{}")
    except Exception:
        return 0

    term_id = os.environ.get("HC_TERMINAL_ID")
    session = payload.get("session_id") or payload.get("conversation_id")
    event = payload.get("hook_event_name") or payload.get("hookEventName") or ""
    if not term_id or not session or not VALID_ID.match(str(session)):
        return 0

    try:
        term = json.loads(run_hc(["get", term_id, "--json"]))
    except Exception:
        return 0

    fg = term.get("foreground") or {}
    target_pid = fg.get("pid") or term.get("pid")
    if not target_pid:
        return 0
    table = list_processes()
    owned, agent_pid = hook_owned(table, os.getppid(), int(target_pid))
    if not owned:
        return 0

    rec = read_record(term.get("labels"))
    if event == "SessionStart":
        fg_argv = fg.get("argv") or term.get("argv") or []
        agent_argv = table.get(agent_pid, {}).get("argv", []) if agent_pid else []
        argv = agent_argv if detect_agent_argv(agent_argv) else fg_argv
        key = detect_agent_argv(argv) or agent_hint
        if key not in AGENT_BINS or is_oneshot(key, argv):
            return 0
        shell_pid = term.get("pid")
        shell_since = table.get(shell_pid, {}).get("since") if shell_pid else None
        cwd = payload.get("cwd") or fg.get("cwd") or term.get("cwd") or ""
        same = rec and rec["session"] == str(session)
        labels = [
            f"revive.agent={key}",
            f"revive.session={session}",
            f"revive.cwd={cwd}",
            f"revive.shell={shell_pid or ''}",
            f"revive.since={shell_since or ''}",
            f"revive.at={rec['at'] if same and rec.get('at') else int(time.time() * 1000)}",
            "revive.ended=",
            "revive.failed=",
        ]
        if not same:
            labels.append("revive.resumed=")
        run_hc(["label", term_id, *labels])
        return 0

    if event == "SessionEnd":
        if not rec or rec["session"] != str(session):
            return 0
        reason = str(payload.get("reason") or "")
        if reason in ("clear", "resume"):
            return 0
        if reason == "other":
            if rec["agent"] == "codex":
                # Detach settle check: clear only if shell outlives codex.
                subprocess.Popen(
                    [
                        sys.executable,
                        os.path.abspath(__file__),
                        "settle",
                        term_id,
                        str(session),
                        str(term.get("pid") or 0),
                        str(agent_pid or target_pid),
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
            return 0
        clear_labels(term_id)
    return 0


def cmd_settle(args: list[str]) -> int:
    if len(args) < 4:
        return 0
    term_id, session, pid_s, agent_pid_s = args[:4]
    try:
        shell_pid = int(pid_s)
        agent_pid = int(agent_pid_s)
    except ValueError:
        return 0
    delay_ms = int(os.environ.get("REVIVE_SETTLE_MS", "1500"))
    if delay_ms > 0:
        time.sleep(delay_ms / 1000.0)
    try:
        term = json.loads(run_hc(["get", term_id, "--json"]))
    except Exception:
        return 0
    if term.get("state") != "live" or term.get("pid") != shell_pid or not pid_alive(shell_pid):
        return 0
    rec = read_record(term.get("labels"))
    if not rec or rec["session"] != session:
        return 0
    table = list_processes()
    live = live_agent_in_terminal(term, table)
    fg_pid = (term.get("foreground") or {}).get("pid")
    if live != rec["agent"] or fg_pid == agent_pid:
        clear_labels(term_id)
    return 0


def get_terminal(addr: str) -> dict | None:
    try:
        return json.loads(run_hc(["get", addr, "--json"]))
    except Exception:
        return None


def list_entries_with_table() -> tuple[list[dict], dict[int, dict]]:
    raw = json.loads(run_hc(["ls", "--json"]))
    terminals = raw.get("terminals") or []
    addrs = [
        item["address"]
        for item in terminals
        if item.get("address") and item.get("state") != "exited"
    ]
    cdir = claims_dir()
    with ThreadPoolExecutor(max_workers=min(8, max(2, len(addrs) + 1))) as pool:
        proc_future = pool.submit(list_processes)
        term_futures = [pool.submit(get_terminal, addr) for addr in addrs]
        table = proc_future.result()
        fetched = [f.result() for f in term_futures]

    out: list[dict] = []
    for addr, term in zip(addrs, fetched):
        if not term or term.get("state") != "live":
            continue
        rec = read_record(term.get("labels"))
        if not rec:
            continue
        shell_pid = term.get("pid")
        shell_since = table.get(shell_pid, {}).get("since") if shell_pid else None
        live = live_agent_in_terminal(term, table)
        state = state_of(rec, live, shell_pid, shell_since)
        entry = {
            "address": addr,
            "pid": shell_pid,
            "shellSince": shell_since,
            "live": live,
            "rec": rec,
            "state": state,
        }
        if not live:
            cfile = cdir / f"{claim_key(entry)}.json"
            if cfile.is_file():
                try:
                    prev = json.loads(cfile.read_text(encoding="utf-8"))
                    if prev.get("status") == "failed":
                        entry["restoreFailure"] = prev.get("message")
                    elif prev.get("status") == "restoring" and not pid_alive(int(prev.get("owner") or 0)):
                        entry["restoreFailure"] = "Recovery was interrupted. Retry to resume this session."
                except Exception:
                    pass
        out.append(entry)
    return out, table


def list_entries() -> list[dict]:
    entries, _ = list_entries_with_table()
    return entries


def wait_for_idle_shell(
    shell_pid: int | None,
    target_agent: str,
    max_wait_s: float = 6.0,
    initial_table: dict[int, dict] | None = None,
) -> tuple[str, str | None]:
    if not shell_pid:
        return "idle", None
    deadline = time.monotonic() + max_wait_s
    table = initial_table
    while True:
        if table is None:
            table = list_processes()
        kids = descendants_of(table, shell_pid)
        table = None
        if not kids:
            return "idle", None
        for kid in kids:
            agent = detect_agent_argv(kid["argv"])
            if agent == target_agent:
                return "already-running", agent
            if agent:
                return "busy", agent
        if time.monotonic() >= deadline:
            name = basename_word(kids[0]["argv"][0]) if kids[0].get("argv") else "child process"
            return "busy", name
        time.sleep(0.2)


def acquire_lock(path: Path) -> bool:
    for _ in range(2):
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump({"owner": os.getpid()}, handle)
            return True
        except FileExistsError:
            try:
                prev = json.loads(path.read_text(encoding="utf-8"))
                if pid_alive(int(prev.get("owner") or 0)):
                    return False
                path.unlink(missing_ok=True)
            except Exception:
                return False
    return False


def confirm_startup(address: str, shell_pid: int | None, target_agent: str, session: str) -> bool:
    deadline = time.monotonic() + 35.0
    while time.monotonic() < deadline:
        time.sleep(0.25)
        term = get_terminal(address)
        if not term or term.get("state") != "live":
            continue
        fg = term.get("foreground") or {}
        running = detect_agent_argv(fg.get("argv") or [])
        if running and running != target_agent and pid_alive(fg.get("pid") or 0):
            raise RuntimeError(f"{address} is busy with {running}. Quit it first.")
        cur_rec = read_record(term.get("labels"))
        if not cur_rec or cur_rec["session"] != session:
            continue
        if live_agent_from_terminal(term) == target_agent:
            return True
        if shell_pid:
            table = list_processes()
            if live_agent_in_terminal(term, table) == target_agent:
                return True
    return False


def cmd_restore(address: str, session: str, retry: bool) -> dict:
    all_entries, initial_table = list_entries_with_table()
    entry = next((e for e in all_entries if e["address"] == address and e["rec"]["session"] == session), None)
    if not entry:
        return {"status": "skipped", "message": "Session is no longer waiting for recovery."}
    eligible = entry["state"] == "lost" and entry["rec"]["auto"]
    if not eligible and not (retry and not entry["live"]):
        return {"status": "skipped", "message": "Session is no longer waiting for recovery."}
    if any(
        other["address"] != address
        and other["live"] == entry["rec"]["agent"]
        and other["rec"]["session"] == session
        for other in all_entries
    ):
        return {"status": "failed", "message": "This conversation is already running in another terminal."}

    cdir = claims_dir()
    cdir.mkdir(parents=True, exist_ok=True)
    cfile = cdir / f"{claim_key(entry)}.json"
    if retry and cfile.is_file():
        try:
            prev = json.loads(cfile.read_text(encoding="utf-8"))
            if prev.get("status") == "failed" or (
                prev.get("status") == "restoring" and not pid_alive(int(prev.get("owner") or 0))
            ):
                cfile.unlink(missing_ok=True)
        except Exception:
            pass

    try:
        fd = os.open(str(cfile), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return {"status": "skipped", "message": "Recovery was already attempted for this terminal."}

    result = {"status": "failed", "message": "Recovery was interrupted. Retry to resume this session."}
    lock_hash = hashlib.sha256(f"{entry['rec']['agent']}:{session}".encode("utf-8")).hexdigest()
    lock_path = cdir / f"{lock_hash}.lock"
    locked = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump({"status": "restoring", "owner": os.getpid()}, handle)
        locked = acquire_lock(lock_path)
        if not locked:
            raise RuntimeError("This conversation is being recovered in another terminal.")

        rec = entry["rec"]
        if not has_transcript(rec):
            clear_labels(address)
            result = {"status": "skipped", "message": "Empty session had no transcript; cleared."}
            return result

        shell_state, detail = wait_for_idle_shell(entry["pid"], rec["agent"], initial_table=initial_table)
        if shell_state == "already-running":
            result = {"status": "restored"}
        elif shell_state == "busy":
            raise RuntimeError(f"{address} is busy with {detail}. Quit it first.")
        else:
            cwd = valid_cwd(rec["cwd"]) if rec["cwd"] else None
            if rec["cwd"] and not cwd:
                raise RuntimeError(f"Won't resume: folder {rec['cwd']} is missing or unsafe.")
            if rec["agent"] == "claude":
                resume_cmd = f"claude --resume {shlex.quote(session)}"
            else:
                resume_cmd = f"codex resume --no-daemon --enable hooks {shlex.quote(session)}"
            line = f"cd -- {shlex.quote(cwd)} && {resume_cmd}" if cwd else resume_cmd
            run_hc(
                [
                    "label",
                    address,
                    f"revive.shell={entry['pid'] or ''}",
                    f"revive.since={entry['shellSince'] or ''}",
                    f"revive.resumed={int(time.time() * 1000)}",
                    "revive.failed=",
                    "revive.ended=",
                ]
            )
            try:
                # Ending the client withdraws text hc holds back for a person's unsent draft.
                run_hc(["send", address, line], drop_terminal_id=True, timeout=10.0)
            except subprocess.TimeoutExpired:
                raise RuntimeError(f"{address} has unsent input. Send or clear it, then retry.") from None

            if confirm_startup(address, entry["pid"], rec["agent"], session):
                result = {"status": "restored"}
            else:
                result["message"] = "Agent startup could not be confirmed. Check its terminal before retrying."
    except Exception as exc:
        result = {"status": "failed", "message": str(exc)}
    finally:
        tmp = cdir / f"{cfile.name}.{os.getpid()}.tmp"
        tmp.write_text(json.dumps(result), encoding="utf-8")
        os.replace(tmp, cfile)
        if locked:
            lock_path.unlink(missing_ok=True)
    return result


def main() -> int:
    args = sys.argv[1:]
    if not args:
        sys.stderr.write("Usage: revive-wsl.py <hook|settle|list|restore>\n")
        return 2
    cmd = args[0]
    if cmd == "hook":
        hint = args[args.index("--agent") + 1] if "--agent" in args and args.index("--agent") + 1 < len(args) else None
        return cmd_hook(hint)
    if cmd == "settle":
        return cmd_settle(args[1:])
    if cmd == "list":
        sys.stdout.write(json.dumps({"entries": list_entries()}, separators=(",", ":")) + "\n")
        return 0
    if cmd == "restore":
        if len(args) < 3:
            sys.stderr.write("Usage: revive-wsl.py restore <terminal> <session> [retry]\n")
            return 2
        res = cmd_restore(args[1], args[2], len(args) >= 4 and args[3] == "retry")
        sys.stdout.write(json.dumps(res, separators=(",", ":")) + "\n")
        return 0
    sys.stderr.write(f"Unknown command: {cmd}\n")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  AGENTS,
  agentKey,
  clearArgs,
  idleWrappedShell,
  isPowerShell,
  needsHint,
  parseWinProcesses,
  promptShell,
  readRecord,
  resumeLine,
  resumedArgs,
  stateOf,
  unresumable,
} from "./vendor/lib/core.js";
import { hasTranscript, hcEnv, IS_WIN, parseProcesses, vetRecord } from "./vendor/revive.mjs";

const run = promisify(execFile);
const folder = dirname(fileURLToPath(import.meta.url));
const claims = join(folder, "../../data/lazy-restore");
const IGNORED_WIN_CHILDREN = new Set(["conhost.exe", "openconsole.exe", "csrss.exe", "cmd.exe"]);
const AGENT_HINTS = {
  claude: /\bclaude(?:\.exe)?\b/i,
  codex: /\bcodex(?:\.exe)?\b/i,
  agy: /\b(?:agy|antigravity)(?:\.exe)?\b/i,
  opencode: /\bopencode(?:\.exe)?\b/i,
};
const SUPPORTED_AGENTS = new Set(["claude", "codex", "agy", "opencode"]);
const CONFIRM_TIMEOUT_MS = 35_000;
const CONFIRM_POLL_MS = 250;
const IDLE_POLL_MS = 250;
/** `hc send` waits for a person's unsent draft and types right after it; ending the client withdraws the text. */
const SEND_HOLD_MS = 10_000;

function whichCli(bin) {
  const exts = IS_WIN ? ["", ...(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local", "bin")];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

let hcExe;
function hcBin() {
  hcExe ??= process.env.REVIVE_HC || whichCli("hc") || "hc";
  return hcExe;
}

let psExe;
function powershellBin() {
  psExe ??= process.env.REVIVE_PS || (whichCli("pwsh") ? "pwsh" : "powershell");
  return psExe;
}

function psArgs(script) {
  return [
    "-NoProfile",
    "-NonInteractive",
    "-NoLogo",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`, "utf16le").toString("base64"),
  ];
}

async function runPs(script, env = {}, timeout = 15_000) {
  const { stdout } = await run(powershellBin(), psArgs(script), {
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    timeout,
  });
  return stdout;
}

async function hc(args, env = process.env, { timeout = 10_000 } = {}) {
  const { stdout } = await run(hcBin(), args, {
    env: hcEnv(env),
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    timeout,
  });
  return stdout;
}

const getTerminal = async (address) => JSON.parse(await hc(["get", address, "--json"]));
const labelTerminal = (address, args) => (args.length ? hc(["label", address, ...args]) : null);

async function listLocalTerminals() {
  const { terminals = [] } = JSON.parse(await hc(["ls", "--json"]));
  const candidates = terminals.filter((item) => item.address && !item.address.includes("/") && item.state !== "exited");
  const details = await Promise.all(candidates.map((item) => getTerminal(item.address).catch(() => null)));
  return details.filter((term) => term && term.state === "live");
}

function ownerAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function liveAgent(term) {
  const fg = term?.foreground;
  if (!fg?.argv) return null;
  if (IS_WIN && fg.pid && fg.pid !== term.pid && !ownerAlive(fg.pid)) return null;
  return agentKey(null, fg.argv) ?? (fg.pid && !promptShell(fg.argv) ? agentKey(term.status?.app) : null);
}

function tilde(path) {
  const home = homedir();
  return path && home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

const WIN_PROCESSES_SCRIPT = `
$f = if ($env:REVIVE_PIDS) { (($env:REVIVE_PIDS -split ',') | ForEach-Object { "ProcessId=$([int]$_)" }) -join ' OR ' } else { $null }
$q = @{ ClassName = 'Win32_Process'; Property = 'ProcessId','ParentProcessId','CreationDate','CommandLine' }
if ($f) { $q.Filter = $f }
$rows = @(Get-CimInstance @q -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ p = $_.ProcessId; pp = $_.ParentProcessId; s = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }); c = $_.CommandLine }
})
ConvertTo-Json -InputObject $rows -Compress -Depth 2`;

// Single batched PowerShell call for restore: shell creation time, foreground process,
// direct child processes (ConPTY race guard), and directory ACL check.
const WIN_INSPECT_SCRIPT = `
$clauses = @()
if ($env:REVIVE_SHELL_PID) {
  $sp = [int]$env:REVIVE_SHELL_PID
  $clauses += "ProcessId=$sp"
  $clauses += "ParentProcessId=$sp"
}
if ($env:REVIVE_FG_PID) {
  $clauses += "ProcessId=$([int]$env:REVIVE_FG_PID)"
}
$procs = @()
if ($clauses.Count -gt 0) {
  $filter = $clauses -join ' OR '
  $procs = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine -ErrorAction SilentlyContinue | ForEach-Object {
    [pscustomobject]@{
      p = [int]$_.ProcessId
      pp = [int]$_.ParentProcessId
      n = [string]$_.Name
      s = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null })
      c = [string]$_.CommandLine
    }
  })
}
$aclOk = $null
if ($env:REVIVE_CWD) {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $owners = @($me, 'S-1-5-32-544', 'S-1-5-18')
  $open = @('S-1-1-0', 'S-1-5-7')
  try {
    $acl = Get-Acl -LiteralPath $env:REVIVE_CWD
    $ok = $owners -contains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      if ($r.AccessControlType -eq 'Allow' -and $open -contains $r.IdentityReference.Value -and ([int64]$r.FileSystemRights -band 0x500C0006)) { $ok = $false }
    }
    $aclOk = $ok
  } catch { $aclOk = $false }
}
ConvertTo-Json -InputObject ([pscustomobject]@{ procs = $procs; aclOk = $aclOk }) -Compress -Depth 3`;

async function queryProcesses(pids = null) {
  const list = pids ? [...new Set(pids.map(Number).filter((p) => Number.isInteger(p) && p > 0))] : null;
  if (list && !list.length) return new Map();
  if (IS_WIN) {
    try {
      const stdout = await runPs(WIN_PROCESSES_SCRIPT, { REVIVE_PIDS: list ? list.join(",") : "" });
      return parseWinProcesses(stdout);
    } catch {
      return new Map();
    }
  }
  const args = list
    ? ["-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "args=", "-p", list.join(",")]
    : ["-A", "-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "args="];
  try {
    const { stdout } = await run("ps", args, { maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } });
    return parseProcesses(stdout);
  } catch (error) {
    return parseProcesses(error?.stdout ?? "");
  }
}

async function listChildProcesses(parentPid) {
  if (!Number.isInteger(parentPid) || parentPid <= 0) return [];
  try {
    if (IS_WIN) {
      const script =
        `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" -Property ProcessId,Name,CommandLine -ErrorAction SilentlyContinue | ` +
        `ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; name = [string]$_.Name; cmd = [string]$_.CommandLine } }) | ` +
        `ConvertTo-Json -Compress -Depth 2`;
      const stdout = await runPs(script, {}, 8_000);
      const text = stdout.trim();
      if (!text) return [];
      const parsed = JSON.parse(text);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows.filter((row) => row && !IGNORED_WIN_CHILDREN.has(String(row.name || "").toLowerCase()));
    }
    const { stdout } = await run("ps", ["-o", "pid=", "-o", "comm=", "-o", "args=", "--ppid", String(parentPid)], {
      timeout: 5_000,
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/);
        return { pid: Number(parts[0]), name: parts[1] || "", cmd: parts.slice(2).join(" ") };
      });
  } catch {
    return [];
  }
}

function findChildAgent(children, preferredAgent) {
  for (const child of children) {
    const text = `${child.name || ""} ${child.cmd || ""}`;
    if (preferredAgent && AGENT_HINTS[preferredAgent]?.test(text)) return preferredAgent;
    for (const [key, pattern] of Object.entries(AGENT_HINTS)) {
      if (pattern.test(text)) return key;
    }
  }
  return null;
}

function checkChildrenState(children, targetAgent) {
  if (!children.length) return { state: "idle" };
  const agent = findChildAgent(children, targetAgent);
  if (agent === targetAgent) return { state: "already-running", agent };
  if (agent) return { state: "busy", program: agent };
  return { state: "pending", program: children[0]?.name || "child process" };
}

async function waitForIdleShell(shellPid, targetAgent, { initialChildren = null, maxWaitMs = 6_000 } = {}) {
  if (!Number.isInteger(shellPid) || shellPid <= 0) return { state: "idle" };
  if (Array.isArray(initialChildren)) {
    const first = checkChildrenState(initialChildren, targetAgent);
    if (first.state !== "pending") return first;
  }
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    if (Array.isArray(initialChildren)) {
      await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
      initialChildren = null;
    }
    const children = await listChildProcesses(shellPid);
    const verdict = checkChildrenState(children, targetAgent);
    if (verdict.state !== "pending") return verdict;
    if (Date.now() >= deadline) return { state: "busy", program: verdict.program };
    await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
  }
}

async function inspectTarget(term, rawRec) {
  const shellPid = term.pid ?? null;
  const fgPid = term.foreground?.pid && term.foreground.pid !== shellPid && ownerAlive(term.foreground.pid)
    ? term.foreground.pid
    : null;
  let realCwd = null;
  if (rawRec?.cwd) {
    try {
      realCwd = realpathSync(rawRec.cwd);
    } catch {
      realCwd = null;
    }
  }

  if (IS_WIN) {
    let parsed = null;
    for (const timeout of [15_000, 60_000]) {
      try {
        const stdout = await runPs(
          WIN_INSPECT_SCRIPT,
          {
            REVIVE_SHELL_PID: shellPid ? String(shellPid) : "",
            REVIVE_FG_PID: fgPid ? String(fgPid) : "",
            REVIVE_CWD: realCwd || "",
          },
          timeout,
        );
        parsed = JSON.parse(stdout.trim() || "{}");
        break;
      } catch {
        /* retry once with longer timeout under boot load */
      }
    }
    const rows = Array.isArray(parsed?.procs) ? parsed.procs : parsed?.procs ? [parsed.procs] : [];
    const shellRow = rows.find((row) => row.p === shellPid);
    const children = rows
      .filter((row) => row.pp === shellPid && !IGNORED_WIN_CHILDREN.has(String(row.n || "").toLowerCase()))
      .map((row) => ({ pid: row.p, name: row.n || "", cmd: row.c || "" }));
    const aclOk = parsed ? (realCwd ? parsed.aclOk === true : null) : null;
    const owners = (paths) => new Map(paths.map((p) => [p, p === realCwd ? aclOk : null]));
    const rec = vetRecord(rawRec, { win: true, owners });
    return {
      shellSince: shellRow?.s ?? null,
      children,
      rec,
    };
  }

  const [procs, children] = await Promise.all([
    shellPid ? queryProcesses([shellPid]) : Promise.resolve(new Map()),
    listChildProcesses(shellPid),
  ]);
  const rec = vetRecord(rawRec, { win: false });
  return {
    shellSince: shellPid ? procs.get(shellPid)?.since ?? null : null,
    children,
    rec,
  };
}

async function attachFailure(entry) {
  if (!entry.rec || entry.live) return;
  try {
    const previous = JSON.parse(await readFile(join(claims, claimKey(entry) + ".json"), "utf8"));
    if (previous.status === "failed") entry.restoreFailure = previous.message;
    if (previous.status === "restoring" && !ownerAlive(previous.owner)) {
      entry.restoreFailure = "Recovery was interrupted. Retry to resume this session.";
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

async function entries() {
  const terminals = await listLocalTerminals();
  const recorded = [];
  const needSincePids = [];

  for (const term of terminals) {
    const rec = readRecord(term.labels);
    if (!rec) continue;
    const live = liveAgent(term);
    if (live !== rec.agent && term.pid) needSincePids.push(term.pid);
    recorded.push({ term, rec, live });
  }

  const procs = needSincePids.length ? await queryProcesses(needSincePids) : new Map();
  const all = recorded.map(({ term, rec, live }) => {
    const shellSince = term.pid ? procs.get(term.pid)?.since ?? null : null;
    return {
      address: term.address,
      where: term.labels?.where ?? null,
      title: term.title ?? "",
      pid: term.pid ?? null,
      shellSince,
      live,
      rec,
      state: stateOf(rec, { live: live === rec.agent, pid: term.pid ?? null, since: shellSince }),
    };
  });

  await Promise.all(all.map((entry) => attachFailure(entry)));
  return all;
}

export function eligible(entry) {
  return entry?.state === "lost" && !entry.unrecorded && entry.rec?.auto && SUPPORTED_AGENTS.has(entry.rec.agent);
}

export function claimKey(entry) {
  return createHash("sha256").update(JSON.stringify([
    entry.address, entry.pid, entry.shellSince, entry.rec.session,
  ])).digest("hex");
}

export async function acquireSession(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(path, "wx");
      await file.writeFile(JSON.stringify({ owner: process.pid }));
      await file.close();
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        const previous = JSON.parse(await readFile(path, "utf8"));
        if (ownerAlive(previous.owner)) return false;
        await unlink(path);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** The agent named by a live foreground command line; unlike liveAgent, never a stale status report. */
export function foregroundAgent(term) {
  const fg = term?.foreground;
  return fg?.argv && fg.pid && ownerAlive(fg.pid) ? agentKey(null, fg.argv) : null;
}

async function sendResume(term, rec, shellSince) {
  const address = term.address;
  const fg = term.foreground;
  const fgGone = IS_WIN && Boolean(fg?.pid) && fg.pid !== term.pid && !ownerAlive(fg.pid);
  const live = fgGone ? null : liveAgent(term);
  if (live === rec.agent) return "already-running";
  if (live) throw new Error(`${address} is busy with ${AGENTS[live].name}. Quit it first.`);
  if (!fgGone && fg?.pid && term.pid && fg.pid !== term.pid) {
    if (!idleWrappedShell(await queryProcesses(), fg, term.pid)) {
      throw new Error(`${address} is busy with ${fg.argv?.[0] ?? "another program"}. Quit it first.`);
    }
  }

  const dialect = isPowerShell(fg?.argv ?? term.argv ?? []) ? "pwsh" : "posix";
  const line = resumeLine(rec, { dialect });
  if (!line) throw new Error(`Can't build a resume command for ${address}.`);

  const why = unresumable(rec);
  if (why?.folder) {
    throw new Error(`Won't resume: its folder ${tilde(why.folder)} is missing, not yours, or writable by others.`);
  }
  if (why?.needs) {
    throw new Error(`Won't resume here: it ran with ${why.needs.join(", ")}, which Revive doesn't carry. ${needsHint(rec, { dialect })}`);
  }
  if (!hasTranscript(rec)) {
    await labelTerminal(address, clearArgs());
    throw new Error("That session never got a message, so there is nothing to resume. Forgot it.");
  }

  await labelTerminal(address, resumedArgs({ pid: term.pid, since: shellSince }));
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  try {
    await hc(["send", address, line], env, { timeout: SEND_HOLD_MS });
  } catch (error) {
    if (error.killed) throw new Error(`${address} has unsent input. Send or clear it, then retry.`);
    throw error;
  }
  return "sent";
}

async function confirmStartup(address, shellPid, agent, session) {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  let tick = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
    tick += 1;
    const current = await getTerminal(address).catch(() => null);
    if (liveAgent(current) === agent && readRecord(current.labels)?.session === session) return true;
    const running = foregroundAgent(current);
    if (running && running !== agent) throw new Error(`${address} is busy with ${AGENTS[running].name}. Quit it first.`);
    // ConPTY foreground updates can lag behind process creation on Windows; check child
    // processes at ~500 ms and every ~1 s thereafter without blocking fast hc get ticks.
    if (tick === 2 || (tick > 2 && tick % 4 === 2)) {
      const spawned = findChildAgent(await listChildProcesses(shellPid), agent);
      if (spawned === agent) return true;
    }
  }
  return false;
}

async function restore(address, session, retry) {
  const terminals = await listLocalTerminals();
  const target = terminals.find((term) => term.address === address);
  const rawRec = target ? readRecord(target.labels) : null;
  if (!target || !rawRec || rawRec.session !== session) {
    return { status: "skipped", message: "Session is no longer waiting for recovery." };
  }

  for (const other of terminals) {
    if (other.address === address) continue;
    const otherRec = readRecord(other.labels);
    if (otherRec?.session === session && liveAgent(other) === rawRec.agent) {
      return { status: "failed", message: "This conversation is already running in another terminal." };
    }
  }

  const live = liveAgent(target);
  if (live === rawRec.agent) {
    return { status: "skipped", message: "Session is no longer waiting for recovery." };
  }
  const { shellSince, children, rec } = await inspectTarget(target, rawRec);
  const entry = {
    address,
    pid: target.pid ?? null,
    shellSince,
    live,
    rec,
    state: stateOf(rec, { live: live === rec.agent, pid: target.pid ?? null, since: shellSince }),
  };

  if (!eligible(entry) && !(retry && !entry.live)) {
    return { status: "skipped", message: "Session is no longer waiting for recovery." };
  }

  await mkdir(claims, { recursive: true });
  const path = join(claims, claimKey(entry) + ".json");
  if (retry) {
    try {
      const previous = JSON.parse(await readFile(path, "utf8"));
      if (previous.status === "failed" || (previous.status === "restoring" && !ownerAlive(previous.owner))) {
        await unlink(path);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  let file;
  try {
    file = await open(path, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return { status: "skipped", message: "Recovery was already attempted for this terminal." };
  }

  let result = { status: "failed", message: "Recovery was interrupted. Retry to resume this session." };
  const sessionLock = join(claims, createHash("sha256").update(entry.rec.agent + ":" + session).digest("hex") + ".lock");
  let locked = false;
  try {
    await file.writeFile(JSON.stringify({ status: "restoring", owner: process.pid }));
    await file.close();
    locked = await acquireSession(sessionLock);
    if (!locked) throw new Error("This conversation is being recovered in another terminal.");

    // Guard against ConPTY foreground lag: never type a resume command into a shell
    // that already spawned the agent or another foreground child process.
    const shellCheck = await waitForIdleShell(entry.pid, entry.rec.agent, { initialChildren: children });
    if (shellCheck.state === "already-running") {
      result = { status: "restored" };
    } else if (shellCheck.state === "busy") {
      throw new Error(`${address} is busy with ${shellCheck.program}. Quit it first.`);
    } else {
      const freshTarget = children.length ? await getTerminal(address).catch(() => target) : target;
      const outcome = await sendResume(freshTarget, entry.rec, shellSince);
      if (outcome === "already-running") {
        result = { status: "restored" };
      } else if (await confirmStartup(address, entry.pid, entry.rec.agent, session)) {
        result = { status: "restored" };
      } else {
        result.message = "Agent startup could not be confirmed. Check its terminal before retrying.";
      }
    }
  } catch (error) {
    result.message = error.stderr?.trim() || error.message;
  } finally {
    const temporary = path + "." + process.pid + ".tmp";
    await writeFile(temporary, JSON.stringify(result));
    await rename(temporary, path);
    if (locked) await unlink(sessionLock);
  }
  return result;
}

export async function main(args) {
  if (args[0] === "list") return { entries: await entries() };
  if (args[0] === "restore") return restore(args[1], args[2], args[3] === "retry");
  throw new Error("Expected list or restore.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

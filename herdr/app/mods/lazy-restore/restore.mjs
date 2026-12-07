import { execFile } from "node:child_process";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const folder = dirname(fileURLToPath(import.meta.url));
const engine = join(folder, "vendor/revive.mjs");
const claims = join(folder, "../../data/lazy-restore");
const IS_WIN = process.platform === "win32";
const IGNORED_WIN_CHILDREN = new Set(["conhost.exe", "openconsole.exe", "csrss.exe", "cmd.exe"]);
const AGENT_HINTS = {
  claude: /\bclaude(?:\.exe)?\b/i,
  codex: /\bcodex(?:\.exe)?\b/i,
  agy: /\b(?:agy|antigravity)(?:\.exe)?\b/i,
};

function ownerAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function listChildProcesses(parentPid) {
  if (!Number.isInteger(parentPid) || parentPid <= 0) return [];
  try {
    if (IS_WIN) {
      const script =
        `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" -ErrorAction SilentlyContinue | ` +
        `ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; name = [string]$_.Name; cmd = [string]$_.CommandLine } }) | ` +
        `ConvertTo-Json -Compress -Depth 2`;
      const encoded = Buffer.from(`[Console]::OutputEncoding=[Text.Encoding]::UTF8\n${script}`, "utf16le").toString("base64");
      const { stdout } = await run("pwsh", ["-NoProfile", "-NonInteractive", "-NoLogo", "-EncodedCommand", encoded], {
        windowsHide: true,
        timeout: 8_000,
      });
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

async function waitForIdleShell(shellPid, targetAgent, maxWaitMs = 6_000) {
  if (!Number.isInteger(shellPid) || shellPid <= 0) return { state: "idle" };
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const children = await listChildProcesses(shellPid);
    if (!children.length) return { state: "idle" };
    const agent = findChildAgent(children, targetAgent);
    if (agent === targetAgent) return { state: "already-running", agent };
    if (agent) return { state: "busy", program: agent };
    if (Date.now() >= deadline) return { state: "busy", program: children[0]?.name || "child process" };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function entries() {
  const result = await run(process.execPath, [engine, "list"], { timeout: 30_000 });
  const all = JSON.parse(result.stdout).entries;
  for (const entry of all) {
    if (!entry.rec || entry.live) continue;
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
  return all;
}

export function eligible(entry) {
  return entry?.state === "lost" && !entry.unrecorded && entry.rec?.auto
    && ["claude", "codex", "agy"].includes(entry.rec.agent);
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

async function restore(address, session, retry) {
  const all = await entries();
  const entry = all.find((item) => item.address === address && item.rec?.session === session);
  if (!entry || (!eligible(entry) && !(retry && !entry.live))) {
    return { status: "skipped", message: "Session is no longer waiting for recovery." };
  }
  if (all.some((other) => other.address !== address && other.live === entry.rec.agent
    && other.rec?.session === session)) {
    return { status: "failed", message: "This conversation is already running in another terminal." };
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
    const shellCheck = await waitForIdleShell(entry.pid, entry.rec.agent);
    if (shellCheck.state === "already-running") {
      result = { status: "restored" };
    } else if (shellCheck.state === "busy") {
      throw new Error(`${address} is busy with ${shellCheck.program}. Quit it first.`);
    } else {
      await run(process.execPath, [engine, "resume", address], { timeout: 100_000 });
      const deadline = Date.now() + 35_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const current = (await entries()).find((item) => item.address === address);
        if (current?.state === "running" && current.rec?.session === session) {
          result = { status: "restored" };
          break;
        }
        const spawned = findChildAgent(await listChildProcesses(entry.pid), entry.rec.agent);
        if (spawned === entry.rec.agent) {
          result = { status: "restored" };
          break;
        }
      }
      if (result.status === "failed") {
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

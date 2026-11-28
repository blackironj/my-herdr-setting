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

function ownerAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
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
    await run(process.execPath, [engine, "resume", address], { timeout: 100_000 });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const current = (await entries()).find((item) => item.address === address);
      if (current?.state === "running" && current.rec?.session === session) {
        result = { status: "restored" };
        break;
      }
    }
    if (result.status === "failed") result.message = "Agent startup could not be confirmed. Check its terminal before retrying.";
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

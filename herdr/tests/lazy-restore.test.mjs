import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import { acquireSession, claimKey, eligible } from "../app/mods/lazy-restore/restore.mjs";
import { AGENTS, stateOf } from "../app/mods/lazy-restore/vendor/lib/core.js";

const mod = new URL("../app/mods/lazy-restore/", import.meta.url);
const entry = (address, session) => ({
  address, pid: 10, shellSince: "2026-01-02", state: "lost",
  rec: { agent: "codex", session, auto: true },
});

test("two terminals cannot claim the same conversation concurrently", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr claims "));
  try {
    const path = join(scratch, "conversation.lock");
    const attempts = await Promise.all([acquireSession(path), acquireSession(path)]);
    assert.equal(attempts.filter(Boolean).length, 1);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});

test("sessions in one folder and reused PIDs have distinct recovery claims", () => {
  const first = entry("t1", "one");
  assert.notEqual(claimKey(first), claimKey(entry("t2", "two")));
  assert.notEqual(claimKey(first), claimKey({ ...first, shellSince: "2026-01-03" }));
  assert.equal(eligible(first), true);
  assert.equal(eligible({ ...first, state: "running" }), false);
  assert.equal(eligible({ ...first, state: "interrupted" }), false);
  assert.equal(eligible({ ...first, unrecorded: true }), false);
});

test("normal Codex exit settles its record and resumes retain dedicated execution", () => {
  assert.equal(AGENTS.codex.end("other"), "settle");
  const args = AGENTS.codex.resume("conversation-one", ["--no-daemon", "--model", "model-one"]);
  assert.equal(args.filter((value) => value === "--no-daemon").length, 1);
  assert.deepEqual(args.slice(-3), ["--model", "model-one", "conversation-one"]);
  assert.equal(stateOf({ shell: 10, since: "old" }, { pid: 10, since: "new" }), "lost");
});

function coordinator() {
  let active = "space-one";
  const state = {
    spaces: () => [{ active: true, id: active, tabs: [{ id: active }] }],
    panes: () => [
      { terminal: "t1", tab: "space-one" }, { terminal: "t2", tab: "space-one" },
      { terminal: "t3", tab: "space-two" },
    ],
    terminals: () => ["t1", "t2", "t3"].map((address) => ({
      address, pid: 10, labels: { "revive.session": address },
    })),
    checking: () => false, window: () => ({ visible: true }), View: class {},
  };
  const source = readFileSync(new URL("main.js", mod), "utf8")
    .replace(/^import .*;\r?\n/gm, "").replace("export default class", "class");
  const Controller = vm.runInNewContext(source + "\nLazyRestore", state);
  let task;
  const cx = { spawn: (run) => { task = run(cx); }, timer: { every() {} }, notify() {} };
  const controller = new Controller();
  return { controller, cx, wait: () => task, focus: (id) => { active = id; } };
}

test("only the selected space restores and changing spaces defers queued sessions", async () => {
  const { controller, cx, wait, focus } = coordinator();
  const restored = [];
  controller.command = async (args) => {
    if (args[0] === "list") return { entries: [entry("t3", "three"), entry("t1", "one"), entry("t2", "two")] };
    restored.push(args[1]);
    focus("space-two");
    return { status: "restored" };
  };
  controller.init({}, cx);
  await wait();
  assert.deepEqual(restored, ["t1"]);
  controller.scan(cx);
  await wait();
  assert.deepEqual(restored, ["t1", "t3"]);
});

test("running and interrupted agents are skipped while lost sessions restore sequentially", async () => {
  const { controller, cx, wait } = coordinator();
  const restored = [];
  controller.command = async (args) => {
    if (args[0] === "list") return { entries: [
      { ...entry("t1", "one"), state: "running" },
      { ...entry("t2", "two"), state: "interrupted" },
    ] };
    restored.push(args[1]);
    return { status: "restored" };
  };
  controller.init({}, cx);
  await wait();
  assert.deepEqual(restored, []);
  controller.signature = "";
  controller.command = async (args) => {
    if (args[0] === "list") return { entries: [entry("t1", "one"), entry("t2", "two")] };
    restored.push(args[1]);
    return { status: "restored" };
  };
  controller.scan(cx);
  await wait();
  assert.deepEqual(restored, ["t1", "t2"]);
  controller.signature = "";
  controller.scan(cx);
  await wait();
  assert.deepEqual(restored, ["t1", "t2"]);
});

test("hook configuration preserves existing hooks and is idempotent", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr hook test "));
  try {
    const path = join(scratch, "settings.json");
    const original = { model: "original", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo existing" }] }] } };
    writeFileSync(path, JSON.stringify(original));
    const configure = new URL("configure.mjs", mod);
    const run = () => JSON.parse(execFileSync(process.execPath, [fileURLToPath(configure), "claude", path], { encoding: "utf8" }));
    const first = run();
    writeFileSync(path, JSON.stringify(first));
    const second = run();
    assert.deepEqual(second, first);
    assert.equal(second.model, "original");
    assert.equal(second.hooks.SessionStart.length, 2);
    assert.equal(second.hooks.SessionStart[0].hooks[0].command, "echo existing");
    assert.match(second.hooks.SessionStart[1].hooks[0].command, /hook\.ps1/);

    const agyHooksPath = join(scratch, "hooks.json");
    writeFileSync(agyHooksPath, JSON.stringify({
      "user-hook": { Stop: [{ type: "command", command: "echo user" }] },
    }));
    const runAgy = () => JSON.parse(execFileSync(process.execPath, [fileURLToPath(configure), "agy", agyHooksPath], { encoding: "utf8" }));
    const agyFirst = runAgy();
    writeFileSync(agyHooksPath, JSON.stringify(agyFirst));
    const agySecond = runAgy();
    assert.deepEqual(agySecond, agyFirst);
    assert.equal(agySecond["user-hook"].Stop[0].command, "echo user");
    assert.match(agySecond.revive.SessionStart[0].command, /hook\.ps1.*-Agent agy/);
    assert.match(agySecond.revive.Stop[0].command, /hook\.ps1.*-Agent agy/);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});

test("Antigravity CLI sessions are eligible for lazy restore and resume by conversation ID", async () => {
  const agyEntry = { ...entry("t1", "conv-agy-1"), rec: { agent: "agy", session: "conv-agy-1", auto: true } };
  assert.equal(eligible(agyEntry), true);
  assert.deepEqual(AGENTS.agy.resume("conv-agy-1", ["--model", "gemini-4-neon"]), [
    "agy", "--model", "gemini-4-neon", "--conversation", "conv-agy-1",
  ]);
  const { controller, cx, wait } = coordinator();
  const restored = [];
  controller.command = async (args) => {
    if (args[0] === "list") return { entries: [agyEntry] };
    restored.push([...args]);
    return { status: "restored" };
  };
  controller.init({}, cx);
  await wait();
  assert.deepEqual(restored, [["restore", "t1", "conv-agy-1"]]);
});

test("WSL remote spaces restore lazily with machine-qualified addresses", async () => {
  const state = {
    spaces: () => [{ active: true, id: "wsl/s1", machine: "wsl", tabs: [{ id: "wsl/tab1" }] }],
    panes: () => [{ terminal: "wsl/t7", tab: "wsl/tab1" }],
    terminals: () => [{ address: "wsl/t7", pid: 42, labels: { "revive.session": "wsl-sess-1" } }],
    machines: () => [{ name: "wsl", layout: "ready" }],
    checking: () => false,
    window: () => ({ visible: true }),
    View: class {},
  };
  const source = readFileSync(new URL("main.js", mod), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export default class", "class");
  const Controller = vm.runInNewContext(source + "\nLazyRestore", state);
  let task;
  const cx = { spawn: (fn) => { task = fn(cx); }, timer: { every() {} }, notify() {} };
  const controller = new Controller();
  const calls = [];
  controller.command = async (args, machine) => {
    calls.push([machine, ...args]);
    if (args[0] === "list") {
      return {
        entries: [{
          address: "t7",
          pid: 42,
          shellSince: "Mon Jan 1 00:00:00 2026",
          state: "lost",
          rec: { agent: "claude", session: "wsl-sess-1", auto: true },
        }],
      };
    }
    return { status: "restored" };
  };
  controller.init({}, cx);
  await task;
  assert.deepEqual(calls, [
    ["wsl", "list"],
    ["wsl", "restore", "t7", "wsl-sess-1"],
  ]);
});

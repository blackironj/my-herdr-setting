import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const isWindows = process.platform === "win32";
const [installCommand, installArgs] = isWindows
  ? ["pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("../Install.ps1", import.meta.url))]]
  : ["/bin/sh", [fileURLToPath(new URL("../install.sh", import.meta.url))]];
const wslCollector = fileURLToPath(new URL("../wsl/claude-statusline.py", import.meta.url));
const wslRevive = fileURLToPath(new URL("../wsl/revive-wsl.py", import.meta.url));
const wslConfigure = fileURLToPath(new URL("../wsl/configure-wsl.py", import.meta.url));
const quotaMod = fileURLToPath(new URL("../app/mods/agent-quota/main.js", import.meta.url));
const contextBarMod = fileURLToPath(new URL("../app/mods/context-bar/main.js", import.meta.url));
const contextHelper = fileURLToPath(new URL("../app/mods/better-sidebar/views/context.js", import.meta.url));

function createNode(kind, extra = {}) {
  const node = { kind, ...extra, items: [] };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "child") {
        return (value) => {
          target.items.push(value);
          return proxy;
        };
      }
      if (prop === "children") {
        return (values) => {
          target.items.push(...values);
          return proxy;
        };
      }
      if (prop === "when") {
        return (cond, fn) => (cond ? fn(proxy) : proxy);
      }
      if (prop === "id") {
        return (value) => {
          target.id = value;
          return proxy;
        };
      }
      return () => proxy;
    },
  });
  return proxy;
}

function collectText(node, out = []) {
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (!node || typeof node !== "object") return out;
  for (const child of node.items ?? []) collectText(child, out);
  return out;
}

test("AgentQuota renders N contexts, migrates legacy indiv/work keys, and toggles providers", () => {
  const contexts = {
    allLabel: "All",
    items: [
      { id: "local", label: "Local", sub: "Win", machine: null, color: "#60a5fa" },
      { id: "wsl", label: "Work", sub: "WSL", machine: "wsl", color: "#e3814f" },
      { id: "vps", label: "Lab", sub: "VPS", machine: "vps", color: "#22a99a" },
    ],
  };
  let sharedState = {
    "sidebar.collapsed": false,
    "my.context": "wsl",
    "my.contexts": contexts,
  };
  let activeSpaces = [{ id: "s1", machine: null, active: true }];
  const store = new Map([["agent-quota.providers", JSON.stringify({ indiv: ["claude"], work: ["codex", "claude"] })]]);
  const source = readFileSync(quotaMod, "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export default class", "class");
  const env = {
    View: class {},
    div: () => createNode("div"),
    image: (src) => createNode("image", { src }),
    h_flex: () => createNode("h_flex"),
    v_flex: () => createNode("v_flex"),
    appHome: () => "/tmp/herdr",
    checking: () => true,
    exec: async () => ({ stdout: "{}" }),
    home: () => "/tmp",
    machines: () => [
      { name: "wsl", layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    spaces: () => activeSpaces,
    readTextFile: async () => "",
    shared: (key) => sharedState[key] ?? null,
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
    theme: () => ({
      chrome: "#111", border: "#222", surface: "#333", raised: "#444", hover: "#555", selected: "#333",
      foreground: "#fff", muted: "#999", dim: "#777", accent: "#09f", ansi11: "#fa0", ansi9: "#f33",
    }),
  };

  const AgentQuota = vm.runInNewContext(source + "\nAgentQuota", env);
  const view = new AgentQuota();
  view.init({}, { timer: { every() {} }, spawn() {} });

  // Legacy indiv/work keys were migrated in localStorage to local/wsl.
  const migrated = JSON.parse(store.get("agent-quota.providers"));
  assert.deepEqual(migrated, { local: ["claude"], wsl: ["codex", "claude"] });

  const future = Math.floor(Date.now() / 1000) + 7200;
  view.codex = { plan: "plus", windows: [{ minutes: 300, usedPercent: 10, resetsAt: future }] };
  view.claude = { windows: [{ minutes: 300, usedPercent: 20, resetsAt: future }] };
  view.antigravity = { plan: "Pro", windows: [{ minutes: 300, usedPercent: 30, resetsAt: future }] };
  view.remoteCodex = {
    wsl: { plan: "team", windows: [{ minutes: 300, usedPercent: 45, resetsAt: future }] },
  };
  view.remoteClaude = {
    wsl: { windows: [{ minutes: 300, usedPercent: 65, resetsAt: future }] },
    vps: { windows: [{ minutes: 300, usedPercent: 80, resetsAt: future }] },
  };
  view.remoteClaudePlan = { wsl: "Max", vps: "Pro" };

  // Reset to defaults restores wsl -> ["claude"] and local -> ["codex", "claude", "antigravity", "opencode"].
  view.resetProviders({ notify() {} });
  const wslTree = view.render();
  assert.deepEqual(wslTree.items.map((item) => item.id), ["quota-env-header", "Claude"]);
  const wslText = collectText(wslTree);
  assert.ok(wslText.includes("Work · WSL"));
  assert.ok(wslText.includes("65%"));
  assert.ok(!wslText.includes("Antigravity"));

  // Expanding Claude in the WSL context shows its plan badge; collapsing restores the row list.
  view.toggleExpanded(contexts.items[1], "claude", { notify() {} });
  assert.ok(collectText(view.render()).includes("Max"));
  view.toggleExpanded(contexts.items[1], "claude", { notify() {} });

  // Toggle Codex on for WSL context; it is appended after the existing Claude entry.
  view.toggleProvider(contexts.items[1], "codex", { notify() {} });
  const wslBothTree = view.render();
  assert.deepEqual(wslBothTree.items.map((item) => item.id), ["quota-env-header", "Claude", "Codex"]);
  assert.ok(collectText(wslBothTree).includes("45%"));

  // Local context renders all 4 local providers as collapsed rows in stored order.
  sharedState["my.context"] = "local";
  const localTree = view.render();
  assert.deepEqual(
    localTree.items.map((item) => item.id),
    ["quota-env-header", "Codex", "Claude", "Antigravity", "OpenCode"],
  );
  assert.ok(collectText(localTree).includes("Local · Win"));

  // Reordering persists in localStorage per context and updates the rendered row order.
  view.moveProviderTo(contexts.items[0], 3, 2, { notify() {} });
  assert.deepEqual(
    view.render().items.map((item) => item.id),
    ["quota-env-header", "Codex", "Claude", "OpenCode", "Antigravity"],
  );
  assert.deepEqual(JSON.parse(store.get("agent-quota.providers")).local, ["codex", "claude", "opencode", "antigravity"]);

  // Third remote context ("vps") renders independently.
  sharedState["my.context"] = "vps";
  const vpsText = collectText(view.render());
  assert.ok(vpsText.includes("Lab · VPS"));
  assert.ok(vpsText.includes("80%"));

  // ALL mode follows active space machine.
  sharedState["my.context"] = "all";
  activeSpaces = [{ id: "wsl/s2", machine: "wsl", active: true }];
  assert.ok(collectText(view.render()).includes("Work · WSL"));
});

test("ContextBar hides itself on single-machine setups and activates dynamically for remote machines", () => {
  let machineList = [];
  const sharedState = {};
  const resized = [];
  const store = new Map();
  const source = readFileSync(contextBarMod, "utf8")
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace("export default class", "class");
  const env = {
    View: class {},
    Input: { new: () => createNode("Input") },
    InputState: { new: () => ({ on() {}, focus() {}, set_selected_range() {}, value: () => "" }) },
    div: () => createNode("div"),
    h_flex: () => createNode("h_flex"),
    v_flex: () => createNode("v_flex"),
    agents: () => [],
    appHome: () => "/tmp/herdr",
    checking: () => false,
    closeOverlay: () => {},
    exec: async () => ({ stdout: "" }),
    hc: async () => ({ stdout: "{}" }),
    layout: () => ({ id: "sidebar", size: { px: 280 } }),
    machines: () => machineList,
    nextCommand: () => new Promise(() => {}),
    openOverlay: () => {},
    props: () => ({}),
    readTextFile: async () => "",
    run: (name, args) => { if (name === "layout.resize") resized.push(args); },
    setShared: (k, v) => { sharedState[k] = v; },
    setWindowTitle: () => {},
    shared: (k) => sharedState[k] ?? null,
    spaces: () => [],
    terminals: () => [],
    window: () => ({ platform: "windows" }),
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
    theme: () => ({
      chrome: "#111", border: "#222", surface: "#333", raised: "#444", hover: "#555", selected: "#333",
      foreground: "#fff", muted: "#999", dim: "#777", accent: "#09f", blocked: "#f33", done: "#0c6",
    }),
  };

  const ContextBar = vm.runInNewContext(source + "\nContextBar", env);
  const bar = new ContextBar();
  bar.init({}, { spawn() {}, timer: { every() {} }, notify() {} });

  // Single-machine setup: inert (my.contexts = null, bar stays hidden at 0px).
  bar.publishContexts();
  assert.equal(sharedState["my.contexts"], null);
  const hiddenTree = bar.render();
  assert.equal(hiddenTree.id, "context-bar-hidden");
  assert.deepEqual(resized, []);

  // Once a remote machine connects: publishes Local + machine and resizes to 36px.
  machineList = [{ name: "wsl", layout: "ready" }];
  bar.publishContexts();
  assert.deepEqual(Array.from(sharedState["my.contexts"].items, (i) => i.id), ["local", "wsl"]);
  const visibleTree = bar.render();
  assert.equal(visibleTree.id, "context-bar-root");
  assert.deepEqual(JSON.parse(JSON.stringify(resized)), [{ id: "context-bar", px: 36 }]);
});

test("better-sidebar context helper supports N contexts and stays inert without published contexts", () => {
  const source = readFileSync(contextHelper, "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replaceAll("export ", "");
  let ctx = null;
  let contexts = null;
  const env = {
    run: () => null,
    setShared: (_k, v) => { ctx = v; },
    shared: (k) => (k === "my.context" ? ctx : k === "my.contexts" ? contexts : null),
    localStorage: { setItem() {} },
  };
  const api = vm.runInNewContext(
    source + "\n({ hasSplitContext, activeContextId, matchesContext, contextForMachine, agentMachineOf })",
    env,
  );
  assert.equal(api.hasSplitContext(), false);
  assert.equal(api.activeContextId(), "all");

  contexts = {
    allLabel: "All",
    items: [
      { id: "local", label: "Local", sub: "Win", machine: null, color: "#60a5fa" },
      { id: "wsl", label: "wsl", sub: "WSL", machine: "wsl", color: "#e3814f" },
      { id: "vps", label: "Lab", sub: "VPS", machine: "vps", color: "#22a99a" },
    ],
  };
  ctx = "vps";
  assert.equal(api.hasSplitContext(), true);
  assert.equal(api.activeContextId(), "vps");
  assert.equal(api.matchesContext(null, "vps"), false);
  assert.equal(api.matchesContext("wsl", "vps"), false);
  assert.equal(api.matchesContext("vps", "vps"), true);
  assert.equal(api.matchesContext("wsl", "all"), true);
  assert.equal(api.contextForMachine("vps").label, "Lab");
  assert.equal(api.contextForMachine(null).label, "Local");
  assert.equal(api.agentMachineOf({ space: "s1", address: "vps/t1" }, new Map()), "vps");
  assert.equal(api.agentMachineOf({ space: "s1", address: "t1" }, new Map()), null);
});

test("installer installs the universal Desktop setup idempotently", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr universal test "));
  try {
    const appHome = join(scratch, "herdr app home");
    const env = {
      ...process.env,
      HERDR_APP_HOME: appHome,
      CLAUDE_CONFIG_DIR: join(scratch, "claude"),
      CODEX_HOME: join(scratch, "codex"),
      ANTIGRAVITY_CONFIG_DIR: join(scratch, "agy"),
      ANTIGRAVITY_HOOKS_DIR: join(scratch, "agy-hooks"),
      OPENCODE_CONFIG_DIR: join(scratch, "opencode"),
    };

    execFileSync(installCommand, installArgs, {
      cwd: repoRoot,
      env,
      encoding: "utf8",
    });

    assert.equal(existsSync(join(appHome, "mods/context-bar/main.js")), true);
    assert.equal(existsSync(join(appHome, "mods/context-status/main.js")), true);
    assert.equal(existsSync(join(appHome, "mods/my-toast/main.js")), true);
    assert.equal(existsSync(join(appHome, "mods/my-toast/toast.ps1")), isWindows);
    const layout = JSON.parse(readFileSync(join(appHome, "layouts/my-main.json"), "utf8"));
    assert.equal(layout.toast, "my-toast");
    const sidebar = layout.children.find((n) => n.id === "sidebar");
    const quotaIdx = sidebar.children.findIndex((n) => n.id === "agent-quota");
    const footerIdx = sidebar.children.findIndex((n) => n.id === "sidebar-footer");
    assert.equal(quotaIdx + 1, footerIdx);
    const ctxBar = sidebar.children.find((n) => n.id === "context-bar");
    assert.equal(ctxBar.size.px, 0);
    const work = layout.children.find((n) => n.id === "work");
    assert.equal(work.children.some((n) => n.id === "status" && n.content?.mod === "context-status"), true);
    const keys = JSON.parse(readFileSync(join(appHome, "keys.json"), "utf8"));
    assert.equal(keys.global["alt-w"], "context-bar.cycle");
    assert.equal(keys.global["ctrl-+"], "app.zoom_in");

    // Second install must be idempotent (no backups created for unchanged files).
    const backupsBefore = existsSync(join(appHome, "backups"))
      ? readdirSync(join(appHome, "backups")).length
      : 0;
    execFileSync(installCommand, installArgs, {
      cwd: repoRoot,
      env,
      encoding: "utf8",
    });
    const backupsAfter = existsSync(join(appHome, "backups"))
      ? readdirSync(join(appHome, "backups")).length
      : 0;
    assert.equal(backupsAfter, backupsBefore);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("WSL claude-statusline.py collects 5h and weekly windows and ignores empty payloads", (t) => {
  let pythonBin = null;
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      pythonBin = candidate;
      break;
    } catch {}
  }
  if (!pythonBin) {
    t.skip("python not available on host PATH");
    return;
  }

  const scratch = mkdtempSync(join(tmpdir(), "herdr-wsl-claude-"));
  const cachePath = join(scratch, "claude.json");
  try {
    const payload = {
      rate_limits: {
        five_hour: { used_percentage: 37.5, resets_at: 1800000000 },
        seven_day: { used_percentage: 62, resets_at: 1800500000 },
      },
    };
    execFileSync(pythonBin, [wslCollector], {
      input: JSON.stringify(payload),
      env: { ...process.env, HERDR_WSL_QUOTA_CACHE: cachePath },
      encoding: "utf8",
    });
    const first = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(first.windows.length, 2);
    assert.deepEqual(first.windows[0], { minutes: 300, usedPercent: 37.5, resetsAt: 1800000000 });
    assert.deepEqual(first.windows[1], { minutes: 10080, usedPercent: 62, resetsAt: 1800500000 });

    execFileSync(pythonBin, [wslCollector], {
      input: JSON.stringify({ model: { id: "claude" } }),
      env: { ...process.env, HERDR_WSL_QUOTA_CACHE: cachePath },
      encoding: "utf8",
    });
    const preserved = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.deepEqual(preserved.windows, first.windows);

    execFileSync(pythonBin, [wslCollector], {
      input: JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 41, resets_at: 1800018000 },
          seven_day: { used_percentage: 0, resets_at: 1800500000 },
        },
      }),
      env: { ...process.env, HERDR_WSL_QUOTA_CACHE: cachePath },
      encoding: "utf8",
    });
    const merged = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.deepEqual(merged.windows, [
      { minutes: 300, usedPercent: 41, resetsAt: 1800018000 },
      { minutes: 10080, usedPercent: 62, resetsAt: 1800500000 },
    ]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("WSL revive-wsl.py classifies states and guards against typing into running agents", (t) => {
  let pythonBin = null;
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      pythonBin = candidate;
      break;
    } catch {}
  }
  if (!pythonBin) {
    t.skip("python not available on host PATH");
    return;
  }

  const checkScript = `
import importlib.util
spec = importlib.util.spec_from_file_location("revive_wsl", ${JSON.stringify(wslRevive)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

rec = mod.read_record({
  "revive.agent": "claude",
  "revive.session": "abc-123",
  "revive.cwd": "/home/dev/app",
  "revive.shell": "100",
  "revive.since": "Mon Jan 1 00:00:00 2026",
  "revive.auto": "on",
})
assert rec["agent"] == "claude"
assert mod.state_of(rec, "claude", 200, "Tue Jan 2 00:00:00 2026") == "running"
assert mod.state_of(rec, None, 200, "Tue Jan 2 00:00:00 2026") == "lost"
assert mod.state_of(rec, None, 100, "Tue Jan 2 00:00:00 2026") == "lost"
assert mod.state_of(rec, None, 100, "Mon Jan 1 00:00:00 2026") == "interrupted"
failed_rec = {**rec, "failed": 1700000000000}
assert mod.state_of(failed_rec, None, 200, "Tue Jan 2 00:00:00 2026") == "failed"

table = {
  200: {"pid": 200, "ppid": 1, "since": "Tue Jan 2 00:00:00 2026", "argv": ["-zsh"]},
  201: {"pid": 201, "ppid": 200, "since": "Tue Jan 2 00:00:01 2026", "argv": ["/home/dev/.local/bin/claude", "--resume", "abc-123"]},
}
term = {"pid": 200, "foreground": {"pid": 200, "argv": ["-zsh"]}}
assert mod.live_agent_in_terminal(term, table) == "claude"
assert mod.is_oneshot("claude", ["claude", "-p", "hello"]) is True
assert mod.is_oneshot("claude", ["claude", "--resume", "abc-123"]) is False
print("REVIVE_WSL_OK")
`;
  const out = execFileSync(pythonBin, ["-c", checkScript], { encoding: "utf8" });
  assert.match(out, /REVIVE_WSL_OK/);
});

test("WSL configure-wsl.py patches statusLine and Claude/Codex hooks idempotently", (t) => {
  let pythonBin = null;
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      pythonBin = candidate;
      break;
    } catch {}
  }
  if (!pythonBin) {
    t.skip("python not available on host PATH");
    return;
  }
  const scratch = mkdtempSync(join(tmpdir(), "herdr-wsl-cfg-"));
  const claudeDir = join(scratch, "claude");
  const codexDir = join(scratch, "codex");
  try {
    const env = {
      ...process.env,
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: codexDir,
      HERDR_WSL_QUOTA_COLLECTOR: "/home/dev/.config/herdr-wsl-quota/claude-statusline.py",
      HERDR_WSL_REVIVE_SCRIPT: "/home/dev/.config/herdr-wsl-revive/revive-wsl.py",
    };
    execFileSync(pythonBin, [wslConfigure], { env, encoding: "utf8" });
    const claudeFirst = readFileSync(join(claudeDir, "settings.json"), "utf8");
    const codexFirst = readFileSync(join(codexDir, "hooks.json"), "utf8");
    const claudeJson = JSON.parse(claudeFirst);
    const codexJson = JSON.parse(codexFirst);
    assert.match(claudeJson.statusLine.command, /claude-statusline\.py/);
    assert.match(claudeJson.hooks.SessionStart[0].hooks[0].command, /revive-wsl\.py.*--agent claude/);
    assert.match(codexJson.hooks.SessionStart[0].hooks[0].command, /revive-wsl\.py.*--agent codex/);

    execFileSync(pythonBin, [wslConfigure], { env, encoding: "utf8" });
    assert.equal(readFileSync(join(claudeDir, "settings.json"), "utf8"), claudeFirst);
    assert.equal(readFileSync(join(codexDir, "hooks.json"), "utf8"), codexFirst);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

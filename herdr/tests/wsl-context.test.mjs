import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const installScript = fileURLToPath(new URL("../Install.ps1", import.meta.url));
const wslCollector = fileURLToPath(
  new URL("../profiles/windows-wsl/wsl/claude-statusline.py", import.meta.url),
);
const quotaMod = fileURLToPath(new URL("../app/mods/agent-quota/main.js", import.meta.url));
const contextHelper = fileURLToPath(
  new URL("../app/mods/better-sidebar/views/context.js", import.meta.url),
);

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

test("AgentQuota renders INDIV (3 providers) and WORK WSL (Codex + Claude) separately by context", () => {
  let sharedState = {
    "sidebar.collapsed": false,
    "my.context": "work",
    "my.wsl": { machine: "wsl", distro: "Ubuntu", wslHome: "/home/dev" },
  };
  let activeSpaces = [{ id: "s1", machine: null, active: true }];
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
    machines: () => [{ name: "wsl", layout: "ready" }],
    spaces: () => activeSpaces,
    readTextFile: async () => "",
    shared: (key) => sharedState[key] ?? null,
    theme: () => ({
      chrome: "#111", border: "#222", surface: "#333", raised: "#444", hover: "#555",
      foreground: "#fff", muted: "#999", accent: "#09f", ansi11: "#fa0", ansi9: "#f33",
    }),
  };

  const AgentQuota = vm.runInNewContext(source + "\nAgentQuota", env);
  const view = new AgentQuota();
  view.init({}, { timer: { every() {} }, spawn() {} });

  const future = Math.floor(Date.now() / 1000) + 7200;
  view.codex = { plan: "plus", windows: [{ minutes: 300, usedPercent: 10, resetsAt: future }] };
  view.claude = { windows: [{ minutes: 300, usedPercent: 20, resetsAt: future }] };
  view.antigravity = { plan: "Pro", windows: [{ minutes: 300, usedPercent: 30, resetsAt: future }] };
  view.wslCodex = { plan: "team", windows: [{ minutes: 300, usedPercent: 45, resetsAt: future }] };
  view.wslClaude = { windows: [{ minutes: 300, usedPercent: 65, resetsAt: future }] };
  view.wslClaudePlan = "Max";

  // WORK mode defaults to Claude only (matching mod.json settings.providers.work).
  const workTree = view.render();
  assert.deepEqual(
    workTree.items.map((item) => item.id),
    ["quota-env-header", "Claude"],
  );
  const workText = collectText(workTree);
  assert.ok(workText.includes("Work · WSL"));
  assert.ok(workText.includes("65%"));
  assert.ok(workText.includes("Max"));
  assert.ok(!workText.includes("Antigravity"));

  // Enabling Codex in work providers via UI toggle renders both Codex and Claude and persists.
  const store = new Map();
  env.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  view.toggleProvider("work", "codex", { notify() {} });
  const workBothTree = view.render();
  assert.deepEqual(
    workBothTree.items.map((item) => item.id),
    ["quota-env-header", "Codex", "Claude"],
  );
  assert.ok(collectText(workBothTree).includes("45%"));
  assert.equal(view.hasCustomProviders, true);
  view.resetProviders({ notify() {} });
  assert.deepEqual([...view.providers.work], ["claude"]);
  assert.equal(view.hasCustomProviders, false);

  // INDIV mode: header + Windows Codex + Claude + Antigravity.
  sharedState["my.context"] = "indiv";
  const indivTree = view.render();
  assert.deepEqual(
    indivTree.items.map((item) => item.id),
    ["quota-env-header", "Codex", "Claude", "Antigravity"],
  );
  const indivText = collectText(indivTree);
  assert.ok(indivText.includes("Indiv · Win"));
  assert.ok(indivText.includes("10%"));
  assert.ok(indivText.includes("20%"));
  assert.ok(indivText.includes("30%"));

  // Customizing indiv providers hides disabled cards.
  view.providers.indiv = ["claude"];
  assert.deepEqual(
    view.render().items.map((item) => item.id),
    ["quota-env-header", "Claude"],
  );

  // ALL mode follows active space machine.
  sharedState["my.context"] = "all";
  activeSpaces = [{ id: "wsl/s2", machine: "wsl", active: true }];
  const allWorkTree = view.render();
  assert.ok(collectText(allWorkTree).includes("Work · WSL"));
});

test("better-sidebar context helper separates local Indiv from remote Work and stays inert without split", () => {
  const source = readFileSync(contextHelper, "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replaceAll("export ", "");
  let ctx = null;
  let wsl = null;
  const env = {
    run: () => null,
    setShared: (_k, v) => { ctx = v; },
    shared: (k) => (k === "my.context" ? ctx : k === "my.wsl" ? wsl : null),
    localStorage: { setItem() {} },
  };
  const api = vm.runInNewContext(
    source + "\n({ hasSplitContext, activeContext, matchesContext, isWorkMachine, agentMachineOf })",
    env,
  );
  assert.equal(api.hasSplitContext(), false);
  assert.equal(api.activeContext(), "all");

  ctx = "work";
  wsl = { machine: "wsl" };
  assert.equal(api.hasSplitContext(), true);
  assert.equal(api.activeContext(), "work");
  assert.equal(api.isWorkMachine(null), false);
  assert.equal(api.isWorkMachine("wsl"), true);
  assert.equal(api.matchesContext(null, "indiv"), true);
  assert.equal(api.matchesContext("wsl", "indiv"), false);
  assert.equal(api.matchesContext("wsl", "work"), true);
  assert.equal(api.matchesContext(null, "work"), false);
  assert.equal(api.matchesContext(null, "all"), true);
  assert.equal(api.matchesContext("wsl", "all"), true);
  assert.equal(api.agentMachineOf({ space: "s1", address: "wsl/t1" }, new Map()), "wsl");
  assert.equal(api.agentMachineOf({ space: "s1", address: "t1" }, new Map()), null);
});

test("Install.ps1 separates default cross-platform base from windows-wsl profile idempotently", (t) => {
  if (process.platform !== "win32") {
    t.skip("windows-wsl profile install test runs on Windows");
    return;
  }
  const scratch = mkdtempSync(join(tmpdir(), "herdr profile test "));
  try {
    const baseHome = join(scratch, "default home");
    const wslHome = join(scratch, "wsl home");
    const commonEnv = {
      ...process.env,
      CLAUDE_CONFIG_DIR: join(scratch, "claude"),
      CODEX_HOME: join(scratch, "codex"),
      ANTIGRAVITY_CONFIG_DIR: join(scratch, "agy"),
      ANTIGRAVITY_HOOKS_DIR: join(scratch, "agy-hooks"),
    };

    // Default profile omits Windows/WSL-only mods and layout blocks.
    execFileSync("pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installScript], {
      cwd: repoRoot,
      env: { ...commonEnv, HERDR_APP_HOME: baseHome },
      encoding: "utf8",
    });
    assert.equal(existsSync(join(baseHome, "mods/context-bar/main.js")), false);
    assert.equal(existsSync(join(baseHome, "mods/context-status/main.js")), false);
    assert.equal(existsSync(join(baseHome, "mods/my-toast/main.js")), false);
    const baseLayout = JSON.parse(readFileSync(join(baseHome, "layouts/my-main.json"), "utf8"));
    assert.equal(baseLayout.toast, undefined);
    const baseSidebar = baseLayout.children.find((n) => n.id === "sidebar");
    assert.equal(baseSidebar.children.some((n) => n.id === "context-bar"), false);

    // windows-wsl profile overlays context-bar, context-status, my-toast, and work/indiv quota defaults.
    execFileSync(
      "pwsh",
      [
        "-NoProfile", "-ExecutionPolicy", "Bypass",
        "-File", installScript,
        "-Profile", "windows-wsl",
        "-SkipWslSetup",
      ],
      {
        cwd: repoRoot,
        env: { ...commonEnv, HERDR_APP_HOME: wslHome },
        encoding: "utf8",
      },
    );
    assert.equal(existsSync(join(wslHome, "mods/context-bar/main.js")), true);
    assert.equal(existsSync(join(wslHome, "mods/context-status/main.js")), true);
    assert.equal(existsSync(join(wslHome, "mods/my-toast/main.js")), true);
    const wslLayout = JSON.parse(readFileSync(join(wslHome, "layouts/my-main.json"), "utf8"));
    assert.equal(wslLayout.toast, "my-toast");
    const wslSidebar = wslLayout.children.find((n) => n.id === "sidebar");
    const quotaIdx = wslSidebar.children.findIndex((n) => n.id === "agent-quota");
    const footerIdx = wslSidebar.children.findIndex((n) => n.id === "sidebar-footer");
    assert.equal(quotaIdx + 1, footerIdx);
    assert.equal(wslSidebar.children.some((n) => n.id === "context-bar"), true);
    const wslQuotaMod = JSON.parse(readFileSync(join(wslHome, "mods/agent-quota/mod.json"), "utf8"));
    assert.deepEqual(wslQuotaMod.settings.providers.work, ["claude"]);

    // Second windows-wsl install must be idempotent (no backups created for unchanged files).
    const backupsBefore = existsSync(join(wslHome, "backups"))
      ? readdirSync(join(wslHome, "backups")).length
      : 0;
    execFileSync(
      "pwsh",
      [
        "-NoProfile", "-ExecutionPolicy", "Bypass",
        "-File", installScript,
        "-Profile", "windows-wsl",
        "-SkipWslSetup",
      ],
      {
        cwd: repoRoot,
        env: { ...commonEnv, HERDR_APP_HOME: wslHome },
        encoding: "utf8",
      },
    );
    const backupsAfter = existsSync(join(wslHome, "backups"))
      ? readdirSync(join(wslHome, "backups")).length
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

    // Empty / missing rate_limits must preserve the previous valid snapshot.
    execFileSync(pythonBin, [wslCollector], {
      input: JSON.stringify({ model: { id: "claude" } }),
      env: { ...process.env, HERDR_WSL_QUOTA_CACHE: cachePath },
      encoding: "utf8",
    });
    const preserved = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.deepEqual(preserved.windows, first.windows);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

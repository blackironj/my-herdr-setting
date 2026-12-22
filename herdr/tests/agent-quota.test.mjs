import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const modDir = fileURLToPath(new URL("../app/mods/agent-quota/", import.meta.url));
const isWindows = process.platform === "win32";
const collectorName = isWindows ? "antigravity-statusline.ps1" : "antigravity-statusline.mjs";
const collectorSource = join(modDir, collectorName);

function runCollector(scriptPath, input, options = {}) {
  const [command, args] = isWindows
    ? ["pwsh", ["-NoProfile", "-NonInteractive", "-File", scriptPath]]
    : [process.execPath, [scriptPath]];
  return execFileSync(command, args, { input, encoding: "utf8", ...options });
}

const forwardFlag = isWindows ? /-ForwardCommandBase64 / : /--forward-command-base64 /;
const agyHook = isWindows ? /hook\.ps1.*-Agent agy/ : /revive\.mjs' hook --agent agy/;

function runInstaller(options) {
  const [command, args] = isWindows
    ? ["pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("../Install.ps1", import.meta.url))]]
    : ["/bin/sh", [fileURLToPath(new URL("../install.sh", import.meta.url))]];
  return execFileSync(command, args, { cwd: repoRoot, encoding: "utf8", ...options });
}

function runShellCommand(command, input, { escaped = false } = {}) {
  if (process.platform === "win32") {
    if (escaped) {
      return execFileSync(process.env.ComSpec || "cmd.exe", ["/c", command], {
        input,
        encoding: "utf8",
      });
    }
    return execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
      input,
      encoding: "utf8",
      windowsVerbatimArguments: true,
    });
  }
  return execFileSync("/bin/sh", ["-c", command], { input, encoding: "utf8" });
}

function setupCollectorFixture() {
  const scratch = mkdtempSync(join(tmpdir(), "herdr agy quota "));
  const scriptDir = join(scratch, "mods", "agent-quota");
  mkdirSync(scriptDir, { recursive: true });
  const scriptPath = join(scriptDir, collectorName);
  copyFileSync(collectorSource, scriptPath);
  const cachePath = join(scratch, "data", "agent-quota", "antigravity.json");
  return { scratch, scriptPath, cachePath };
}

const stripAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

test("antigravity collector parses 5h and weekly windows, plan tier, and edge values", () => {
  const { scratch, scriptPath, cachePath } = setupCollectorFixture();
  try {
    const payload = {
      product: "antigravity",
      plan_tier: "Google AI Pro",
      model: {
        id: "Gemini 4 Neon (High)",
        display_name: "Gemini 4 Neon (High)",
        effort: "high",
      },
      cycle_mode: "auto",
      sandbox: { enabled: true },
      vcs: { type: "git", branch: "main" },
      context_window: {
        total_input_tokens: 88244,
        total_output_tokens: 61074,
        context_window_size: 1048576,
        used_percentage: 14.24,
      },
      terminal_width: 110,
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.8837,
          reset_time: "2026-10-15T08:57:41Z",
          reset_in_seconds: 15752,
        },
        "gemini-weekly": {
          remaining_fraction: 0.5225,
          reset_time: "2026-10-20T22:28:10Z",
          reset_in_seconds: 432000,
        },
      },
    };
    const stdout = runCollector(scriptPath, JSON.stringify(payload));
    assert.match(stdout, /\x1b\[32m/);
    assert.equal(
      stripAnsi(stdout).trim(),
      "Gemini 4 Neon | effort high | auto · sandbox | ctx [█░░░░░░░░░] 14.2% (149k/1M) | main",
    );
    const snapshot = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(snapshot.plan, "Google AI Pro");
    assert.equal(snapshot.windows.length, 2);
    assert.deepEqual(snapshot.windows[0], {
      minutes: 300,
      usedPercent: 11.6,
      resetsAt: Math.floor(Date.parse("2026-10-15T08:57:41Z") / 1000),
    });
    assert.deepEqual(snapshot.windows[1], {
      minutes: 10080,
      usedPercent: 47.8,
      resetsAt: Math.floor(Date.parse("2026-10-20T22:28:10Z") / 1000),
    });

    // Missing or empty quota must not overwrite an existing valid snapshot.
    const missingCtxOut = runCollector(scriptPath, JSON.stringify({
        plan_tier: "Google AI Pro",
        model: { display_name: "Gemini 4 Flash" },
        quota: { "gemini-5h": { reset_time: "2026-10-15T08:57:41Z" } },
      }));
    assert.equal(stripAnsi(missingCtxOut).trim(), "Gemini 4 Flash | ctx --");
    const preserved = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.deepEqual(preserved.windows, snapshot.windows);

    // Compact layout for narrow terminal + yellow (>60%) and red (>85%) thresholds.
    const yellowOut = runCollector(scriptPath, JSON.stringify({
        model: { display_name: "Gemini 4 Argon", effort: "medium" },
        context_window: { used_percentage: 72.5, context_window_size: 200000 },
        terminal_width: 60,
      }));
    assert.match(yellowOut, /\x1b\[33m/);
    assert.equal(stripAnsi(yellowOut).trim(), "Gemini 4 Argon | medium | ctx 72.5%");

    const redOut = runCollector(scriptPath, JSON.stringify({
        model: { display_name: "Gemini 4 Neon", effort: "max" },
        context_window: { used_percentage: 91.2, context_window_size: 1048576 },
        terminal_width: 120,
      }));
    assert.match(redOut, /\x1b\[31m/);
    assert.equal(
      stripAnsi(redOut).trim(),
      "Gemini 4 Neon | effort max | ctx [█████████░] 91.2% (956k/1M)",
    );

    // Single weekly window (Free tier), 0% used (remaining_fraction: 1), and reset_in_seconds fallback.
    const before = Math.floor(Date.now() / 1000);
    runCollector(scriptPath, JSON.stringify({
        plan_tier: "Free",
        quota: {
          "gemini-weekly": {
            remaining_fraction: 1.0,
            reset_in_seconds: 3600,
          },
        },
      }));
    const freeSnapshot = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(freeSnapshot.plan, "Free");
    assert.equal(freeSnapshot.windows.length, 1);
    assert.equal(freeSnapshot.windows[0].minutes, 10080);
    assert.equal(freeSnapshot.windows[0].usedPercent, 0);
    assert.ok(freeSnapshot.windows[0].resetsAt >= before + 3590);

    // Fallback to 3p buckets when gemini buckets are absent.
    runCollector(scriptPath, JSON.stringify({
        plan_tier: "Ultra",
        quota: {
          "3p-5h": { remaining_fraction: 0.0, reset_time: "2026-10-16T00:00:00Z" },
        },
      }));
    const fallbackSnapshot = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(fallbackSnapshot.windows.length, 1);
    assert.deepEqual(fallbackSnapshot.windows[0], {
      minutes: 300,
      usedPercent: 100,
      resetsAt: Math.floor(Date.parse("2026-10-16T00:00:00Z") / 1000),
    });

    // Generic bucket name fallback infers 5h vs weekly from reset horizon.
    runCollector(scriptPath, JSON.stringify({
        plan_tier: "Pro",
        quota: {
          "gemini-pro": { remaining_fraction: 0.6, reset_in_seconds: 7200 },
        },
      }));
    const genericSnapshot = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(genericSnapshot.windows.length, 1);
    assert.equal(genericSnapshot.windows[0].minutes, 300);
    assert.equal(genericSnapshot.windows[0].usedPercent, 40);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("OpenCode quota collector maps rolling, weekly, and monthly meters", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr opencode quota "));
  try {
    const binDir = join(scratch, "bin");
    mkdirSync(binDir, { recursive: true });
    const responsePath = join(scratch, "response.json");
    const fakeCli = join(binDir, isWindows ? "opencode.cmd" : "opencode");
    writeFileSync(
      fakeCli,
      isWindows
        ? '@echo off\r\ntype "%FAKE_OPENCODE_RESPONSE%"\r\n'
        : '#!/bin/sh\ncat "$FAKE_OPENCODE_RESPONSE"\n',
    );
    if (!isWindows) chmodSync(fakeCli, 0o755);

    const scriptPath = join(modDir, isWindows ? "opencode-quota.ps1" : "opencode-quota.mjs");
    const env = {
      ...process.env,
      PATH: `${binDir}${isWindows ? ";" : ":"}${process.env.PATH ?? ""}`,
      FAKE_OPENCODE_RESPONSE: responsePath,
    };

    writeFileSync(
      responsePath,
      JSON.stringify({
        location: { directory: "/tmp" },
        data: {
          workspace: { id: "org_1", name: "Personal", usageURL: "https://opencode.ai/console/org_1" },
          go: {
            rolling: { percent: 10, limited: false, resetsAt: 1797692430000 },
            weekly: { percent: 4, limited: false, resetsAt: 1797811200000 },
            monthly: { percent: 2, limited: false, resetsAt: 1800352502000 },
          },
          budgets: [],
        },
      }),
    );
    const snapshot = JSON.parse(runCollector(scriptPath, undefined, { env }));
    assert.equal(typeof snapshot.at, "number");
    assert.equal(snapshot.plan, "Go");
    assert.deepEqual(snapshot.windows, [
      { minutes: 300, usedPercent: 10, resetsAt: 1797692430 },
      { minutes: 10080, usedPercent: 4, resetsAt: 1797811200 },
      { minutes: 43200, usedPercent: 2, resetsAt: 1800352502 },
    ]);

    writeFileSync(responsePath, JSON.stringify({ location: { directory: "/tmp" }, data: null }));
    const signedOut = JSON.parse(runCollector(scriptPath, undefined, { env }));
    assert.equal(signedOut.plan, null);
    assert.deepEqual(signedOut.windows, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("installer configures Antigravity statusLine, preserves existing command, and is idempotent", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr install space "));
  try {
    const appHome = join(scratch, "herdr app home");
    const claudeDir = join(scratch, "claude config dir");
    const codexDir = join(scratch, "codex home dir");
    const agyDir = join(scratch, "antigravity config dir");
    const agyHooksDir = join(scratch, "antigravity hooks dir");
    mkdirSync(agyDir, { recursive: true });
    mkdirSync(agyHooksDir, { recursive: true });

    const customHelper = join(scratch, "custom helper.mjs");
    writeFileSync(
      customHelper,
      'import { readFileSync } from "node:fs"; const data = JSON.parse(readFileSync(0, "utf8")); process.stdout.write(`custom:${data.plan_tier}`);\n',
    );
    const originalCommand = `"${process.execPath}" "${customHelper}"`;
    const agySettingsPath = join(agyDir, "settings.json");
    writeFileSync(
      agySettingsPath,
      JSON.stringify({
        theme: "dark",
        effort: "high",
        useG1Credits: false,
        statusLine: {
          type: "command",
          command: originalCommand,
          enabled: true,
        },
      }, null, 2),
    );
    const agyHooksPath = join(agyHooksDir, "hooks.json");
    writeFileSync(
      agyHooksPath,
      JSON.stringify({
        "custom-lint": {
          PostToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "echo lint" }] }],
        },
      }, null, 2),
    );

    const env = {
      ...process.env,
      HERDR_APP_HOME: appHome,
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: codexDir,
      ANTIGRAVITY_CONFIG_DIR: agyDir,
      ANTIGRAVITY_HOOKS_DIR: agyHooksDir,
      OPENCODE_CONFIG_DIR: join(scratch, "opencode config dir"),
    };

    // First install: wraps existing custom statusLine and backs up original settings.
    runInstaller({ env });

    assert.equal(existsSync(join(appHome, "mods/agent-quota", collectorName)), true);
    assert.equal(existsSync(join(appHome, "mods/agent-quota/icons/antigravity.svg")), true);
    assert.equal(existsSync(join(appHome, "mods/agent-quota/icons/grip.svg")), true);
    const installedLayout = JSON.parse(readFileSync(join(appHome, "layouts/my-main.json"), "utf8"));
    const sidebar = installedLayout.children.find((node) => node.id === "sidebar");
    const quotaIndex = sidebar.children.findIndex((node) => node.id === "agent-quota");
    const footerIndex = sidebar.children.findIndex((node) => node.id === "sidebar-footer");
    assert.equal(quotaIndex + 1, footerIndex);
    assert.equal(sidebar.children[quotaIndex].size.px, 140);

    const installedAgy = JSON.parse(readFileSync(agySettingsPath, "utf8"));
    assert.equal(installedAgy.theme, "dark");
    // Recommended defaults are filled in without overriding explicit user choices.
    assert.equal(installedAgy.$schema, "https://antigravity.google/schemas/v1/settings.json");
    assert.equal(installedAgy.agentMode, "auto");
    assert.equal(installedAgy.enableTerminalSandbox, true);
    assert.equal(installedAgy.effort, "high");
    assert.equal(installedAgy.useG1Credits, false);
    assert.equal(installedAgy.statusLine.type, "command");
    assert.equal(installedAgy.statusLine.enabled, true);
    assert.equal(installedAgy.statusLine.stack_with_default, undefined);
    assert.ok(installedAgy.statusLine.command.includes(collectorName));
    assert.match(installedAgy.statusLine.command, forwardFlag);

    // Antigravity hooks.json preserves existing hook groups and adds revive SessionStart + Stop.
    const installedHooks = JSON.parse(readFileSync(agyHooksPath, "utf8"));
    assert.equal(installedHooks["custom-lint"].PostToolUse[0].matcher, "run_command");
    assert.match(installedHooks.revive.SessionStart[0].command, agyHook);
    assert.match(installedHooks.revive.Stop[0].command, agyHook);

    // Backup must hold the original Antigravity settings and hooks.
    const backupDirs = readdirSync(join(appHome, "backups"));
    assert.equal(backupDirs.length, 1);
    const backedUpAgy = JSON.parse(
      readFileSync(join(appHome, "backups", backupDirs[0], "antigravity/settings.json"), "utf8"),
    );
    assert.equal(backedUpAgy.statusLine.command, originalCommand);
    const backedUpHooks = JSON.parse(
      readFileSync(join(appHome, "backups", backupDirs[0], "antigravity/hooks.json"), "utf8"),
    );
    assert.equal(backedUpHooks.revive, undefined);

    // Executing the installed command through both cmd /c modes must collect quota AND forward stdout.
    const statusPayload = JSON.stringify({
      plan_tier: "Google AI Pro",
      quota: {
        "gemini-5h": { remaining_fraction: 0.75, reset_time: "2026-10-15T12:00:00Z" },
      },
    });
    assert.equal(runShellCommand(installedAgy.statusLine.command, statusPayload), "custom:Google AI Pro");
    assert.equal(
      runShellCommand(installedAgy.statusLine.command, statusPayload, { escaped: true }),
      "custom:Google AI Pro",
    );
    const collected = JSON.parse(readFileSync(join(appHome, "data/agent-quota/antigravity.json"), "utf8"));
    assert.equal(collected.plan, "Google AI Pro");
    assert.equal(collected.windows[0].usedPercent, 25);

    // Second install must be idempotent (no new backup directory, identical file).
    const beforeSecond = readFileSync(agySettingsPath, "utf8");
    runInstaller({ env });
    assert.equal(readFileSync(agySettingsPath, "utf8"), beforeSecond);
    assert.equal(readdirSync(join(appHome, "backups")).length, 1);

    // Fresh Antigravity config without an active custom statusLine sets stack_with_default: true.
    const freshAgyDir = join(scratch, "fresh antigravity dir");
    mkdirSync(freshAgyDir, { recursive: true });
    writeFileSync(
      join(freshAgyDir, "settings.json"),
      JSON.stringify({ statusLine: { type: "command", command: "disabled-script", enabled: false } }),
    );
    runInstaller({ env: { ...env, ANTIGRAVITY_CONFIG_DIR: freshAgyDir } });
    const freshAgy = JSON.parse(readFileSync(join(freshAgyDir, "settings.json"), "utf8"));
    assert.equal(freshAgy.agentMode, "auto");
    assert.equal(freshAgy.enableTerminalSandbox, true);
    assert.equal(freshAgy.effort, "medium");
    assert.equal(freshAgy.useG1Credits, true);
    assert.equal(freshAgy.statusLine.enabled, true);
    assert.equal(freshAgy.statusLine.stack_with_default, true);
    assert.doesNotMatch(freshAgy.statusLine.command, forwardFlag);
    const renderedOut = runShellCommand(
      freshAgy.statusLine.command,
      JSON.stringify({
        model: { display_name: "Gemini 4 Neon (High)", effort: "high" },
        context_window: { used_percentage: 20, context_window_size: 1048576 },
        quota: { "gemini-5h": { remaining_fraction: 0.8, reset_in_seconds: 3600 } },
      }),
      { escaped: true },
    );
    assert.equal(stripAnsi(renderedOut).trim(), "Gemini 4 Neon | effort high | ctx [██░░░░░░░░] 20.0% (210k/1M)");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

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

test("claude collector keeps the newest window when concurrent sessions report stale limits", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr claude quota "));
  try {
    const name = isWindows ? "claude-statusline.ps1" : "claude-statusline.mjs";
    const scriptPath = join(scratch, "mods", "agent-quota", name);
    mkdirSync(join(scratch, "mods", "agent-quota"), { recursive: true });
    copyFileSync(join(modDir, name), scriptPath);
    const cachePath = join(scratch, "data", "agent-quota", "claude.json");
    const report = (rateLimits) => {
      runCollector(scriptPath, JSON.stringify({ rate_limits: rateLimits }));
      return JSON.parse(readFileSync(cachePath, "utf8")).windows;
    };

    report({
      five_hour: { used_percentage: 6, resets_at: 1800000000 },
      seven_day: { used_percentage: 7, resets_at: 1800500000 },
    });
    assert.deepEqual(report({ seven_day: { used_percentage: 0, resets_at: 1800500000 } }), [
      { minutes: 300, usedPercent: 6, resetsAt: 1800000000 },
      { minutes: 10080, usedPercent: 7, resetsAt: 1800500000 },
    ]);
    assert.deepEqual(report({
      five_hour: { used_percentage: 4, resets_at: 1800000000 },
      seven_day: { used_percentage: 8, resets_at: 1800500000 },
    }), [
      { minutes: 300, usedPercent: 6, resetsAt: 1800000000 },
      { minutes: 10080, usedPercent: 8, resetsAt: 1800500000 },
    ]);
    assert.deepEqual(report({ five_hour: { used_percentage: 1, resets_at: 1800018000 } }), [
      { minutes: 300, usedPercent: 1, resetsAt: 1800018000 },
      { minutes: 10080, usedPercent: 8, resetsAt: 1800500000 },
    ]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("install.sh chains the Claude status line after the quota collector and migrates pwsh wrappers",{ skip: isWindows && "POSIX installer" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr claude status "));
  try {
    const appHome = join(scratch, "herdr app home");
    const claudeDir = join(scratch, "claude config dir");
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, "settings.json");
    const hud = "cat >/dev/null; printf 'hud line'";
    writeFileSync(settingsPath, JSON.stringify({ model: "opus", statusLine: { type: "command", command: hud, refreshInterval: 5 } }));
    const env = {
      ...process.env,
      HERDR_APP_HOME: appHome,
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: join(scratch, "codex home"),
      ANTIGRAVITY_CONFIG_DIR: join(scratch, "agy config"),
      ANTIGRAVITY_HOOKS_DIR: join(scratch, "agy hooks"),
      OPENCODE_CONFIG_DIR: join(scratch, "opencode config"),
    };

    runInstaller({ env });
    const installed = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.equal(installed.model, "opus");
    assert.equal(installed.statusLine.refreshInterval, 5);
    assert.match(installed.statusLine.command, /claude-statusline\.mjs/);
    const payload = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 42, resets_at: 1800000000 } } });
    assert.equal(runShellCommand(installed.statusLine.command, payload), "hud line");
    const snapshot = JSON.parse(readFileSync(join(appHome, "data/agent-quota/claude.json"), "utf8"));
    assert.deepEqual(snapshot.windows, [{ minutes: 300, usedPercent: 42, resetsAt: 1800000000 }]);
    const settled = readFileSync(settingsPath, "utf8");

    const pwshCollector = `pwsh -NoProfile -NonInteractive -File '${appHome}/mods/agent-quota/claude-statusline.ps1'`;
    installed.statusLine.command = `herdr_quota_payload="$(cat)"; printf '%s' "$herdr_quota_payload" | ${pwshCollector}`
      + `; printf '%s' "$herdr_quota_payload" | { : herdr-quota-original; ${hud}; }`;
    installed.hooks.SessionStart.push({
      hooks: [{ type: "command", command: `pwsh -NoProfile -NonInteractive -File "${appHome}/mods/lazy-restore/hook.ps1" -Agent claude -Node "/old/node"` }],
    });
    writeFileSync(settingsPath, `${JSON.stringify(installed, null, 2)}\n`);
    runInstaller({ env });
    assert.equal(readFileSync(settingsPath, "utf8"), settled);

    execFileSync("/bin/sh", [fileURLToPath(new URL("../install.sh", import.meta.url)), "--without-claude-hud"], { env, encoding: "utf8" });
    assert.equal(runShellCommand(JSON.parse(readFileSync(settingsPath, "utf8")).statusLine.command, payload), "");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("AgentQuota view collapses providers into toggleable rows and shows OpenCode monthly usage", () => {
  let collapsed = false;
  const source = readFileSync(join(modDir, "main.js"), "utf8")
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
    readTextFile: async () => "",
    shared: (key) => (key === "sidebar.collapsed" ? collapsed : null),
    theme: () => ({
      chrome: "#111", border: "#222", surface: "#333", raised: "#444",
      foreground: "#fff", muted: "#999", accent: "#09f", ansi11: "#fa0", ansi9: "#f33",
    }),
  };
  const AgentQuota = vm.runInNewContext(source + "\nAgentQuota", env);
  const view = new AgentQuota();
  view.init({}, { timer: { every() {} }, spawn() {} });

  const future = Math.floor(Date.now() / 1000) + 7200;
  const past = Math.floor(Date.now() / 1000) - 120;
  view.codex = { plan: "plus", windows: [{ minutes: 300, usedPercent: 0, resetsAt: future }] };
  view.claude = { windows: [{ minutes: 300, usedPercent: 12, resetsAt: past }] };
  view.antigravity = {
    plan: "Google AI Pro",
    windows: [
      { minutes: 300, usedPercent: 20.5, resetsAt: future },
      { minutes: 10080, usedPercent: 55, resetsAt: future + 86400 },
    ],
  };
  view.opencode = {
    plan: "Go",
    windows: [
      { minutes: 300, usedPercent: 10, resetsAt: future },
      { minutes: 10080, usedPercent: 4, resetsAt: future + 86400 },
      { minutes: 43200, usedPercent: 2, resetsAt: future + 30 * 86400 },
    ],
  };

  // All providers start collapsed as rows in configured order; block height tracks expanded state.
  const tree = view.render();
  assert.equal(tree.items.length, 4);
  assert.deepEqual(tree.items.map((card) => card.id), ["Codex", "Claude", "Antigravity", "OpenCode"]);
  assert.equal(view.targetHeight(4, false, true), 140);
  assert.equal(view.targetHeight(4, true, true), 184);

  // Codex summary keeps 0% used (not expired) and shows missing weekly window as an em dash.
  const codexText = collectText(tree.items[0]);
  assert.ok(codexText.includes("0%"));
  assert.ok(codexText.includes("—"));
  assert.ok(!codexText.includes("No data"));

  // Claude expired window is collapsed to an em dash in the compact row.
  const claudeText = collectText(tree.items[1]);
  assert.ok(claudeText.includes("—"));
  assert.ok(!claudeText.includes("No data"));

  // OpenCode compact row always includes the monthly (M) meter.
  const opencodeRow = collectText(tree.items[3]);
  assert.ok(opencodeRow.includes("OpenCode"));
  assert.ok(opencodeRow.includes("M"));
  assert.ok(opencodeRow.includes("10%"));
  assert.ok(opencodeRow.includes("4%"));
  assert.ok(opencodeRow.includes("2%"));

  // Reordering moves providers while preserving the expanded card's place.
  view.moveProviderTo({ id: "local" }, 3, 2, { notify() {} });
  assert.deepEqual([...view.providersFor({ id: "local" })], ["codex", "claude", "opencode", "antigravity"]);
  assert.deepEqual(
    view.render().items.map((card) => card.id),
    ["Codex", "Claude", "OpenCode", "Antigravity"],
  );
  view.moveProviderTo({ id: "local" }, 2, 3, { notify() {} });
  assert.deepEqual([...view.providersFor({ id: "local" })], ["codex", "claude", "antigravity", "opencode"]);
  view.moveProviderTo({ id: "local" }, 0, -1, { notify() {} });
  assert.deepEqual([...view.providersFor({ id: "local" })], ["codex", "claude", "antigravity", "opencode"]);

  // Expanding OpenCode keeps it in place (no jump to the top) and shows all three windows.
  view.toggleExpanded({ id: "local" }, "opencode", { notify() {} });
  const opencodeFocused = view.render();
  assert.deepEqual(opencodeFocused.items.map((card) => card.id), ["Codex", "Claude", "Antigravity", "OpenCode"]);
  const opencodeFull = collectText(opencodeFocused.items.find((card) => card.id === "OpenCode"));
  assert.ok(opencodeFull.includes("OpenCode"));
  assert.ok(opencodeFull.includes("Go"));
  assert.ok(opencodeFull.includes("5-hour"));
  assert.ok(opencodeFull.includes("Weekly"));
  assert.ok(opencodeFull.includes("Monthly"));
  assert.ok(opencodeFull.includes("10%"));
  assert.ok(opencodeFull.includes("4%"));
  assert.ok(opencodeFull.includes("2%"));
  assert.equal(opencodeFull.filter((text) => text.startsWith("Resets in")).length, 3);

  // Reordering an expanded provider keeps it expanded at its new position.
  view.moveProviderTo({ id: "local" }, 3, 1, { notify() {} });
  assert.deepEqual(
    view.render().items.map((card) => card.id),
    ["Codex", "OpenCode", "Claude", "Antigravity"],
  );
  assert.ok(collectText(view.render().items[1]).includes("Monthly"));
  view.moveProviderTo({ id: "local" }, 1, 3, { notify() {} });

  // Toggling the same provider collapses it back to rows in the same order.
  view.toggleExpanded({ id: "local" }, "opencode", { notify() {} });
  const collapsedAgain = view.render();
  assert.deepEqual(collapsedAgain.items.map((card) => card.id), ["Codex", "Claude", "Antigravity", "OpenCode"]);

  // Expanding Claude exposes the expired-window details in place.
  view.toggleExpanded({ id: "local" }, "claude", { notify() {} });
  const claudeFocused = view.render();
  assert.deepEqual(claudeFocused.items.map((card) => card.id), ["Codex", "Claude", "Antigravity", "OpenCode"]);
  const claudeFull = collectText(claudeFocused.items.find((card) => card.id === "Claude"));
  assert.ok(claudeFull.includes("No data"));
  assert.ok(claudeFull.includes("Awaiting reset update"));

  // Expanding Antigravity replaces the open Claude card in place and shows both windows + plan badge.
  view.toggleExpanded({ id: "local" }, "antigravity", { notify() {} });
  const agyFocused = view.render();
  assert.deepEqual(agyFocused.items.map((card) => card.id), ["Codex", "Claude", "Antigravity", "OpenCode"]);
  const agyText = collectText(agyFocused.items.find((card) => card.id === "Antigravity"));
  assert.ok(agyText.includes("Antigravity"));
  assert.ok(agyText.includes("Google AI Pro"));
  assert.ok(agyText.includes("20.5%"));
  assert.ok(agyText.includes("55%"));

  // Collapsed sidebar renders all 4 icons, including OpenCode's bundled icon.
  collapsed = true;
  const collapsedTree = view.render();
  assert.deepEqual(
    collapsedTree.items.map((card) => card.items[0].src),
    [
      "icons/codex.svg",
      "icons/claude.svg",
      "mods/agent-quota/icons/antigravity.svg",
      "mods/agent-quota/icons/opencode.svg",
    ],
  );
});

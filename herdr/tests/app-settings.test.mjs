import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const mergeScript = fileURLToPath(new URL("../merge-settings.mjs", import.meta.url));
const repositorySettingsPath = fileURLToPath(new URL("../app/settings.json", import.meta.url));
const repositorySettings = JSON.parse(readFileSync(repositorySettingsPath, "utf8"));

function runMerge(repositoryPath, installedPath) {
  return spawnSync(process.execPath, [mergeScript, repositoryPath, installedPath], { encoding: "utf8" });
}

function runInstaller(env) {
  const [command, args] = process.platform === "win32"
    ? ["pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("../Install.ps1", import.meta.url))]]
    : ["/bin/sh", [fileURLToPath(new URL("../install.sh", import.meta.url))]];
  return execFileSync(command, args, { cwd: tmpdir(), encoding: "utf8", env });
}

test("merge-settings applies the repository's keys over the installed settings and keeps the rest", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr merge settings "));
  try {
    const repositoryPath = join(scratch, "repository settings.json");
    const installedPath = join(scratch, "installed settings.json");
    writeFileSync(repositoryPath, JSON.stringify({ zoom: 1, sounds: { enabled: true }, list: [1, 2], nested: { a: { b: 1 } } }));
    writeFileSync(
      installedPath,
      "\uFEFF" + JSON.stringify({
        font: "MesloLGL Nerd Font",
        zoom: 1.5,
        sounds: { enabled: false, done: "C:/sounds/done.mp3" },
        list: [9],
        nested: "flat",
        layouts: { "my-main": { pane_gaps: 4 } },
      }),
    );

    const merged = runMerge(repositoryPath, installedPath);
    assert.equal(merged.status, 0, merged.stderr);
    assert.deepEqual(JSON.parse(merged.stdout), {
      font: "MesloLGL Nerd Font",
      zoom: 1,
      sounds: { enabled: true, done: "C:/sounds/done.mp3" },
      list: [1, 2],
      nested: { a: { b: 1 } },
      layouts: { "my-main": { pane_gaps: 4 } },
    });

    // Already merged, in any formatting or key order: nothing to write.
    writeFileSync(installedPath, JSON.stringify({ ...JSON.parse(merged.stdout), zoom: 1 }));
    assert.equal(runMerge(repositoryPath, installedPath).stdout, "");

    const missing = runMerge(repositoryPath, join(scratch, "missing settings.json"));
    assert.deepEqual(JSON.parse(missing.stdout), JSON.parse(readFileSync(repositoryPath, "utf8")));

    for (const broken of ["{ not json", "[1]"]) {
      writeFileSync(installedPath, broken);
      const failed = runMerge(repositoryPath, installedPath);
      assert.notEqual(failed.status, 0);
      assert.equal(failed.stdout, "");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("installer merges Herdr Desktop settings, backs up the original once, and is idempotent", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr app settings "));
  try {
    const appHome = join(scratch, "herdr app home");
    const env = {
      ...process.env,
      HERDR_APP_HOME: appHome,
      CLAUDE_CONFIG_DIR: join(scratch, "claude config dir"),
      CODEX_HOME: join(scratch, "codex home dir"),
      ANTIGRAVITY_CONFIG_DIR: join(scratch, "antigravity config dir"),
      ANTIGRAVITY_HOOKS_DIR: join(scratch, "antigravity hooks dir"),
      OPENCODE_CONFIG_DIR: join(scratch, "opencode config dir"),
    };
    mkdirSync(appHome, { recursive: true });
    const settingsPath = join(appHome, "settings.json");
    const original = `${JSON.stringify({
      zoom: 1.25,
      sounds: { enabled: false, done: "C:/sounds/done.mp3" },
      font: "MesloLGL Nerd Font",
      layouts: { "my-main": { pane_gaps: 4 } },
    }, null, 2)}\n`;
    writeFileSync(settingsPath, original);

    runInstaller(env);
    const installed = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.deepEqual(installed, {
      ...repositorySettings,
      sounds: { ...repositorySettings.sounds, done: "C:/sounds/done.mp3" },
      font: "MesloLGL Nerd Font",
      layouts: { "my-main": { pane_gaps: 4 } },
    });
    const backups = readdirSync(join(appHome, "backups"));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(appHome, "backups", backups[0], "app/settings.json"), "utf8"), original);

    const settled = readFileSync(settingsPath, "utf8");
    runInstaller(env);
    assert.equal(readFileSync(settingsPath, "utf8"), settled);
    assert.equal(readdirSync(join(appHome, "backups")).length, 1);

    // The Desktop rewrites the file in its own formatting: same settings, so the install leaves it alone.
    const rewritten = JSON.stringify(installed);
    writeFileSync(settingsPath, rewritten);
    runInstaller(env);
    assert.equal(readFileSync(settingsPath, "utf8"), rewritten);
    assert.equal(readdirSync(join(appHome, "backups")).length, 1);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("installer writes the repository's settings into a fresh app home", () => {
  const scratch = mkdtempSync(join(tmpdir(), "herdr fresh app "));
  try {
    const appHome = join(scratch, "herdr app home");
    runInstaller({
      ...process.env,
      HERDR_APP_HOME: appHome,
      CLAUDE_CONFIG_DIR: join(scratch, "claude config dir"),
      CODEX_HOME: join(scratch, "codex home dir"),
      ANTIGRAVITY_CONFIG_DIR: join(scratch, "antigravity config dir"),
      ANTIGRAVITY_HOOKS_DIR: join(scratch, "antigravity hooks dir"),
      OPENCODE_CONFIG_DIR: join(scratch, "opencode config dir"),
    });
    assert.deepEqual(JSON.parse(readFileSync(join(appHome, "settings.json"), "utf8")), repositorySettings);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

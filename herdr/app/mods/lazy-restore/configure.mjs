import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withAgyHooks, withHooks } from "./vendor/revive.mjs";

const [kind, path] = process.argv.slice(2);
let document = {};
try {
  document = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

if (kind === "runtime") {
  document = { node: realpathSync.native(process.execPath) };
} else if (kind === "programs") {
  document.programs ??= {};
  const codex = document.programs.codex ?? {};
  const argv = codex.run ?? ["codex"];
  if (!Array.isArray(argv) || !["codex", "codex.exe"].includes(argv[0])) {
    throw new Error("Custom Codex launcher found. Add --no-daemon and --enable hooks to it before enabling lazy restore.");
  }
  codex.run = [...argv];
  if (!codex.run.includes("--no-daemon")) codex.run.push("--no-daemon");
  if (!codex.run.some((word, index) => word === "--enable" && codex.run[index + 1] === "hooks")) {
    codex.run.push("--enable", "hooks");
  }
  document.programs.codex = codex;
} else if (["claude", "codex"].includes(kind)) {
  const hookScript = join(dirname(fileURLToPath(import.meta.url)), "hook.ps1").replaceAll("\\", "/");
  for (const event of ["SessionStart", "SessionEnd"]) {
    if (!document.hooks?.[event]) continue;
    document.hooks[event] = document.hooks[event].map((group) => ({
      ...group,
      hooks: group.hooks.filter((hook) => !hook.command?.replaceAll("\\", "/").includes(hookScript)),
    })).filter((group) => group.hooks.length);
  }
  document = withHooks(document, {
    agent: kind,
    matcher: kind === "claude",
    timeouts: { SessionStart: 15, SessionEnd: 3 },
  });
  const node = realpathSync.native(process.execPath).replaceAll("\\", "/");
  const engine = join(dirname(fileURLToPath(import.meta.url)), "vendor/revive.mjs").replaceAll("\\", "/");
  const command = `pwsh -NoProfile -NonInteractive -File "${hookScript}" -Agent ${kind} -Node "${node}"`;
  for (const event of ["SessionStart", "SessionEnd"]) {
    for (const group of document.hooks[event]) {
      for (const hook of group.hooks) {
        if (hook.command.includes(engine.replaceAll("/", "\\")) || hook.command.includes(engine)) {
          hook.command = command;
        }
      }
    }
  }
} else if (kind === "agy") {
  const hookScript = join(dirname(fileURLToPath(import.meta.url)), "hook.ps1").replaceAll("\\", "/");
  const node = realpathSync.native(process.execPath).replaceAll("\\", "/");
  const command = process.platform === "win32"
    ? `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command . '${hookScript.replaceAll("'", "''")}' -Agent agy -Node '${node.replaceAll("'", "''")}'`
    : `pwsh -NoProfile -NonInteractive -File '${hookScript.replaceAll("'", "'\"'\"'")}' -Agent agy -Node '${node.replaceAll("'", "'\"'\"'")}'`;
  document = withAgyHooks(document);
  for (const event of ["SessionStart", "Stop"]) {
    for (const hook of document.revive?.[event] ?? []) {
      hook.command = command;
    }
  }
} else {
  throw new Error("Expected runtime, programs, claude, codex or agy configuration.");
}
console.log(JSON.stringify(document, null, 2));

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IS_WIN, withAgyHooks, withHooks } from "./vendor/revive.mjs";

const [kind, path] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const node = realpathSync.native(process.execPath).replaceAll("\\", "/");
const hookScript = join(here, "hook.ps1").replaceAll("\\", "/");
const engine = join(here, "vendor/revive.mjs").replaceAll("\\", "/");
const shQuote = (word) => `'${word.replaceAll("'", `'"'"'`)}'`;
const posixHook = (agent) => `${shQuote(node)} ${shQuote(engine)} hook --agent ${agent}`;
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
  const command = IS_WIN
    ? `pwsh -NoProfile -NonInteractive -File "${hookScript}" -Agent ${kind} -Node "${node}"`
    : posixHook(kind);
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
  const command = IS_WIN
    ? `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command . '${hookScript.replaceAll("'", "''")}' -Agent agy -Node '${node.replaceAll("'", "''")}'`
    : `${posixHook("agy")} || printf '{}\\n'`;
  document = withAgyHooks(document);
  for (const event of ["SessionStart", "Stop"]) {
    for (const hook of document.revive?.[event] ?? []) {
      hook.command = command;
    }
  }
} else if (kind === "opencode") {
  if (document.plugins !== undefined && !Array.isArray(document.plugins)) {
    throw new Error("OpenCode cli.json must contain a plugins array.");
  }
  const pluginDir = join(here, "opencode").replaceAll("\\", "/");
  const enginePath = join(here, "vendor/revive.mjs").replaceAll("\\", "/");
  const isOurs = (entry) => {
    const target = typeof entry === "string" ? entry : entry?.package;
    return typeof target === "string" && /\/mods\/lazy-restore\/opencode\/?$/.test(target.replaceAll("\\", "/"));
  };
  document = {
    ...document,
    plugins: [
      ...(document.plugins ?? []).filter((entry) => !isOurs(entry)),
      { package: pluginDir, options: { node, engine: enginePath } },
    ],
  };
} else {
  throw new Error("Expected runtime, programs, claude, codex, agy or opencode configuration.");
}
console.log(JSON.stringify(document, null, 2));

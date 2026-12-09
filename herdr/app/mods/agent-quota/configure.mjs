import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CLAUDE_ORIGINAL = " | { : herdr-quota-original; ";
const CLAUDE_ORIGINAL_END = "; }";
const AGY_DEFAULTS = {
  $schema: "https://antigravity.google/schemas/v1/settings.json",
  agentMode: "auto",
  enableTerminalSandbox: true,
  effort: "medium",
  useG1Credits: true,
};

const [kind, path, ...flags] = process.argv.slice(2);
let document = {};
try {
  document = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const shQuote = (word) => `'${word.replaceAll("'", `'"'"'`)}'`;
const node = realpathSync.native(process.execPath);
const collector = (name) => `${shQuote(node)} ${shQuote(fileURLToPath(new URL(name, import.meta.url)))}`;

function claudeOriginal(command) {
  if (!command?.startsWith("herdr_quota_payload=")) return command;
  const offset = command.indexOf(CLAUDE_ORIGINAL);
  return offset >= 0 && command.endsWith(CLAUDE_ORIGINAL_END)
    ? command.slice(offset + CLAUDE_ORIGINAL.length, -CLAUDE_ORIGINAL_END.length)
    : null;
}

function agyOriginal(statusLine) {
  const command = statusLine ? String(statusLine.command ?? "") : "";
  if (/antigravity-statusline\.(?:ps1|mjs)/.test(command)) {
    const encoded = command.match(/(?:-ForwardCommandBase64|--forward-command-base64)\s+([A-Za-z0-9+/=]+)/)?.[1];
    return encoded ? Buffer.from(encoded, "base64").toString("utf8") : null;
  }
  return command && statusLine.enabled !== false ? command : null;
}

if (kind === "runtime") {
  document = { node };
} else if (kind === "claude") {
  const previous = flags.includes("--without-claude-hud") ? null : claudeOriginal(document.statusLine?.command);
  let command = `herdr_quota_payload="$(cat)"; printf '%s' "$herdr_quota_payload" | ${collector("claude-statusline.mjs")}`;
  if (previous) command += `; printf '%s' "$herdr_quota_payload"${CLAUDE_ORIGINAL}${previous}${CLAUDE_ORIGINAL_END}`;
  document.statusLine = { ...(document.statusLine ?? { type: "command" }), command };
} else if (kind === "agy") {
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const previous = agyOriginal(isObject(document.statusLine) ? document.statusLine : null);
  for (const [key, value] of Object.entries(AGY_DEFAULTS)) {
    if (!(key in document)) document[key] = value;
  }
  if (!isObject(document.statusLine)) document.statusLine = {};
  const statusLine = document.statusLine;
  statusLine.type = "command";
  statusLine.enabled = true;
  if (!previous) statusLine.stack_with_default = true;
  statusLine.command = collector("antigravity-statusline.mjs")
    + (previous ? ` --forward-command-base64 ${Buffer.from(previous, "utf8").toString("base64")}` : "");
} else {
  throw new Error("Expected runtime, claude or agy configuration.");
}
console.log(JSON.stringify(document, null, 2));

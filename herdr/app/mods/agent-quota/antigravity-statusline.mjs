import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FIVE_HOUR_KEYS = ["gemini-5h", "gemini_5h", "five_hour", "5h"];
const WEEKLY_KEYS = ["gemini-weekly", "gemini_weekly", "seven_day", "weekly"];
const FIVE_HOUR_NAME = /(^|[-_])(5h|five_hour)$/i;
const WEEKLY_NAME = /(^|[-_])(weekly|seven_day|7d)$/i;
const SIX_HOURS = 21_600;

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const RED = `${ESC}[31m`;
const GREEN = `${ESC}[32m`;
const YELLOW = `${ESC}[33m`;
const MAGENTA = `${ESC}[35m`;
const CYAN = `${ESC}[36m`;

const cache = fileURLToPath(new URL("../../data/agent-quota/antigravity.json", import.meta.url));
const temporary = `${cache}.${process.pid}.tmp`;

const finite = (value) => (value == null || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null);
const clampPercent = (value) => Math.min(100, Math.max(0, value));
const nowSeconds = () => Math.floor(Date.now() / 1000);

function selectBucket(quota, preferredKeys, fallbackName) {
  const usable = (bucket) => bucket != null && bucket.remaining_fraction != null;
  const preferred = preferredKeys.find((key) => usable(quota[key]));
  if (preferred) return quota[preferred];
  return Object.entries(quota).find(([name, bucket]) => fallbackName.test(name) && usable(bucket))?.[1] ?? null;
}

function resetSeconds(bucket) {
  if (typeof bucket.reset_time === "string" && bucket.reset_time) {
    const zoneless = /T[\d:.]+$/.test(bucket.reset_time);
    const parsed = Date.parse(zoneless ? `${bucket.reset_time}Z` : bucket.reset_time);
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000);
  }
  const seconds = finite(bucket.reset_in_seconds);
  return seconds != null && seconds >= 0 ? nowSeconds() + Math.round(seconds) : null;
}

function quotaWindow(bucket, minutes) {
  const remaining = bucket ? finite(bucket.remaining_fraction) : null;
  if (remaining == null) return null;
  return {
    minutes,
    usedPercent: Math.round(clampPercent((1 - remaining) * 100) * 10) / 10,
    resetsAt: resetSeconds(bucket),
  };
}

function quotaWindows(quota) {
  if (!quota || typeof quota !== "object") return [];
  let fiveHour = quotaWindow(selectBucket(quota, FIVE_HOUR_KEYS, FIVE_HOUR_NAME), 300);
  let weekly = quotaWindow(selectBucket(quota, WEEKLY_KEYS, WEEKLY_NAME), 10080);
  if (!fiveHour && !weekly) {
    const entries = Object.entries(quota);
    const ordered = [
      ...entries.filter(([name]) => /^gemini/i.test(name)),
      ...entries.filter(([name]) => !/^gemini/i.test(name)),
    ];
    for (const [, bucket] of ordered) {
      const candidate = quotaWindow(bucket, 10080);
      if (!candidate) continue;
      const remainingSeconds = candidate.resetsAt == null ? null : candidate.resetsAt - nowSeconds();
      if (remainingSeconds != null && remainingSeconds > 0 && remainingSeconds <= SIX_HOURS && !fiveHour) {
        fiveHour = { ...candidate, minutes: 300 };
      } else if (!weekly) {
        weekly = candidate;
      }
    }
  }
  return [fiveHour, weekly].filter(Boolean);
}

function formatTokens(count) {
  const value = Math.max(0, count);
  if (Math.abs(value - 1_048_576) < 1) return "1M";
  if (Math.abs(value - 2_097_152) < 1) return "2M";
  if (value >= 1_000_000) {
    const millions = Math.round(value / 100_000) / 10;
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return `${Math.round(value)}`;
}

function contextPercent(context) {
  if (!context) return null;
  if (context.used_percentage != null) {
    const used = finite(context.used_percentage);
    return used == null ? null : clampPercent(used);
  }
  const size = finite(context.context_window_size);
  if (!size || size <= 0) return null;
  const total = (finite(context.total_input_tokens) ?? 0) + (finite(context.total_output_tokens) ?? 0);
  return total > 0 ? clampPercent((total / size) * 100) : null;
}

function statusLine(data) {
  if (!data) return "";
  const effort = data.model?.effort ? String(data.model.effort) : "";
  let model = data.model ? String(data.model.display_name || data.model.id || "") : "";
  if (model && effort) {
    const escaped = effort.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    model = model.replace(new RegExp(`\\s*\\(${escaped}\\)\\s*$`, "i"), "").trim();
  }
  const columns = Math.round(finite(data.terminal_width) ?? 0);
  const compact = columns > 0 && columns < 72;

  const parts = [];
  if (model) parts.push(`${CYAN}${BOLD}${model}${RESET}`);
  if (effort) parts.push(compact ? `${MAGENTA}${effort}${RESET}` : `${DIM}effort${RESET} ${MAGENTA}${effort}${RESET}`);
  if (!compact) {
    const modes = [];
    if (data.cycle_mode) modes.push(`${DIM}${data.cycle_mode}${RESET}`);
    if (data.sandbox?.enabled === true) modes.push(`${CYAN}sandbox${RESET}`);
    if (modes.length) parts.push(modes.join(` ${DIM}·${RESET} `));
  }

  const context = data.context_window;
  const used = contextPercent(context);
  if (used == null) {
    parts.push(`${DIM}ctx --${RESET}`);
  } else {
    const color = used > 85 ? RED : used > 60 ? YELLOW : GREEN;
    const percent = `${used.toFixed(1)}%`;
    if (compact) {
      parts.push(`${DIM}ctx${RESET} ${color}${percent}${RESET}`);
    } else {
      const filled = Math.min(10, Math.max(0, Math.round(used / 10)));
      const bar = "█".repeat(filled) + "░".repeat(10 - filled);
      const size = finite(context.context_window_size);
      const tokens = size > 0 ? ` ${DIM}(${formatTokens(Math.round((used / 100) * size))}/${formatTokens(size)})${RESET}` : "";
      parts.push(`${DIM}ctx${RESET} ${color}[${bar}] ${percent}${RESET}${tokens}`);
    }
  }
  if (!compact && data.vcs?.branch) parts.push(`${DIM}${data.vcs.branch}${RESET}`);
  return parts.join(` ${DIM}|${RESET} `);
}

function saveSnapshot(payload) {
  const windows = quotaWindows(payload.quota);
  if (!windows.length) return;
  mkdirSync(dirname(cache), { recursive: true });
  try {
    writeFileSync(temporary, JSON.stringify({ at: Date.now(), plan: payload.plan_tier ? String(payload.plan_tier) : null, windows }));
    renameSync(temporary, cache);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const flag = process.argv.indexOf("--forward-command-base64");
const forward = flag >= 0 ? Buffer.from(process.argv[flag + 1] ?? "", "base64").toString("utf8") : null;
const raw = readFileSync(0, "utf8");
let payload = null;
try {
  if (raw) {
    payload = JSON.parse(raw);
    saveSnapshot(payload);
  }
} catch (error) {
  if (!forward) throw error;
}

if (forward) {
  const child = spawn("/bin/sh", ["-c", forward], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.end(raw);
  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
} else {
  const line = statusLine(payload);
  if (line) process.stdout.write(`${line}\n`);
}

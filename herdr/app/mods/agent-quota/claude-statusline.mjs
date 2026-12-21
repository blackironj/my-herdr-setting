import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const cache = fileURLToPath(new URL("../../data/agent-quota/claude.json", import.meta.url));
const temporary = `${cache}.${process.pid}.tmp`;

function readCachedWindows() {
  try {
    const windows = JSON.parse(readFileSync(cache, "utf8")).windows;
    return Array.isArray(windows) ? windows : [];
  } catch {
    return [];
  }
}

// Every Claude Code session reports the limits from its own last API response, so an idle
// session repeats older numbers. Within one window usage only grows, and a later reset is a newer window.
function isNewer(incoming, cached) {
  const incomingReset = incoming.resetsAt ?? 0;
  const cachedReset = cached.resetsAt ?? 0;
  return incomingReset !== cachedReset ? incomingReset > cachedReset : incoming.usedPercent >= cached.usedPercent;
}

const payload = JSON.parse(readFileSync(0, "utf8"));
const reported = [["five_hour", 300], ["seven_day", 10080]].flatMap(([period, minutes]) => {
  const window = payload.rate_limits?.[period];
  return window?.used_percentage == null
    ? []
    : [{ minutes, usedPercent: window.used_percentage, resetsAt: window.resets_at ?? null }];
});
if (reported.length) {
  const cached = readCachedWindows();
  const windows = [300, 10080].flatMap((minutes) => {
    const incoming = reported.find((window) => window.minutes === minutes);
    const previous = cached.find((window) => window.minutes === minutes);
    const kept = incoming && (!previous || isNewer(incoming, previous)) ? incoming : previous;
    return kept ? [kept] : [];
  });
  mkdirSync(dirname(cache), { recursive: true });
  try {
    writeFileSync(temporary, JSON.stringify({ at: Date.now(), windows }));
    renameSync(temporary, cache);
  } finally {
    rmSync(temporary, { force: true });
  }
}

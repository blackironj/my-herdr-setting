import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const cache = fileURLToPath(new URL("../../data/agent-quota/claude.json", import.meta.url));
const temporary = `${cache}.${process.pid}.tmp`;

const payload = JSON.parse(readFileSync(0, "utf8"));
const windows = [["five_hour", 300], ["seven_day", 10080]].flatMap(([period, minutes]) => {
  const window = payload.rate_limits?.[period];
  return window?.used_percentage == null
    ? []
    : [{ minutes, usedPercent: window.used_percentage, resetsAt: window.resets_at ?? null }];
});
if (windows.length) {
  mkdirSync(dirname(cache), { recursive: true });
  try {
    writeFileSync(temporary, JSON.stringify({ at: Date.now(), windows }));
    renameSync(temporary, cache);
  } finally {
    rmSync(temporary, { force: true });
  }
}

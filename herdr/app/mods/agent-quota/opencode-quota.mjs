import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const { stdout } = await run("opencode", ["api", "get", "/api/experimental/usage/limits"], {
  timeout: 25_000,
  maxBuffer: 1024 * 1024,
  windowsHide: true,
});
const response = JSON.parse(stdout);
const go = response?.data?.go;
const windows = [];
for (const [minutes, meter] of [[300, go?.rolling], [10080, go?.weekly], [43200, go?.monthly]]) {
  if (!meter || typeof meter.percent !== "number" || typeof meter.resetsAt !== "number") continue;
  windows.push({
    minutes,
    usedPercent: meter.percent,
    resetsAt: Math.floor(meter.resetsAt / 1000),
  });
}
process.stdout.write(JSON.stringify({ at: Date.now(), plan: go ? "Go" : null, windows }));

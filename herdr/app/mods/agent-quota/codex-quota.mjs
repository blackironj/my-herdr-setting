import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const TIMEOUT_MS = 15_000;

const codex = spawn("codex", ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "ignore"] });
const stopped = new Promise((_, reject) => {
  codex.once("error", reject);
  codex.once("exit", () => reject(new Error("Codex app-server exited before answering.")));
  setTimeout(() => reject(new Error("Codex quota request timed out.")), TIMEOUT_MS).unref();
});
const replies = new Map();
createInterface({ input: codex.stdout }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  replies.get(message.id)?.(message);
});

const send = (message) => codex.stdin.write(`${JSON.stringify(message)}\n`);
const call = (id, method, params) => Promise.race([
  stopped,
  new Promise((resolve, reject) => {
    replies.set(id, (message) => (message.error ? reject(new Error("Codex rejected the quota request.")) : resolve(message.result)));
    send({ id, method, ...(params && { params }) });
  }),
]);

try {
  await call(1, "initialize", { clientInfo: { name: "herdr_agent_quota", version: "1.0.0" } });
  send({ method: "initialized" });
  const quota = await call(2, "account/rateLimits/read");
  const bucket = quota.rateLimitsByLimitId?.codex ?? quota.rateLimits;
  const windows = [bucket?.primary, bucket?.secondary]
    .filter((window) => window?.usedPercent != null)
    .map((window) => ({ minutes: window.windowDurationMins, usedPercent: window.usedPercent, resetsAt: window.resetsAt }));
  process.stdout.write(JSON.stringify({ at: Date.now(), plan: bucket?.planType || quota.rateLimits?.planType || null, windows }));
} finally {
  codex.stdin.end();
  const kill = setTimeout(() => codex.kill(), 750);
  codex.once("exit", () => clearTimeout(kill));
}

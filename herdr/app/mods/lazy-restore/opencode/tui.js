import { spawn } from "node:child_process";

const AGENT = "opencode";
const HOOK_TIMEOUT_MS = 10_000;

function runHook({ node, engine }, payload) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(node, [engine, "hook", "--agent", AGENT], {
        env: process.env,
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      });
    } catch {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish();
    }, HOOK_TIMEOUT_MS);
    child.once("error", finish);
    child.once("exit", finish);
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

export default {
  id: "herdr.lazy-restore",
  setup(ctx) {
    const node = ctx.options?.node;
    const engine = ctx.options?.engine;
    if (!node || !engine || !process.env.HC_TERMINAL_ID) return;

    let currentSession = "";
    let currentSignature = "";
    let queue = Promise.resolve();
    const send = (payload) => {
      queue = queue.then(() => runHook({ node, engine }, payload));
      return queue;
    };
    const select = (sessionID) => {
      const cwd = ctx.data.session.get(sessionID)?.location?.directory
        ?? ctx.location?.directory
        ?? process.cwd();
      const signature = JSON.stringify([sessionID, cwd]);
      if (signature === currentSignature) return;
      currentSignature = signature;
      currentSession = sessionID;
      void send({ hook_event_name: "SessionStart", session_id: sessionID, cwd });
    };

    const unregister = ctx.ui.slot({
      append: "session.composer.top",
      render: ({ sessionID }) => {
        select(sessionID);
        return null;
      },
    });

    return async () => {
      try { unregister?.(); } catch {}
      if (currentSession) {
        await send({ hook_event_name: "SessionEnd", session_id: currentSession, reason: "exit" });
      }
    };
  },
};

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, machines, panes, readTextFile, run, shared, spaces, terminals, theme, window } from "herdr";

const REMOTE_SCRIPT_REL = ".config/herdr-wsl-revive/revive-wsl.py";
const SUPPORTED_AGENTS = new Set(["claude", "codex", "agy", "opencode"]);
const SHELL_NAMES = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "mksh", "pwsh", "powershell", "cmd"]);
const AGENT_BINS = {
  claude: new Set(["claude"]),
  codex: new Set(["codex"]),
  agy: new Set(["agy", "antigravity"]),
  opencode: new Set(["opencode"]),
};
const AGENT_APPS = {
  claude: new Set(["claude", "claude-code"]),
  codex: new Set(["codex"]),
  agy: new Set(["agy", "antigravity"]),
  opencode: new Set(["opencode"]),
};

function baseWord(word) {
  return String(word ?? "")
    .replace(/.*[/\\]/, "")
    .replace(/^-/, "")
    .replace(/\.(?:exe|cmd|bat|com)$/i, "")
    .toLowerCase();
}

function isClearlyRunning(terminal) {
  const recAgent = terminal?.labels?.["revive.agent"];
  if (!recAgent || !SUPPORTED_AGENTS.has(recAgent)) return false;
  const fg = terminal.foreground;
  if (!fg?.pid || !terminal.pid || fg.pid === terminal.pid) return false;
  const argv = Array.isArray(fg.argv) ? fg.argv : [];
  for (const word of argv.slice(0, 2)) {
    if (AGENT_BINS[recAgent]?.has(baseWord(word))) return true;
  }
  const app = String(terminal.status?.app ?? "").toLowerCase();
  return Boolean(app && AGENT_APPS[recAgent]?.has(app) && !SHELL_NAMES.has(baseWord(argv[0])));
}

function stripMachine(address, machine) {
  if (!machine) return address;
  const prefix = `${machine}/`;
  return address.startsWith(prefix) ? address.slice(prefix.length) : address;
}

function qualifyAddress(address, machine) {
  if (!machine) return address;
  const prefix = `${machine}/`;
  return address.startsWith(prefix) ? address : `${prefix}${address}`;
}

export default class LazyRestore extends View {
  init(_props, cx) {
    this.busy = new Set();
    this.signature = "";
    this.failures = new Map();
    this.attempted = new Set();
    this.messages = new Map();
    this.remoteHomes = {};
    this.unsupportedMachines = new Set();
    if (checking()) return;
    this.scan(cx);
    cx.timer.every(5000, (cx) => this.scan(cx));
  }

  targets() {
    const space = spaces().find((space) => space.active);
    if (!space) return { space: null, machine: null, addresses: [] };
    const machine = space.machine ?? null;
    if (machine && this.unsupportedMachines.has(machine)) {
      return { space: space.id, machine, addresses: [] };
    }
    if (machine && typeof machines === "function" && !machines().some((m) => m.name === machine && m.layout === "ready")) {
      return { space: space.id, machine, addresses: [] };
    }
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    const addresses = panes()
      .filter((pane) => pane.terminal && tabs.has(pane.tab))
      .map((pane) => pane.terminal);
    return { space: space.id, machine, addresses };
  }

  async resolveRemoteHome(machine) {
    if (this.remoteHomes[machine]) return this.remoteHomes[machine];
    const fromContexts = (shared("my.contexts")?.items ?? []).find((c) => c.machine === machine)?.home;
    if (fromContexts) {
      this.remoteHomes[machine] = fromContexts;
      return fromContexts;
    }
    try {
      const res = await exec("sh", ["-c", 'printf "%s" "$HOME"'], { on: machine, timeout: 5_000 });
      const dir = res.stdout?.trim();
      if (res.code === 0 && dir) {
        this.remoteHomes[machine] = dir;
        return dir;
      }
    } catch {}
    return null;
  }

  scan(cx) {
    if (checking() || !window()?.visible) return;
    const { space, machine, addresses } = this.targets();
    if (!addresses.length || this.busy.has(space)) return;
    const known = terminals().filter(
      (terminal) => addresses.includes(terminal.address) && terminal.labels?.["revive.session"],
    );
    const signature = JSON.stringify([
      machine,
      known.map((terminal) => [
        terminal.address,
        terminal.pid,
        terminal.foreground?.pid,
        terminal.foreground?.argv?.[0],
        terminal.status?.app,
        terminal.labels,
      ]),
    ]);
    if (signature === this.signature) return;
    this.signature = signature;
    if (!known.length) return;
    let clearedFailure = false;
    for (const terminal of known) {
      if (isClearlyRunning(terminal) && this.failures.delete(terminal.address)) {
        clearedFailure = true;
      }
    }
    if (known.every((terminal) => isClearlyRunning(terminal))) {
      if (clearedFailure) cx.notify();
      return;
    }
    this.busy.add(space);
    cx.spawn(async (cx) => {
      try {
        const result = await this.command(["list"], machine);
        if (!result) return;
        const focusedTerminal = panes().find((pane) => pane.focused && pane.terminal)?.terminal ?? null;
        const rawEntries = [...(result.entries ?? [])];
        if (focusedTerminal) {
          const focusedIndex = rawEntries.findIndex((item) => qualifyAddress(item.address, machine) === focusedTerminal);
          if (focusedIndex > 0) {
            const [focusedEntry] = rawEntries.splice(focusedIndex, 1);
            rawEntries.unshift(focusedEntry);
          }
        }
        for (const rawEntry of rawEntries) {
          if (!window()?.visible) break;
          const address = qualifyAddress(rawEntry.address, machine);
          const entry = { ...rawEntry, address, localAddress: rawEntry.address, machine };
          const currentTargets = this.targets();
          if (currentTargets.machine !== machine || !currentTargets.addresses.includes(address)) continue;
          if (entry.state === "running") this.failures.delete(address);
          if (entry.restoreFailure) {
            this.failures.set(address, { entry, message: entry.restoreFailure });
            continue;
          }
          if (
            entry.state !== "lost" ||
            !entry.rec?.auto ||
            entry.unrecorded ||
            !SUPPORTED_AGENTS.has(entry.rec.agent)
          ) {
            continue;
          }
          const key = JSON.stringify([address, entry.pid, entry.shellSince, entry.rec.session]);
          if (this.attempted.has(key)) continue;
          this.attempted.add(key);
          this.messages.set(space, machine ? `Restoring ${machine} session…` : "Restoring session…");
          cx.notify();
          const restored = await this.command(
            ["restore", stripMachine(address, machine), entry.rec.session],
            machine,
          );
          if (restored?.status === "failed") {
            this.failures.set(address, { entry, message: restored.message });
          }
        }
      } catch {
        this.messages.set(space, "Session restore unavailable");
        this.signature = "";
        return;
      } finally {
        this.busy.delete(space);
        cx.notify();
      }
      this.messages.delete(space);
      cx.notify();
    });
  }

  async command(args, machine = null) {
    if (machine) {
      const dir = await this.resolveRemoteHome(machine);
      if (!dir) return null;
      const script = `${dir}/${REMOTE_SCRIPT_REL}`;
      const result = await exec("python3", [script, ...args], { on: machine, timeout: 150_000 });
      if (result.code !== 0) {
        if (/No such file or directory|can't open file/i.test(result.stderr ?? "")) {
          this.unsupportedMachines.add(machine);
          return null;
        }
        throw new Error(result.stderr || "Remote session restore helper failed.");
      }
      return JSON.parse(result.stdout);
    }
    if (!this.node) {
      const runtime = await readTextFile(appHome() + "/data/lazy-restore/runtime.json");
      this.node = JSON.parse(runtime).node;
    }
    const result = await exec(this.node, [appHome() + "/mods/lazy-restore/restore.mjs", ...args], {
      timeout: 150_000,
    });
    if (result.code !== 0) throw new Error(result.stderr || "Session restore helper failed.");
    return JSON.parse(result.stdout);
  }

  retry(cx) {
    const { space, machine, addresses } = this.targets();
    const failure = [...this.failures.values()].find(({ entry }) => addresses.includes(entry.address));
    if (!failure || this.busy.has(space)) return;
    this.busy.add(space);
    cx.spawn(async (cx) => {
      try {
        const { entry } = failure;
        const targetMachine = entry.machine ?? machine;
        const result = await this.command(
          ["restore", stripMachine(entry.address, targetMachine), entry.rec.session, "retry"],
          targetMachine,
        );
        if (result?.status === "restored") this.failures.delete(entry.address);
        else if (result?.status === "failed") {
          this.failures.set(entry.address, { entry, message: result.message });
        }
      } catch {
        this.messages.set(space, "Session restore unavailable");
      } finally {
        this.busy.delete(space);
        cx.notify();
      }
    });
  }

  render(cx) {
    this.scan(cx);
    const t = theme();
    const { space, addresses } = this.targets();
    const message = this.messages.get(space) ?? "";
    const failed = [...this.failures.values()].some(({ entry }) => addresses.includes(entry.address));
    const height = message || failed ? 22 : 0;
    if (!checking() && height !== this.height) {
      this.height = height;
      run("layout.resize", { id: "lazy-restore", px: height });
    }
    return h_flex()
      .size_full()
      .px(12)
      .items_center()
      .gap(8)
      .text_size(11)
      .text_color(t.muted)
      .child(div().flex_1().truncate().child(message || (failed ? "Session restore failed" : "")))
      .when(failed && !this.busy.has(space), (row) =>
        row.child(
          div()
            .id("retry")
            .text_color(t.accent)
            .cursor_pointer()
            .on_click((_event, cx) => this.retry(cx))
            .child("Retry"),
        ),
      );
  }
}

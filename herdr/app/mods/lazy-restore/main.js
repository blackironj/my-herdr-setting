import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, panes, readTextFile, run, spaces, terminals, theme, window } from "herdr";

export default class LazyRestore extends View {
  init(_props, cx) {
    this.busy = false;
    this.signature = "";
    this.failures = new Map();
    this.attempted = new Set();
    this.message = "";
    this.scan(cx);
    cx.timer.every(5000, (cx) => this.scan(cx));
  }

  targets() {
    const space = spaces().find((space) => space.active);
    if (!space || space.machine) return [];
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    return panes().filter((pane) => pane.terminal && tabs.has(pane.tab))
      .map((pane) => pane.terminal);
  }

  scan(cx) {
    if (checking() || !window()?.visible || this.busy) return;
    const targets = this.targets();
    const known = terminals().filter((terminal) => targets.includes(terminal.address)
      && terminal.labels?.["revive.session"]);
    const signature = JSON.stringify(known.map((terminal) => [terminal.address, terminal.pid,
      terminal.foreground?.pid, terminal.labels]));
    if (signature === this.signature) return;
    this.signature = signature;
    if (!known.length) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const result = await this.command(["list"]);
        for (const entry of result.entries) {
          if (!window()?.visible) break;
          if (!this.targets().includes(entry.address)) continue;
          if (entry.state === "running") this.failures.delete(entry.address);
          if (entry.restoreFailure) {
            this.failures.set(entry.address, { entry, message: entry.restoreFailure });
            continue;
          }
          if (entry.state !== "lost" || !entry.rec.auto || entry.unrecorded
            || !["claude", "codex", "agy"].includes(entry.rec.agent)) continue;
          const key = JSON.stringify([entry.address, entry.pid, entry.shellSince, entry.rec.session]);
          if (this.attempted.has(key)) continue;
          this.attempted.add(key);
          this.message = "Restoring session…";
          cx.notify();
          const restored = await this.command(["restore", entry.address, entry.rec.session]);
          if (restored.status === "failed") this.failures.set(entry.address, { entry, message: restored.message });
        }
      } catch {
        this.message = "Session restore unavailable";
        this.signature = "";
        return;
      } finally {
        this.busy = false;
        cx.notify();
      }
      this.message = "";
      cx.notify();
    });
  }

  async command(args) {
    if (!this.node) {
      const runtime = await readTextFile(appHome() + "/data/lazy-restore/runtime.json");
      this.node = JSON.parse(runtime).node;
    }
    const result = await exec(this.node, [appHome() + "/mods/lazy-restore/restore.mjs", ...args], { timeout: 150_000 });
    if (result.code !== 0) throw new Error(result.stderr || "Session restore helper failed.");
    return JSON.parse(result.stdout);
  }

  retry(cx) {
    const failure = [...this.failures.values()].find(({ entry }) => this.targets().includes(entry.address));
    if (!failure || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const { entry } = failure;
        const result = await this.command(["restore", entry.address, entry.rec.session, "retry"]);
        if (result.status === "restored") this.failures.delete(entry.address);
        else if (result.status === "failed") this.failures.set(entry.address, { entry, message: result.message });
      } catch {
        this.message = "Session restore unavailable";
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    this.scan(cx);
    const t = theme();
    const failed = [...this.failures.values()].some(({ entry }) => this.targets().includes(entry.address));
    const height = this.message || failed ? 22 : 0;
    if (!checking() && height !== this.height) {
      this.height = height;
      run("layout.resize", { id: "lazy-restore", px: height });
    }
    return h_flex().size_full().px(12).items_center().gap(8).text_size(11).text_color(t.muted)
      .child(div().flex_1().truncate().child(this.message || (failed ? "Session restore failed" : "")))
      .when(failed && !this.busy, (row) => row.child(div().id("retry").text_color(t.accent)
        .cursor_pointer().on_click((_event, cx) => this.retry(cx)).child("Retry")));
  }
}

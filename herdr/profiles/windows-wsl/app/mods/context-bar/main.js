import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  hc,
  layout,
  machines,
  nextCommand,
  readTextFile,
  run,
  setShared,
  setWindowTitle,
  shared,
  spaces,
  terminals,
  theme,
} from "herdr";

const KEEPALIVE = "wsl-keepalive";
const NUDGE_EVERY = 15_000;
const CONTEXTS = ["all", "indiv", "work"];

const ENV_META = {
  all: { dot: null, label: "All" },
  indiv: { dot: "#60a5fa", label: "Indiv" },
  work: { dot: "#e3814f", label: "Work" },
};

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function isWorkSpace(space) {
  return Boolean(space?.machine);
}

function agentMachine(agent, spaceById) {
  const space = spaceById.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

async function detectDefaultDistro() {
  try {
    const result = await exec("wsl.exe", ["-l", "-v"]);
    const text = result.stdout.replaceAll("\u0000", "").replaceAll("\ufeff", "");
    const row = text.split(/\r?\n/).find((line) => line.trim().startsWith("*"));
    return row?.trim().slice(1).trim().split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

export default class ContextBar extends View {
  init(_props, cx) {
    this.width = 280;
    this.machine = "wsl";
    this.distro = "Ubuntu";
    this.wslHome = null;
    this.why = null;
    this.lastNudge = 0;
    this.launched = 0;
    this.lastTitle = null;
    this.lastSpaceByCtx = { indiv: null, work: null };

    const saved = localStorage.getItem("my.context");
    const current = shared("my.context");
    if (!CONTEXTS.includes(current)) {
      setShared("my.context", CONTEXTS.includes(saved) ? saved : "all");
    }

    if (checking()) return;

    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${appHome()}/mods/context-bar/config.json`);
        if (raw) {
          const cfg = JSON.parse(raw);
          if (cfg.machine) this.machine = cfg.machine;
          if (cfg.distro) this.distro = cfg.distro;
          if (cfg.wslHome) this.wslHome = cfg.wslHome;
        }
      } catch {
        // Keep defaults when config.json does not exist yet.
      }
      if (!this.distro) this.distro = (await detectDefaultDistro()) ?? "Ubuntu";
      setShared("my.wsl", {
        machine: this.machine,
        distro: this.distro,
        wslHome: this.wslHome,
      });
      this.keepAlive();
      cx.notify();
    });

    cx.timer.every(5000, (cx) => this.health(cx));
    cx.timer.every(1000, () => this.syncWindowTitle());

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "all") this.selectContext("all", cx);
        else if (cmd === "indiv") this.selectContext("indiv", cx);
        else if (cmd === "work") this.selectContext("work", cx);
        else if (cmd === "toggle") this.toggleWorkIndiv(cx);
        else if (cmd === "new-wsl-space") this.newWslSpace();
        else if (cmd === "new-win-space") this.newWinSpace();
        else if (cmd === "reconnect") this.wake(cx, true);
        cx.notify();
      }
    });
  }

  context() {
    const value = shared("my.context");
    return CONTEXTS.includes(value) ? value : "all";
  }

  wslState() {
    return machines().find((m) => m.name === this.machine)?.layout ?? "missing";
  }

  selectContext(mode, cx) {
    if (!CONTEXTS.includes(mode)) return;
    setShared("my.context", mode);
    try {
      localStorage.setItem("my.context", mode);
    } catch {}
    if (mode !== "all") {
      const sp = spaces();
      const active = sp.find((s) => s.active);
      const wantWork = mode === "work";
      if (!active || isWorkSpace(active) !== wantWork) {
        const remembered = this.lastSpaceByCtx[mode];
        const target =
          sp.find((s) => s.id === remembered && isWorkSpace(s) === wantWork) ??
          sp.find((s) => isWorkSpace(s) === wantWork);
        if (target) run("space.select", { id: target.id });
      }
    }
    this.syncWindowTitle();
    cx?.notify();
  }

  toggleWorkIndiv(cx) {
    const current = this.context();
    if (current === "work") {
      this.selectContext("indiv", cx);
      return;
    }
    if (current === "indiv") {
      this.selectContext("work", cx);
      return;
    }
    const active = spaces().find((s) => s.active);
    this.selectContext(isWorkSpace(active) ? "indiv" : "work", cx);
  }

  newWslSpace() {
    if (this.wslState() !== "ready") return;
    setShared("my.context", "work");
    try {
      localStorage.setItem("my.context", "work");
    } catch {}
    run("space.new", { machine: this.machine });
  }

  newWinSpace() {
    setShared("my.context", "indiv");
    try {
      localStorage.setItem("my.context", "indiv");
    } catch {}
    run("space.new", { machine: "" });
  }

  health(cx) {
    if (this.wslState() !== "missing") this.keepAlive();
    if (this.wslState() === "unavailable") this.wake(cx, false);
    else if (this.why) {
      this.why = null;
      cx.notify();
    }
  }

  keepAlive() {
    if (terminals().some((t) => t.name === KEEPALIVE && t.state === "live")) return false;
    if (Date.now() - this.launched < 10_000) return false;
    this.launched = Date.now();
    hc([
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--rm",
      "--name",
      KEEPALIVE,
      "--label",
      "wsl.role=keepalive",
      "wsl.exe",
      ...(this.distro ? ["-d", this.distro] : []),
      "--",
      "sleep",
      "infinity",
    ]).catch(() => {});
    return true;
  }

  wake(cx, immediate) {
    const now = Date.now();
    if (!immediate && now - this.lastNudge < NUDGE_EVERY) return;
    this.lastNudge = now;
    this.keepAlive();
    cx.spawn(async (cx) => {
      try {
        await hc(["exec", "--on", this.machine, "true"]);
        const res = await hc(["machine", "ls", "--json"]);
        const info = (JSON.parse(res.stdout).machines ?? []).find((m) => m.name === this.machine);
        this.why = info && info.state !== "connected" ? (info.why || info.state.replace(/_/g, " ")) : null;
      } catch (err) {
        this.why = String(err?.message ?? err);
      }
      cx.notify();
    });
  }

  syncWindowTitle() {
    const sp = spaces();
    const active = sp.find((s) => s.active);
    if (active) {
      this.lastSpaceByCtx[isWorkSpace(active) ? "work" : "indiv"] = active.id;
    }
    const allAgents = agents();
    const blocked = allAgents.filter((a) => a.status === "blocked").length;
    const done = allAgents.filter((a) => a.status === "done").length;
    const alertPrefix = blocked > 0 ? `(!${blocked}) ` : done > 0 ? `(✓${done}) ` : "";
    const tag = active
      ? isWorkSpace(active)
        ? "[Work · WSL]"
        : "[Indiv · Win]"
      : this.context() === "work"
        ? "[Work · WSL]"
        : "[Indiv · Win]";
    const spacePart = active?.name ? ` ${active.name}` : "";
    const next = `${alertPrefix}${tag}${spacePart} — Herdr`;
    if (next !== this.lastTitle) {
      this.lastTitle = next;
      setWindowTitle(next);
    }
  }

  alertCounts() {
    const sp = spaces();
    const spaceById = new Map(sp.map((s) => [s.id, s]));
    const counts = {
      indiv: { blocked: 0, done: 0 },
      work: { blocked: 0, done: 0 },
    };
    for (const a of agents()) {
      const bucket = agentMachine(a, spaceById) ? "work" : "indiv";
      if (a.status === "blocked") counts[bucket].blocked += 1;
      else if (a.status === "done") counts[bucket].done += 1;
    }
    return counts;
  }

  countPill(count, color) {
    if (count <= 0) return null;
    return div()
      .flex_none()
      .px(5)
      .h(16)
      .rounded(5)
      .bg(`${color}26`)
      .text_size(10)
      .font_medium()
      .text_color(color)
      .flex()
      .items_center()
      .justify_center()
      .child(String(count));
  }

  segment(mode, counts, activeMode, wslStatus, t) {
    const meta = ENV_META[mode];
    const active = activeMode === mode;
    const blocked = mode === "all" ? 0 : counts[mode].blocked;
    const done = mode === "all" ? 0 : counts[mode].done;
    const wslOffline = mode === "work" && wslStatus === "unavailable";
    const dotColor = wslOffline ? t.blocked : meta.dot;
    const tip =
      mode === "work"
        ? `Work · WSL (${this.distro || this.machine} · ${wslStatus}) — Alt+Shift+W`
        : mode === "indiv"
          ? "Indiv · Windows — Alt+Shift+I"
          : "All environments — Alt+Shift+A";

    return h_flex()
      .id(`ctx-seg-${mode}`)
      .flex_1()
      .min_w(0)
      .h(26)
      .px(8)
      .gap(6)
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .tooltip(tip)
      .when(active, (el) => el.bg(t.selected))
      .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        if (wslOffline && active) {
          this.wake(cx, true);
          return;
        }
        this.selectContext(mode, cx);
      })
      .when(Boolean(dotColor), (el) =>
        el.child(
          div()
            .size(6)
            .rounded(3)
            .flex_none()
            .bg(dotColor),
        ),
      )
      .child(
        div()
          .text_size(12)
          .font_medium()
          .text_color(active ? t.foreground : t.dim)
          .child(meta.label),
      )
      .when(blocked > 0, (el) => el.child(this.countPill(blocked, t.blocked)))
      .when(blocked === 0 && done > 0 && !active, (el) => el.child(this.countPill(done, t.done)));
  }

  render() {
    const t = theme();
    const activeMode = this.context();
    const counts = this.alertCounts();
    const wslStatus = this.wslState();
    const collapsed = (this.width ?? findNode(layout(), "sidebar")?.size?.px ?? 280) < 160;

    const root = v_flex()
      .id("context-bar-root")
      .size_full()
      .bg(t.chrome)
      .justify_center()
      .on_size_change((size, cx) => {
        if (Math.abs((this.width ?? 0) - size.width) > 4) {
          this.width = size.width;
          cx.notify();
        }
      });

    if (collapsed) {
      const target = activeMode === "work" ? "work" : "indiv";
      const next = target === "work" ? "indiv" : "work";
      const meta = ENV_META[target];
      const otherBlocked = counts[next].blocked > 0;
      return root.items_center().child(
        h_flex()
          .id("ctx-rail-toggle")
          .relative()
          .size(28)
          .rounded(6)
          .items_center()
          .justify_center()
          .cursor_pointer()
          .tooltip(`${meta.label} — switch to ${ENV_META[next].label}`)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.selectContext(next, cx))
          .child(div().size(8).rounded(4).bg(meta.dot ?? t.accent))
          .when(otherBlocked, (el) =>
            el.child(div().absolute().top(3).right(3).size(5).rounded(3).bg(t.blocked)),
          ),
      );
    }

    return root.px(8).child(
      h_flex()
        .w_full()
        .gap(2)
        .items_center()
        .child(this.segment("all", counts, activeMode, wslStatus, t))
        .child(this.segment("indiv", counts, activeMode, wslStatus, t))
        .child(this.segment("work", counts, activeMode, wslStatus, t)),
    );
  }
}

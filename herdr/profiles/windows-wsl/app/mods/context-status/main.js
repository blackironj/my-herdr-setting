import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, keys, run, setShared, shared, spaces, theme, window } from "herdr";

const ENV_META = {
  work: { dot: "#e3814f", bg: "#e3814f22", text: "#e3814f", label: "Work · WSL" },
  indiv: { dot: "#60a5fa", bg: "#60a5fa1e", text: "#60a5fa", label: "Indiv · Win" },
};

function elapsed(since, now) {
  if (!since) return "";
  const mins = Math.floor((now - since) / 60_000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h`;
}

function agentIsWork(agent, spaceById) {
  const space = spaceById.get(agent.space);
  if (space) return Boolean(space.machine);
  return agent.address.includes("/");
}

function jumpToAgent(agent, isWork) {
  const ctx = shared("my.context");
  if ((ctx === "work" && !isWork) || (ctx === "indiv" && isWork)) {
    const next = isWork ? "work" : "indiv";
    setShared("my.context", next);
    try {
      localStorage.setItem("my.context", next);
    } catch {}
  }
  run("pane.focus", { pane: agent.pane });
}

export default class ContextStatus extends View {
  init(_props, cx) {
    cx.timer.every(15_000, (cx) => cx.notify());
  }

  envPill(activeSpace) {
    const isWork = Boolean(activeSpace?.machine);
    const style = isWork ? ENV_META.work : ENV_META.indiv;
    const distro = shared("my.wsl")?.distro;
    const text = isWork && distro ? `${style.label} (${distro})` : style.label;
    return h_flex()
      .id("status-env-pill")
      .flex_none()
      .h(19)
      .px(7)
      .gap(5)
      .items_center()
      .rounded(5)
      .bg(style.bg)
      .cursor_pointer()
      .tooltip("Switch Work / Indiv (Alt+W)")
      .on_click(() => {
        const next = isWork ? "indiv" : "work";
        setShared("my.context", next);
        try {
          localStorage.setItem("my.context", next);
        } catch {}
        const target = spaces().find((s) => Boolean(s.machine) === (next === "work"));
        if (target) run("space.select", { id: target.id });
      })
      .child(div().size(6).rounded(3).flex_none().bg(style.dot))
      .child(div().text_size(11).font_medium().text_color(style.text).child(text));
  }

  alertPill(agent, isWork, now, t) {
    const blocked = agent.status === "blocked";
    const env = isWork ? ENV_META.work : ENV_META.indiv;
    const statusColor = blocked ? t.blocked : t.done;
    const name = agent.space_name || agent.tab_name || agent.title || agent.address;
    const age = elapsed(agent.since, now);

    return h_flex()
      .id(`status-alert-${agent.address}`)
      .flex_none()
      .h(19)
      .px(6)
      .gap(5)
      .items_center()
      .rounded(5)
      .bg(`${statusColor}22`)
      .cursor_pointer()
      .tooltip(`${blocked ? "Needs you" : "Done"} · ${env.label} · ${name}\nClick to jump`)
      .hover((s) => s.bg(`${statusColor}33`))
      .on_click(() => jumpToAgent(agent, isWork))
      .child(div().size(5).rounded(3).flex_none().bg(env.dot))
      .child(div().max_w(120).truncate().text_size(11).font_medium().text_color(t.foreground).child(name))
      .child(
        div()
          .text_size(10.5)
          .font_semibold()
          .text_color(statusColor)
          .child(blocked ? "Needs you" : age ? `Done · ${age}` : "Done"),
      );
  }

  render() {
    const t = theme();
    const now = Date.now();
    const sp = spaces();
    const spaceById = new Map(sp.map((s) => [s.id, s]));
    const activeSpace = sp.find((s) => s.active);
    const list = agents();
    const urgent = list
      .filter((a) => a.status === "blocked" || a.status === "done")
      .sort((a, b) => (b.status === "blocked") - (a.status === "blocked") || b.seq - a.seq);
    const workingCount = list.filter((a) => a.status === "working").length;

    const paletteKey = keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys;
    const isMac = window()?.platform === "macos";
    const hint = paletteKey ? (isMac ? "⌥W · ⌘⇧P" : "Alt+W · Ctrl+Shift+P") : "Alt+W";

    return h_flex()
      .id("context-status-root")
      .size_full()
      .px(10)
      .gap(10)
      .items_center()
      .bg(t.chrome)
      .text_size(11.5)
      .text_color(t.muted)
      .child(this.envPill(activeSpace))
      .when(Boolean(activeSpace?.branch), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(4)
            .items_center()
            .text_color(t.dim)
            .child(svg("mods/workspace-chrome/branch.svg").size(12))
            .child(div().max_w(140).truncate().child(activeSpace.branch)),
        ),
      )
      .when(urgent.length > 0, (el) =>
        el.child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(6)
            .items_center()
            .overflow_hidden()
            .children(
              urgent
                .slice(0, 3)
                .map((a) => this.alertPill(a, agentIsWork(a, spaceById), now, t)),
            )
            .when(urgent.length > 3, (row) =>
              row.child(
                div()
                  .flex_none()
                  .text_size(10.5)
                  .text_color(t.dim)
                  .child(`+${urgent.length - 3}`),
              ),
            ),
        ),
      )
      .when(urgent.length === 0, (el) =>
        el.child(
          h_flex()
            .flex_1()
            .gap(6)
            .items_center()
            .child(div().size(6).rounded(3).bg(workingCount > 0 ? t.working : t.dim))
            .child(
              `${list.length} ${list.length === 1 ? "agent" : "agents"}${workingCount > 0 ? ` · ${workingCount} working` : ""}`,
            ),
        ),
      )
      .child(
        div()
          .id("status-palette-hint")
          .flex_none()
          .text_size(11)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("app.palette"))
          .child(hint),
      );
  }
}

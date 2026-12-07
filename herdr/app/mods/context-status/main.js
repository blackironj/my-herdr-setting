import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, checking, keys, run, setShared, shared, spaces, theme, window } from "herdr";

function contextItems() {
  const published = shared("my.contexts")?.items;
  return Array.isArray(published) ? published : [];
}

function contextForMachine(machine, items = contextItems()) {
  if (!items.length) return null;
  const m = machine ?? null;
  return (
    items.find((c) => (c.machine ?? null) === m) ?? {
      id: m ?? "local",
      label: m ?? "Local",
      sub: m ?? "Local",
      machine: m,
      color: m ? "#e3814f" : "#60a5fa",
    }
  );
}

function elapsed(since, now) {
  if (!since) return "";
  const mins = Math.floor((now - since) / 60_000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h`;
}

function agentMachine(agent, spaceById) {
  const space = spaceById.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

function jumpToAgent(agent, ctx) {
  if (ctx) {
    const current = shared("my.context");
    if (current && current !== "all" && current !== ctx.id) {
      setShared("my.context", ctx.id);
      try {
        localStorage.setItem("my.context", ctx.id);
      } catch {}
    }
  }
  run("pane.focus", { pane: agent.pane });
}

export default class ContextStatus extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.timer.every(15_000, (cx) => cx.notify());
  }

  envPill(activeSpace, items) {
    const ctx = contextForMachine(activeSpace?.machine, items);
    const suffix = ctx.distro ? ` (${ctx.distro})` : ctx.sub && ctx.sub !== ctx.label ? ` · ${ctx.sub}` : "";
    const text = `${ctx.label}${suffix}`;
    return h_flex()
      .id("status-env-pill")
      .flex_none()
      .h(19)
      .px(7)
      .gap(5)
      .items_center()
      .rounded(5)
      .bg(`${ctx.color}20`)
      .cursor_pointer()
      .tooltip("Switch context (Alt+W)")
      .on_click(() => {
        if (!items.length) return;
        const idx = items.findIndex((c) => c.id === ctx.id);
        const next = items[(idx + 1 + items.length) % items.length];
        setShared("my.context", next.id);
        try {
          localStorage.setItem("my.context", next.id);
        } catch {}
        const target = spaces().find((s) => (s.machine ?? null) === (next.machine ?? null));
        if (target) run("space.select", { id: target.id });
      })
      .child(div().size(6).rounded(3).flex_none().bg(ctx.color))
      .child(div().text_size(11).font_medium().text_color(ctx.color).child(text));
  }

  alertPill(agent, ctx, now, t) {
    const blocked = agent.status === "blocked";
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
      .tooltip(`${blocked ? "Needs you" : "Done"}${ctx ? ` · ${ctx.label}` : ""} · ${name}\nClick to jump`)
      .hover((s) => s.bg(`${statusColor}33`))
      .on_click(() => jumpToAgent(agent, ctx))
      .when(Boolean(ctx), (el) => el.child(div().size(5).rounded(3).flex_none().bg(ctx.color)))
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
    const items = contextItems();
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
    const multi = items.length > 1;
    const hint = multi
      ? paletteKey
        ? isMac ? "⌥W · ⌘⇧P" : "Alt+W · Ctrl+Shift+P"
        : isMac ? "⌥W" : "Alt+W"
      : paletteKey
        ? isMac ? "⌘⇧P" : "Ctrl+Shift+P"
        : "";

    return h_flex()
      .id("context-status-root")
      .size_full()
      .px(10)
      .gap(10)
      .items_center()
      .bg(t.chrome)
      .text_size(11.5)
      .text_color(t.muted)
      .when(multi, (el) => el.child(this.envPill(activeSpace, items)))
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
                .map((a) => this.alertPill(a, contextForMachine(agentMachine(a, spaceById), items), now, t)),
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

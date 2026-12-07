// Spaces and agents in one block. Combined (the default): tabs for Spaces, with
// each space's tabs and agents under it, and Agents. With `combined: false` in the settings: the
// two lists one above the other, as two blocks of this mod would draw them.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, focused, spaces, theme, setAgentOrder } from "herdr";
import { Spaces } from "./spaces.js";
import { Agents } from "./agents.js";
import { TEXT, Badge, Rail } from "./ui.js";
import { ENV_COLORS, activeContext, agentMachineOf, hasSplitContext, jumpToAgentWithContext } from "./context.js";

const TABS = ["spaces", "agents"];

export class Lists {
  init(props, cx) {
    this.spaces = new Spaces();
    this.spaces.init(props, cx);
    this.agents = new Agents();
    this.agents.init(props, cx);
    const saved = localStorage.getItem("lists.tab");
    this.tab = TABS.includes(saved) ? saved : "spaces";
  }

  pick(tab, cx) {
    this.tab = tab;
    localStorage.setItem("lists.tab", tab);
    cx.notify();
  }

  render() {
    const t = theme();
    const collapsed = this.spaces.collapsed();
    const root = v_flex()
      .id("better-sidebar-lists")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(TEXT.body)
      .on_size_change((size, cx) => this.spaces.resized(size, cx));
    this.spaces.under = null;
    this.spaces.quiet = null;
    this.spaces.above = null;
    // The rail has no room for tabs: both lists, as numbers.
    if (!this.spaces.settings.combined || collapsed)
      return root
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .child(this.spaces.header(t, collapsed))
            .child(this.spaces.body(t, collapsed)),
        )
        .child(v_flex().flex_1().min_h(0).child(this.agents.render()));

    const view = this.agents.readView();
    const attention = this.attentionStrip(t);
    if (attention) root.child(attention);
    root.child(this.tabBar(t, view));
    if (this.tab !== "spaces") return root.child(this.agents.render({ view, heading: false }));

    // Spaces, each with its tabs and agents beneath in tab order, so rows don't move as
    // their state changes; next-agent keys follow that order.
    const nested = { ...view, sort: { id: "grouped" }, byPriority: false, nested: true };
    const order = [];
    const all = agents();
    // Pinned agents go above every space, in the Agents tab's Pinned group.
    const pinned = view.groups.find((g) => g.id === "pinned");
    const pins = pinned?.members.map((a) => a.address) ?? [];
    order.push(...pins);
    this.spaces.above = () => (pinned ? this.agents.groupRows(pinned, 0, view, t) : []);
    const nest = (lines, row) => h_flex().children(lines.map((l) => Rail(l))).child(row.flex_1().min_w(0));
    // A space's agents hang from its line; a main space's worktrees come after them,
    // so its line carries on, and a worktree's own agents sit one step further in.
    // Every tab shows: a tab with agents as its agents, any other as itself.
    const shownTab = focused()?.tab;
    const plain = (tab) => !all.some((a) => a.tab === tab.id);
    this.spaces.under = ({ w, tree, kids }) => {
      const items = w.tabs.flatMap((tab) =>
        plain(tab)
          ? tab.settled ? [] : [{ tab }]
          : all.filter((a) => a.tab === tab.id && !pins.includes(a.address)).map((a) => ({ a })),
      );
      order.push(...items.filter((x) => x.a).map((x) => x.a.address));
      const before = tree ? [tree.startsWith("└") ? "" : "│"] : [];
      return items.flatMap((x, i) => {
        const last = i === items.length - 1 && !kids;
        const [row, ...subs] = x.a
          ? this.agents.agentWithSubs(x.a, i, nested, t)
          : [this.agents.tabRow(w, x.tab, x.tab.id === shownTab, t)];
        return [nest([...before, last ? "└" : "├"], row), ...subs.map((s) => nest([...before, last ? "" : "│"], s))];
      });
    };
    // One row lit: a space whose focused agent or tab shows beneath it leaves it to that row.
    this.spaces.quiet = (w) =>
      all.some((a) => a.space === w.id && a.focused) || w.tabs.some((tab) => tab.id === shownTab && plain(tab));
    const body = this.spaces.body(t, false);
    setAgentOrder(order);
    return root.child(body);
  }

  // Compact alert strip: active only in split mode (Work/Indiv), surfacing blocked agents and cross-context done agents.
  attentionStrip(t) {
    if (!hasSplitContext()) return null;
    const ctx = activeContext();
    const spaceById = new Map(spaces().map((s) => [s.id, s]));
    const urgent = agents()
      .filter((a) => {
        if (a.status === "blocked") return true;
        if (a.status !== "done") return false;
        const isWork = Boolean(agentMachineOf(a, spaceById));
        return (ctx === "work" && !isWork) || (ctx === "indiv" && isWork);
      })
      .sort((a, b) => (b.status === "blocked") - (a.status === "blocked") || b.seq - a.seq);
    if (!urgent.length) return null;

    const item = (a) => {
      const blocked = a.status === "blocked";
      const isWork = Boolean(agentMachineOf(a, spaceById));
      const env = isWork ? ENV_COLORS.work : ENV_COLORS.indiv;
      const statusColor = blocked ? t.blocked : t.done;
      const name = a.space_name || a.tab_name || a.title || a.address;
      return h_flex()
        .id(`attn-${a.address}`)
        .w_full()
        .h(28)
        .px(8)
        .gap(6)
        .items_center()
        .rounded(7)
        .bg(t.surface)
        .cursor_pointer()
        .tooltip(`${blocked ? "Needs you" : "Done"} · ${env.label} · ${name}\nClick to jump`)
        .hover((s) => s.bg(t.hover))
        .on_click(() => jumpToAgentWithContext(a, isWork))
        .child(div().size(6).rounded(3).flex_none().bg(env.accent))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(TEXT.small)
            .text_color(t.foreground)
            .child(name),
        )
        .child(
          div()
            .flex_none()
            .px(6)
            .h(18)
            .rounded(5)
            .bg(`${statusColor}26`)
            .text_size(TEXT.avatar)
            .font_semibold()
            .text_color(statusColor)
            .flex()
            .items_center()
            .child(blocked ? "Needs you" : "Done"),
        );
    };

    return v_flex()
      .id("better-sidebar-attention")
      .flex_none()
      .px(8)
      .pt(4)
      .pb(4)
      .gap(4)
      .children(urgent.slice(0, 3).map(item))
      .when(urgent.length > 3, (el) =>
        el.child(
          div()
            .px(4)
            .text_size(TEXT.badge)
            .text_color(t.dim)
            .child(`+${urgent.length - 3} more`),
        ),
      );
  }

  // Tabs side by side from the left, the picked one filled.
  tabBar(t, view) {
    const tab = (id, label, count) =>
      h_flex()
        .id(`lists-tab-${id}`)
        .px(10)
        .h(24)
        .gap(5)
        .justify_center()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(TEXT.label)
        .font_medium()
        .text_color(this.tab === id ? t.foreground : t.dim)
        .when(this.tab === id, (el) => el.bg(t.selected))
        .when(this.tab !== id, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => this.pick(id, cx))
        .child(label)
        // The count badge the group headers use.
        .when(count !== null, (el) => el.child(Badge(count)));
    return h_flex()
      .px(8)
      .pt(6)
      .pb(6)
      .mb(4)
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .gap(6)
      .items_center()
      .child(
        h_flex()
          .flex_1()
          .gap(2)
          .child(tab("spaces", "Spaces", null))
          .child(tab("agents", "Agents", view.count)),
      )
      .child(this.tab === "spaces" ? this.spaces.headerButtons() : this.agents.sortMenu());
  }
}

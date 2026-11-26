import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, exec, home as userHome, readTextFile, shared, theme } from "herdr";

const home = appHome();
const refreshInterval = 60_000;

function readWindow(window, label, now) {
  if (!window) return { label, used: null, detail: `${label}: no data` };
  const reset = window.resetsAt ? new Date(window.resetsAt * 1000) : null;
  const expired = reset && reset.getTime() <= now;
  return {
    label,
    used: expired ? null : Number(window.usedPercent.toFixed(1)),
    detail: expired
      ? `${label}: waiting for an update after reset`
      : reset ? `${label} resets: ${reset.toLocaleString()}` : `${label}: reset time unavailable`,
  };
}

function usageMetric({ label, used }, t) {
  const color = used >= 90 ? t.ansi9 : used >= 75 ? t.ansi11 : t.accent;
  return v_flex().flex_1().min_w(0).gap(4)
    .child(h_flex().h(18).items_center().justify_between().gap(4)
      .child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(label + " used"))
      .child(div().flex_none().font_semibold().text_size(used === null ? 10 : 12)
        .text_color(used === null ? t.muted : t.foreground)
        .child(used === null ? "No data" : used + "%")))
    .child(div().w_full().h(4).rounded(2).overflow_hidden().bg(t.border)
      .when(used !== null, (track) => track.child(div()
        .w(Math.min(100, Math.max(0, used)) + "%").h_full().rounded(2).bg(color))));
}

export default class AgentQuota extends View {
  init(_props, cx) {
    this.codex = null;
    this.claude = null;
    this.codexUnavailable = false;
    this.claudePlan = null;
    if (typeof home !== "string") return;
    this.refreshCodex(cx);
    this.refreshClaude(cx);
    cx.timer.every(refreshInterval, (cx) => this.refreshCodex(cx));
    cx.timer.every(10_000, (cx) => this.refreshClaude(cx));
  }

  refreshCodex(cx) {
    cx.spawn(async (cx) => {
      try {
        const result = await exec("pwsh", [
          "-NoProfile", "-NonInteractive",
          "-File", `${home}/mods/agent-quota/codex-quota.ps1`,
        ], { timeout: 25_000 });
        this.codex = JSON.parse(result.stdout);
        this.codexUnavailable = !this.codex.windows.length;
      } catch {
        this.codexUnavailable = true;
      }
      cx.notify();
    });
  }

  refreshClaude(cx) {
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${home}/data/agent-quota/claude.json`);
        this.claude = raw ? JSON.parse(raw) : null;
      } catch {
        this.claude = null;
      }
      try {
        const profile = await readTextFile(userHome() + "/.claude.json");
        this.claudePlan = profile ? JSON.parse(profile).oauthAccount?.planDisplayName : null;
      } catch {
        this.claudePlan = null;
      }
      cx.notify();
    });
  }

  row(name, plan, snapshot, unavailable = false) {
    const t = theme();
    const collapsed = shared("sidebar.collapsed") === true;
    const now = Date.now();
    const windows = [[300, "5-hour"], [10080, "Weekly"]].map(([minutes, label]) =>
      readWindow(snapshot?.windows.find((window) => window.minutes === minutes), label, now),
    );
    const planLabel = plan?.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const title = planLabel ? name + " " + planLabel : name;
    const status = unavailable ? "Unavailable" : "Waiting for data";
    const detail = snapshot?.windows.length
      ? [title, ...windows.map(({ used, label, detail }) =>
          used === null ? detail : `${label}: ${used}% used · ${detail}`),
        `Updated: ${new Date(snapshot.at).toLocaleString()}`,
        ...(unavailable ? ["Latest refresh failed"] : [])].join("\n")
      : `${title} · ${status}`;

    const icon = image(`icons/${name.toLowerCase()}.svg`).w(15).h(15).flex_none();
    const card = v_flex().id(name).flex_1().min_h(0).w_full().rounded(7)
      .bg(t.surface).tooltip(detail);
    if (collapsed) {
      return card.items_center().justify_center().child(icon);
    }

    return card.px(9).py(6).gap(5)
      .child(h_flex().h(19).items_center().gap(6)
        .child(icon)
        .child(div().min_w(0).truncate().font_semibold().text_size(13).text_color(t.foreground).child(name))
        .when(Boolean(planLabel), (header) => header
          .child(div().min_w(0).truncate().rounded(4).px(5).bg(t.raised)
            .text_size(10.5).text_color(t.muted).child(planLabel))))
      .when(Boolean(snapshot?.windows.length), (panel) => panel
        .child(h_flex().w_full().gap(12).children(windows.map((window) => usageMetric(window, t)))))
      .when(!snapshot?.windows.length, (panel) => panel
        .child(div().text_size(11).text_color(t.muted).child(status)));
  }

  render() {
    const t = theme();
    return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border)
      .px(8).py(6).gap(6)
      .child(this.row("Codex", this.codex?.plan, this.codex, this.codexUnavailable))
      .child(this.row("Claude", this.claudePlan, this.claude));
  }
}

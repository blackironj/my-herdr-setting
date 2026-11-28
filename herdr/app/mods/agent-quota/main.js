import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home as userHome, readTextFile, shared, theme } from "herdr";

const home = appHome();
const refreshInterval = 60_000;

function resetLabel(reset, now) {
  if (!reset) return "Reset unavailable";
  const minutes = Math.ceil((reset.getTime() - now) / 60_000);
  if (minutes <= 0) return "Awaiting reset update";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainder = minutes % 60;
  const duration = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${remainder}m` : `${minutes}m`;
  return `Resets in ${duration}`;
}

function readWindow(window, label, now) {
  const reset = window.resetsAt ? new Date(window.resetsAt * 1000) : null;
  const expired = reset && reset.getTime() <= now;
  return {
    label,
    used: expired || typeof window.usedPercent !== "number" ? null : Number(window.usedPercent.toFixed(1)),
    resetText: resetLabel(reset, now),
  };
}

function usageMetric({ label, used, resetText }, t) {
  const color = used >= 90 ? t.ansi9 : used >= 75 ? t.ansi11 : t.accent;
  return v_flex().flex_1().min_w(0).gap(4)
    .child(h_flex().h(18).items_center().justify_between().gap(4)
      .child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(label + " used"))
      .child(div().flex_none().font_semibold().text_size(used === null ? 10 : 12)
        .text_color(used === null ? t.muted : t.foreground)
        .child(used === null ? "No data" : used + "%")))
    .child(div().w_full().h(4).rounded(2).overflow_hidden().bg(t.border)
      .when(used !== null, (track) => track.child(div()
        .w(Math.min(100, Math.max(0, used)) + "%").h_full().rounded(2).bg(color))))
    .child(div().min_w(0).truncate().text_size(10).text_color(t.muted)
      .child(resetText));
}

export default class AgentQuota extends View {
  init(_props, cx) {
    this.codex = null;
    this.claude = null;
    this.antigravity = null;
    this.codexUnavailable = false;
    this.claudePlan = null;
    if (typeof home !== "string" || checking()) return;
    this.refreshCodex(cx);
    this.refreshClaude(cx);
    this.refreshAntigravity(cx);
    cx.timer.every(refreshInterval, (cx) => this.refreshCodex(cx));
    cx.timer.every(10_000, (cx) => {
      this.refreshClaude(cx);
      this.refreshAntigravity(cx);
    });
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

  refreshAntigravity(cx) {
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${home}/data/agent-quota/antigravity.json`);
        this.antigravity = raw ? JSON.parse(raw) : null;
      } catch {
        this.antigravity = null;
      }
      cx.notify();
    });
  }

  row(name, plan, snapshot, unavailable = false, iconPath = `icons/${name.toLowerCase()}.svg`) {
    const t = theme();
    const collapsed = shared("sidebar.collapsed") === true;
    const now = Date.now();
    const list = Array.isArray(snapshot?.windows) ? snapshot.windows : [];
    const windows = [[300, "5-hour"], [10080, "Weekly"]].flatMap(([minutes, label]) => {
      const window = list.find((window) => window.minutes === minutes);
      return window ? [readWindow(window, label, now)] : [];
    });
    const planLabel = plan?.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const status = unavailable ? "Unavailable" : "Waiting for data";

    const icon = image(iconPath).w(15).h(15).flex_none();
    const card = v_flex().id(name).flex_1().min_h(0).w_full().rounded(7)
      .bg(t.surface);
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
      .when(windows.length > 0, (panel) => panel
        .child(h_flex().w_full().gap(12).children(windows.map((window) => usageMetric(window, t)))))
      .when(windows.length === 0, (panel) => panel
        .child(div().text_size(11).text_color(t.muted).child(status)));
  }

  render() {
    const t = theme();
    return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border)
      .px(8).py(6).gap(6)
      .child(this.row("Codex", this.codex?.plan, this.codex, this.codexUnavailable))
      .child(this.row("Claude", this.claudePlan, this.claude))
      .child(this.row("Antigravity", this.antigravity?.plan, this.antigravity, false,
        "mods/agent-quota/icons/antigravity.svg"));
  }
}

import { View, div, image, svg } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home as userHome, machines, readTextFile, shared, spaces, theme } from "herdr";

const home = appHome();
const refreshInterval = 60_000;
const STORAGE_KEY = "agent-quota.providers";

const DEFAULT_PROVIDERS = {
  indiv: ["codex", "claude", "antigravity"],
  work: ["claude"],
};

const AVAILABLE_PROVIDERS = {
  indiv: [
    { key: "codex", label: "Codex", icon: "icons/codex.svg" },
    { key: "claude", label: "Claude", icon: "icons/claude.svg" },
    { key: "antigravity", label: "Antigravity", icon: "mods/agent-quota/icons/antigravity.svg" },
  ],
  work: [
    { key: "codex", label: "Codex", icon: "icons/codex.svg" },
    { key: "claude", label: "Claude", icon: "icons/claude.svg" },
  ],
};

const VALID_BY_ENV = {
  indiv: new Set(["codex", "claude", "antigravity"]),
  work: new Set(["codex", "claude"]),
};

const ENV_META = {
  indiv: { dot: "#60a5fa", label: "Indiv · Win" },
  work: { dot: "#e3814f", label: "Work · WSL" },
};

const safeMachines = () => (typeof machines === "function" ? machines() : []);
const safeSpaces = () => (typeof spaces === "function" ? spaces() : []);

function readStoredProviders() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStoredProviders(value) {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {}
}

function normalizeProviders(list, envKey, fallback) {
  if (!Array.isArray(list)) return [...fallback];
  const valid = VALID_BY_ENV[envKey];
  return [...new Set(list.map((item) => String(item).toLowerCase()).filter((item) => valid.has(item)))];
}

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
  return v_flex().flex_1().min_w(0).gap(3)
    .child(h_flex().h(16).items_center().justify_between().gap(4)
      .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(label + " used"))
      .child(div().flex_none().font_semibold().text_size(used === null ? 10 : 11.5)
        .text_color(used === null ? t.muted : t.foreground)
        .child(used === null ? "No data" : used + "%")))
    .child(div().w_full().h(4).rounded(2).overflow_hidden().bg(t.border)
      .when(used !== null, (track) => track.child(div()
        .w(Math.min(100, Math.max(0, used)) + "%").h_full().rounded(2).bg(color))))
    .child(div().min_w(0).truncate().text_size(9.5).text_color(t.muted)
      .child(resetText));
}

export default class AgentQuota extends View {
  init(_props, cx) {
    this.codex = null;
    this.claude = null;
    this.antigravity = null;
    this.codexUnavailable = false;
    this.claudePlan = null;

    this.wslCodex = null;
    this.wslClaude = null;
    this.wslCodexUnavailable = false;
    this.wslClaudePlan = null;
    this.wslHome = null;
    this.manualTarget = null;
    this.lastContext = null;
    this.menuOpen = false;
    this.menuFocus = typeof cx?.focus_handle === "function" ? cx.focus_handle() : null;
    this.defaults = {
      indiv: [...DEFAULT_PROVIDERS.indiv],
      work: [...DEFAULT_PROVIDERS.work],
    };
    this.providers = {
      indiv: [...DEFAULT_PROVIDERS.indiv],
      work: [...DEFAULT_PROVIDERS.work],
    };
    this.hasCustomProviders = false;

    const stored = readStoredProviders();
    if (stored && typeof stored === "object") {
      this.providers = {
        indiv: normalizeProviders(stored.indiv, "indiv", this.defaults.indiv),
        work: normalizeProviders(stored.work, "work", this.defaults.work),
      };
      this.hasCustomProviders = true;
    }

    if (typeof home !== "string" || checking()) return;
    cx.spawn(async (cx) => {
      await this.loadConfig();
      this.refreshSlow(cx);
      this.refreshFast(cx);
      cx.notify();
    });
    cx.timer.every(refreshInterval, (cx) => this.refreshSlow(cx));
    cx.timer.every(10_000, (cx) => this.refreshFast(cx));
  }

  async loadConfig() {
    try {
      const raw = await readTextFile(`${home}/mods/agent-quota/mod.json`);
      const cfg = raw ? JSON.parse(raw)?.settings?.providers : null;
      if (cfg && typeof cfg === "object") {
        this.defaults = {
          indiv: normalizeProviders(cfg.indiv, "indiv", DEFAULT_PROVIDERS.indiv),
          work: normalizeProviders(cfg.work, "work", DEFAULT_PROVIDERS.work),
        };
        if (!this.hasCustomProviders) {
          this.providers = {
            indiv: [...this.defaults.indiv],
            work: [...this.defaults.work],
          };
        }
      }
    } catch {
      // Keep defaults when mod.json has no settings.providers block.
    }
  }

  hasProvider(envKey, provider) {
    return (this.providers[envKey] ?? []).includes(provider);
  }

  toggleProvider(envKey, provider, cx) {
    const order = AVAILABLE_PROVIDERS[envKey].map((item) => item.key);
    const current = new Set(this.providers[envKey] ?? []);
    const enabling = !current.has(provider);
    if (enabling) current.add(provider);
    else current.delete(provider);
    this.providers = {
      ...this.providers,
      [envKey]: order.filter((key) => current.has(key)),
    };
    this.hasCustomProviders = true;
    writeStoredProviders(this.providers);
    if (enabling && cx && !checking()) {
      if (envKey === "indiv" && provider === "codex") this.refreshCodex(cx);
      else if (envKey === "indiv" && provider === "claude") this.refreshClaude(cx);
      else if (envKey === "indiv" && provider === "antigravity") this.refreshAntigravity(cx);
      else if (envKey === "work" && provider === "codex") this.refreshWslCodex(cx);
      else if (envKey === "work" && provider === "claude") this.refreshWslClaude(cx);
    }
    cx?.notify();
  }

  resetProviders(cx) {
    this.providers = {
      indiv: [...this.defaults.indiv],
      work: [...this.defaults.work],
    };
    this.hasCustomProviders = false;
    writeStoredProviders(null);
    if (cx && !checking()) {
      this.refreshSlow(cx);
      this.refreshFast(cx);
    }
    cx?.notify();
  }

  refreshSlow(cx) {
    if (this.hasProvider("indiv", "codex")) this.refreshCodex(cx);
    if (this.showSplitMode() && this.hasProvider("work", "codex")) this.refreshWslCodex(cx);
  }

  refreshFast(cx) {
    if (this.hasProvider("indiv", "claude")) this.refreshClaude(cx);
    if (this.hasProvider("indiv", "antigravity")) this.refreshAntigravity(cx);
    if (this.showSplitMode() && this.hasProvider("work", "claude")) this.refreshWslClaude(cx);
  }

  wslConfig() {
    const cfg = shared("my.wsl");
    return {
      machine: cfg?.machine || "wsl",
      distro: cfg?.distro || "Ubuntu",
      wslHome: cfg?.wslHome || this.wslHome || null,
    };
  }

  wslReady(machine) {
    return safeMachines().some((m) => m.name === machine && m.layout === "ready");
  }

  async resolveWslHome(machine) {
    const cached = this.wslConfig().wslHome;
    if (cached) return cached;
    try {
      const res = await exec("sh", ["-c", 'printf "%s" "$HOME"'], { on: machine, timeout: 5_000 });
      const dir = res.stdout?.trim();
      if (res.code === 0 && dir) {
        this.wslHome = dir;
        return dir;
      }
    } catch {}
    return null;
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

  refreshWslCodex(cx) {
    cx.spawn(async (cx) => {
      const { machine } = this.wslConfig();
      if (!this.wslReady(machine)) return;
      const dir = await this.resolveWslHome(machine);
      if (!dir) return;
      try {
        const result = await exec("python3", [`${dir}/.config/herdr-wsl-quota/codex-quota.py`], {
          on: machine,
          timeout: 25_000,
        });
        this.wslCodex = JSON.parse(result.stdout);
        this.wslCodexUnavailable = !this.wslCodex.windows.length;
      } catch {
        this.wslCodexUnavailable = true;
      }
      cx.notify();
    });
  }

  refreshWslClaude(cx) {
    cx.spawn(async (cx) => {
      const { machine } = this.wslConfig();
      if (!this.wslReady(machine)) return;
      const dir = await this.resolveWslHome(machine);
      if (!dir) return;
      try {
        const raw = await readTextFile(`${dir}/.cache/herdr-agent-quota/claude.json`, { on: machine });
        this.wslClaude = raw ? JSON.parse(raw) : null;
      } catch {
        this.wslClaude = null;
      }
      try {
        const profile = await readTextFile(`${dir}/.claude.json`, { on: machine });
        this.wslClaudePlan = profile ? JSON.parse(profile).oauthAccount?.planDisplayName : null;
      } catch {
        this.wslClaudePlan = null;
      }
      cx.notify();
    });
  }

  activeTarget() {
    const ctx = shared("my.context");
    if (ctx !== this.lastContext) {
      this.lastContext = ctx;
      this.manualTarget = null;
    }
    if (this.manualTarget) return this.manualTarget;
    if (ctx === "work") return "work";
    if (ctx === "indiv") return "indiv";
    if (ctx === "all") {
      const activeSpace = safeSpaces().find((s) => s.active);
      return activeSpace?.machine ? "work" : "indiv";
    }
    return "indiv";
  }

  showSplitMode() {
    const ctx = shared("my.context");
    return ctx === "all" || ctx === "indiv" || ctx === "work" || Boolean(shared("my.wsl"));
  }

  configMenu(t, splitMode) {
    if (typeof Popover === "undefined" || typeof svg !== "function") return null;
    const section = (envKey, headingLabel) => {
      const meta = ENV_META[envKey];
      const items = AVAILABLE_PROVIDERS[envKey].map(({ key, label, icon }) => {
        const on = this.hasProvider(envKey, key);
        return h_flex()
          .id(`quota-opt-${envKey}-${key}`)
          .h(28)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.toggleProvider(envKey, key, cx))
          .child(image(icon).w(14).h(14).flex_none())
          .child(div().flex_1().child(label))
          .when(on, (el) =>
            el.child(svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.accent)),
          );
      });
      return [
        h_flex()
          .px(8)
          .pt(6)
          .pb(2)
          .gap(6)
          .items_center()
          .when(splitMode, (el) => el.child(div().size(6).rounded(3).flex_none().bg(meta.dot)))
          .child(div().text_size(11).font_medium().text_color(t.dim).child(headingLabel)),
        ...items,
      ];
    };

    const body = v_flex()
      .id("quota-config-body")
      .w(196)
      .p(5)
      .gap(1)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_color(t.foreground)
      .when(Boolean(this.menuFocus), (el) =>
        el.track_focus(this.menuFocus).on_key_down((event, cx) => {
          if (event.key !== "escape") return;
          cx.stop_propagation();
          this.menuOpen = false;
          cx.notify();
        }),
      )
      .children(section("indiv", splitMode ? ENV_META.indiv.label : "Usage cards"))
      .when(splitMode, (el) =>
        el
          .child(div().my(4).border_t(1).border_color(t.border))
          .children(section("work", ENV_META.work.label)),
      )
      .when(this.hasCustomProviders, (el) =>
        el
          .child(div().my(4).border_t(1).border_color(t.border))
          .child(
            h_flex()
              .id("quota-opt-reset")
              .h(26)
              .px(8)
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_size(11.5)
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.resetProviders(cx))
              .child("Reset to defaults"),
          ),
      );

    const trigger = h_flex()
      .id("quota-config-trigger")
      .size(18)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .text_color(this.menuOpen ? t.foreground : t.dim)
      .when(this.menuOpen, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Choose quota cards")
      .child(svg("mods/workspace-chrome/settings.svg").size(12));

    const pop = Popover.new("quota-config-menu")
      .open(this.menuOpen)
      .anchor("bottom_right")
      .on_open_change((open, cx) => {
        this.menuOpen = open;
        cx.notify();
      })
      .trigger(trigger)
      .when(this.menuOpen, (el) => el.content(body));
    return this.menuFocus ? pop.track_focus(this.menuFocus) : pop;
  }

  contextHeader(target, splitMode, t) {
    const meta = ENV_META[target];
    const tab = (id, label, envKey) => {
      const on = target === envKey;
      return div()
        .id(id)
        .flex_none()
        .px(6)
        .h(16)
        .rounded(4)
        .bg(on ? t.selected : t.chrome)
        .text_size(10)
        .font_medium()
        .text_color(on ? t.foreground : t.dim)
        .flex()
        .items_center()
        .cursor_pointer()
        .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          this.manualTarget = envKey;
          cx.notify();
        })
        .child(label);
    };
    const menu = this.configMenu(t, splitMode);
    return h_flex()
      .id("quota-env-header")
      .flex_none()
      .h(18)
      .w_full()
      .px(2)
      .gap(6)
      .items_center()
      .when(splitMode, (el) => el.child(div().size(6).rounded(3).flex_none().bg(meta.dot)))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11)
          .font_medium()
          .text_color(t.muted)
          .child(splitMode ? meta.label : "Usage"),
      )
      .child(
        h_flex()
          .gap(2)
          .items_center()
          .when(splitMode, (el) => el.child(tab("quota-pick-indiv", "Win", "indiv")).child(tab("quota-pick-work", "WSL", "work")))
          .when(Boolean(menu), (el) => el.child(menu)),
      );
  }

  row(name, plan, snapshot, unavailable = false, iconPath = `icons/${name.toLowerCase()}.svg`, compact = false) {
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

    return card.px(9).py(compact ? 4 : 6).gap(compact ? 3 : 5)
      .child(h_flex().h(compact ? 17 : 19).items_center().gap(6)
        .child(icon)
        .child(div().min_w(0).truncate().font_semibold().text_size(compact ? 12 : 13).text_color(t.foreground).child(name))
        .when(Boolean(planLabel), (header) => header
          .child(div().min_w(0).truncate().rounded(4).px(5).bg(t.raised)
            .text_size(10).text_color(t.muted).child(planLabel))))
      .when(windows.length > 0, (panel) => panel
        .child(h_flex().w_full().gap(12).children(windows.map((window) => usageMetric(window, t)))))
      .when(windows.length === 0, (panel) => panel
        .child(div().text_size(10.5).text_color(t.muted).child(status)));
  }

  cardsFor(target, compact) {
    const list = this.providers[target] ?? [];
    const { machine } = this.wslConfig();
    const wslOffline = target === "work" && !this.wslReady(machine) && !this.wslCodex && !this.wslClaude;
    const isWork = target === "work";
    const cards = [];
    for (const key of list) {
      if (key === "codex") {
        cards.push(
          this.row(
            "Codex",
            isWork ? this.wslCodex?.plan : this.codex?.plan,
            isWork ? this.wslCodex : this.codex,
            isWork ? wslOffline || this.wslCodexUnavailable : this.codexUnavailable,
            "icons/codex.svg",
            compact,
          ),
        );
      } else if (key === "claude") {
        cards.push(
          this.row(
            "Claude",
            isWork ? this.wslClaudePlan : this.claudePlan,
            isWork ? this.wslClaude : this.claude,
            isWork ? wslOffline : false,
            "icons/claude.svg",
            compact,
          ),
        );
      } else if (key === "antigravity" && !isWork) {
        cards.push(
          this.row(
            "Antigravity",
            this.antigravity?.plan,
            this.antigravity,
            false,
            "mods/agent-quota/icons/antigravity.svg",
            compact,
          ),
        );
      }
    }
    return cards;
  }

  render() {
    const t = theme();
    const collapsed = shared("sidebar.collapsed") === true;
    const splitMode = this.showSplitMode();
    const hasPopover = typeof Popover !== "undefined" && typeof svg === "function";
    const withHeader = splitMode || hasPopover;
    const target = splitMode ? this.activeTarget() : "indiv";
    const compact = withHeader && (this.providers[target]?.length ?? 0) >= 3;
    const cards = this.cardsFor(target, compact);

    const root = v_flex()
      .size_full()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .px(8)
      .py(withHeader ? 5 : 6)
      .gap(withHeader ? 4 : 6);

    if (withHeader && !collapsed) {
      root.child(this.contextHeader(target, splitMode, t));
    }
    if (!cards.length && !collapsed) {
      return root.child(
        div()
          .flex_1()
          .flex()
          .items_center()
          .justify_center()
          .text_size(11)
          .text_color(t.dim)
          .child("No cards selected · click ⚙ above"),
      );
    }
    return root.children(cards);
  }
}

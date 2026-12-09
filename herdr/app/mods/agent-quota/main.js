import { View, div, image, svg } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home as userHome, machines, readTextFile, shared, spaces, theme, window } from "herdr";

const home = appHome();
const refreshInterval = 60_000;
const STORAGE_KEY = "agent-quota.providers";

const LOCAL_PROVIDERS = [
  { key: "codex", label: "Codex", icon: "icons/codex.svg" },
  { key: "claude", label: "Claude", icon: "icons/claude.svg" },
  { key: "antigravity", label: "Antigravity", icon: "mods/agent-quota/icons/antigravity.svg" },
];

const REMOTE_PROVIDERS = [
  { key: "codex", label: "Codex", icon: "icons/codex.svg" },
  { key: "claude", label: "Claude", icon: "icons/claude.svg" },
];

const DEFAULT_LOCAL_KEYS = ["codex", "claude", "antigravity"];
const DEFAULT_REMOTE_KEYS = ["claude"];

const SINGLE_LOCAL_CTX = {
  id: "local",
  label: "Usage",
  sub: "Local",
  machine: null,
  color: "#60a5fa",
};

const safeMachines = () => (typeof machines === "function" ? machines() : []);
const safeSpaces = () => (typeof spaces === "function" ? spaces() : []);

function readStoredProviders() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    // One-time migration for pre-generalization indiv/work provider map keys.
    let migrated = false;
    if ("indiv" in parsed && !("local" in parsed)) {
      parsed.local = parsed.indiv;
      delete parsed.indiv;
      migrated = true;
    }
    if ("work" in parsed && !("wsl" in parsed)) {
      parsed.wsl = parsed.work;
      delete parsed.work;
      migrated = true;
    }
    if (migrated) writeStoredProviders(parsed);
    return parsed;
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

function availableFor(ctx) {
  return ctx?.machine ? REMOTE_PROVIDERS : LOCAL_PROVIDERS;
}

function normalizeFor(ctx, list, fallback) {
  const valid = new Set(availableFor(ctx).map((p) => p.key));
  if (!Array.isArray(list)) return [...fallback];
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

    // Remote machine caches keyed by machine name (supports any number of WSL/SSH contexts).
    this.remoteCodex = {};
    this.remoteCodexUnavailable = {};
    this.remoteClaude = {};
    this.remoteClaudePlan = {};
    this.remoteHome = {};

    this.manualContextId = null;
    this.lastSharedContext = null;
    this.menuOpen = false;
    this.menuFocus = typeof cx?.focus_handle === "function" ? cx.focus_handle() : null;

    this.defaultProviders = {
      local: [...DEFAULT_LOCAL_KEYS],
      wsl: [...DEFAULT_REMOTE_KEYS],
    };
    this.customProviders = readStoredProviders();
    if (!this.customProviders || typeof this.customProviders !== "object") {
      this.customProviders = null;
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
        this.defaultProviders = { ...cfg };
      }
    } catch {}
  }

  contexts() {
    const published = shared("my.contexts")?.items;
    if (Array.isArray(published) && published.length > 0) return published;
    return [SINGLE_LOCAL_CTX];
  }

  isMultiContext() {
    return this.contexts().length > 1;
  }

  providersFor(ctx) {
    const fallback = ctx?.machine ? DEFAULT_REMOTE_KEYS : DEFAULT_LOCAL_KEYS;
    const lookup = (map) => {
      if (!map || typeof map !== "object") return undefined;
      if (Array.isArray(map[ctx.id])) return map[ctx.id];
      if (ctx.machine && Array.isArray(map[ctx.machine])) return map[ctx.machine];
      if (!ctx.machine && Array.isArray(map.local)) return map.local;
      return undefined;
    };
    const configured = lookup(this.customProviders) ?? lookup(this.defaultProviders);
    return normalizeFor(ctx, configured, fallback);
  }

  hasProvider(ctx, key) {
    return this.providersFor(ctx).includes(key);
  }

  toggleProvider(ctx, provider, cx) {
    const order = availableFor(ctx).map((item) => item.key);
    const current = new Set(this.providersFor(ctx));
    const enabling = !current.has(provider);
    if (enabling) current.add(provider);
    else current.delete(provider);
    const next = { ...(this.customProviders ?? {}), [ctx.id]: order.filter((k) => current.has(k)) };
    this.customProviders = next;
    writeStoredProviders(next);
    if (enabling && cx && !checking()) {
      if (!ctx.machine) {
        if (provider === "codex") this.refreshCodex(cx);
        else if (provider === "claude") this.refreshClaude(cx);
        else if (provider === "antigravity") this.refreshAntigravity(cx);
      } else if (provider === "codex") {
        this.refreshRemoteCodex(ctx, cx);
      } else if (provider === "claude") {
        this.refreshRemoteClaude(ctx, cx);
      }
    }
    cx?.notify();
  }

  resetProviders(cx) {
    this.customProviders = null;
    writeStoredProviders(null);
    if (cx && !checking()) {
      this.refreshSlow(cx);
      this.refreshFast(cx);
    }
    cx?.notify();
  }

  machineReady(machine) {
    return safeMachines().some((m) => m.name === machine && m.layout === "ready");
  }

  async resolveRemoteHome(ctx) {
    if (ctx.home) return ctx.home;
    if (this.remoteHome[ctx.machine]) return this.remoteHome[ctx.machine];
    try {
      const res = await exec("sh", ["-c", 'printf "%s" "$HOME"'], { on: ctx.machine, timeout: 5_000 });
      const dir = res.stdout?.trim();
      if (res.code === 0 && dir) {
        this.remoteHome[ctx.machine] = dir;
        return dir;
      }
    } catch {}
    return null;
  }

  refreshSlow(cx) {
    const seen = new Set();
    for (const ctx of this.contexts()) {
      const key = ctx.machine ?? "__local__";
      if (seen.has(key)) continue;
      if (!this.hasProvider(ctx, "codex")) continue;
      seen.add(key);
      if (!ctx.machine) this.refreshCodex(cx);
      else this.refreshRemoteCodex(ctx, cx);
    }
  }

  refreshFast(cx) {
    const seenClaude = new Set();
    let refreshedAgy = false;
    for (const ctx of this.contexts()) {
      const key = ctx.machine ?? "__local__";
      if (!ctx.machine && !refreshedAgy && this.hasProvider(ctx, "antigravity")) {
        refreshedAgy = true;
        this.refreshAntigravity(cx);
      }
      if (!seenClaude.has(key) && this.hasProvider(ctx, "claude")) {
        seenClaude.add(key);
        if (!ctx.machine) this.refreshClaude(cx);
        else this.refreshRemoteClaude(ctx, cx);
      }
    }
  }

  async nodePath() {
    this.node ??= JSON.parse(await readTextFile(`${home}/data/agent-quota/runtime.json`)).node;
    return this.node;
  }

  refreshCodex(cx) {
    cx.spawn(async (cx) => {
      try {
        const result = window()?.platform === "windows"
          ? await exec("pwsh", [
            "-NoProfile", "-NonInteractive",
            "-File", `${home}/mods/agent-quota/codex-quota.ps1`,
          ], { timeout: 25_000 })
          : await exec(await this.nodePath(), [`${home}/mods/agent-quota/codex-quota.mjs`], { timeout: 25_000 });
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

  refreshRemoteCodex(ctx, cx) {
    cx.spawn(async (cx) => {
      const machine = ctx.machine;
      if (!this.machineReady(machine)) return;
      const dir = await this.resolveRemoteHome(ctx);
      if (!dir) return;
      try {
        const result = await exec("python3", [`${dir}/.config/herdr-wsl-quota/codex-quota.py`], {
          on: machine,
          timeout: 25_000,
        });
        this.remoteCodex[machine] = JSON.parse(result.stdout);
        this.remoteCodexUnavailable[machine] = !this.remoteCodex[machine].windows.length;
      } catch {
        this.remoteCodexUnavailable[machine] = true;
      }
      cx.notify();
    });
  }

  refreshRemoteClaude(ctx, cx) {
    cx.spawn(async (cx) => {
      const machine = ctx.machine;
      if (!this.machineReady(machine)) return;
      const dir = await this.resolveRemoteHome(ctx);
      if (!dir) return;
      try {
        const raw = await readTextFile(`${dir}/.cache/herdr-agent-quota/claude.json`, { on: machine });
        this.remoteClaude[machine] = raw ? JSON.parse(raw) : null;
      } catch {
        this.remoteClaude[machine] = null;
      }
      try {
        const profile = await readTextFile(`${dir}/.claude.json`, { on: machine });
        this.remoteClaudePlan[machine] = profile ? JSON.parse(profile).oauthAccount?.planDisplayName : null;
      } catch {
        this.remoteClaudePlan[machine] = null;
      }
      cx.notify();
    });
  }

  activeContext() {
    const items = this.contexts();
    const raw = shared("my.context");
    if (raw !== this.lastSharedContext) {
      this.lastSharedContext = raw;
      this.manualContextId = null;
    }
    if (this.manualContextId) {
      const manual = items.find((c) => c.id === this.manualContextId);
      if (manual) return manual;
    }
    if (raw && raw !== "all") {
      const exact = items.find((c) => c.id === raw);
      if (exact) return exact;
    }
    if (raw === "all") {
      const activeSpace = safeSpaces().find((s) => s.active);
      if (activeSpace) {
        const matched = items.find((c) => (c.machine ?? null) === (activeSpace.machine ?? null));
        if (matched) return matched;
      }
    }
    return items[0];
  }

  configMenu(t, multi) {
    if (typeof Popover === "undefined" || typeof svg !== "function") return null;
    const items = this.contexts();

    const section = (ctx) => {
      const heading = multi
        ? `${ctx.label}${ctx.sub && ctx.sub !== ctx.label ? ` · ${ctx.sub}` : ""}`
        : "Usage cards";
      const rows = availableFor(ctx).map(({ key, label, icon }) => {
        const on = this.hasProvider(ctx, key);
        return h_flex()
          .id(`quota-opt-${ctx.id}-${key}`)
          .h(28)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.toggleProvider(ctx, key, cx))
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
          .when(multi, (el) => el.child(div().size(6).rounded(3).flex_none().bg(ctx.color)))
          .child(div().text_size(11).font_medium().text_color(t.dim).child(heading)),
        ...rows,
      ];
    };

    const body = v_flex()
      .id("quota-config-body")
      .w(204)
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
      );

    items.forEach((ctx, idx) => {
      if (idx > 0) body.child(div().my(4).border_t(1).border_color(t.border));
      body.children(section(ctx));
    });

    if (this.customProviders) {
      body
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
        );
    }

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

  contextHeader(activeCtx, multi, t) {
    const items = this.contexts();
    const title = multi
      ? `${activeCtx.label}${activeCtx.sub && activeCtx.sub !== activeCtx.label ? ` · ${activeCtx.sub}` : ""}`
      : "Usage";
    const tab = (ctx) => {
      const on = activeCtx.id === ctx.id;
      const short = ctx.sub || ctx.label;
      return div()
        .id(`quota-pick-${ctx.id}`)
        .flex_none()
        .px(5)
        .h(16)
        .rounded(4)
        .bg(on ? t.selected : t.chrome)
        .text_size(10)
        .font_medium()
        .text_color(on ? t.foreground : t.dim)
        .flex()
        .items_center()
        .cursor_pointer()
        .tooltip(`${ctx.label} usage`)
        .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          this.manualContextId = ctx.id;
          cx.notify();
        })
        .child(short);
    };
    const menu = this.configMenu(t, multi);
    return h_flex()
      .id("quota-env-header")
      .flex_none()
      .h(18)
      .w_full()
      .px(2)
      .gap(6)
      .items_center()
      .when(multi, (el) => el.child(div().size(6).rounded(3).flex_none().bg(activeCtx.color)))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11)
          .font_medium()
          .text_color(t.muted)
          .child(title),
      )
      .child(
        h_flex()
          .gap(2)
          .items_center()
          .when(multi, (el) => el.children(items.slice(0, 3).map(tab)))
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

  cardsFor(ctx, compact) {
    const list = this.providersFor(ctx);
    const machine = ctx.machine;
    const isRemote = Boolean(machine);
    const remoteCodex = isRemote ? this.remoteCodex[machine] : null;
    const remoteClaude = isRemote ? this.remoteClaude[machine] : null;
    const offline = isRemote && !this.machineReady(machine) && !remoteCodex && !remoteClaude;
    const cards = [];
    for (const key of list) {
      if (key === "codex") {
        cards.push(
          this.row(
            "Codex",
            isRemote ? remoteCodex?.plan : this.codex?.plan,
            isRemote ? remoteCodex : this.codex,
            isRemote ? offline || Boolean(this.remoteCodexUnavailable[machine]) : this.codexUnavailable,
            "icons/codex.svg",
            compact,
          ),
        );
      } else if (key === "claude") {
        cards.push(
          this.row(
            "Claude",
            isRemote ? this.remoteClaudePlan[machine] : this.claudePlan,
            isRemote ? remoteClaude : this.claude,
            isRemote ? offline : false,
            "icons/claude.svg",
            compact,
          ),
        );
      } else if (key === "antigravity" && !isRemote) {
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
    const multi = this.isMultiContext();
    const hasPopover = typeof Popover !== "undefined" && typeof svg === "function";
    const withHeader = multi || hasPopover;
    const activeCtx = this.activeContext();
    const compact = withHeader && this.providersFor(activeCtx).length >= 3;
    const cards = this.cardsFor(activeCtx, compact);

    const root = v_flex()
      .size_full()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .px(8)
      .py(withHeader ? 5 : 6)
      .gap(withHeader ? 4 : 6);

    if (withHeader && !collapsed) {
      root.child(this.contextHeader(activeCtx, multi, t));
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

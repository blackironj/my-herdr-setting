import { View, div, image, svg } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home as userHome, machines, readTextFile, run, shared, spaces, theme, window } from "herdr";

const home = appHome();
const refreshInterval = 60_000;
const STORAGE_KEY = "agent-quota.providers";

const LOCAL_PROVIDERS = [
  { key: "codex", label: "Codex", icon: "icons/codex.svg" },
  { key: "claude", label: "Claude", icon: "icons/claude.svg" },
  { key: "antigravity", label: "Antigravity", icon: "mods/agent-quota/icons/antigravity.svg" },
  { key: "opencode", label: "OpenCode", icon: "mods/agent-quota/icons/opencode.svg" },
];

const REMOTE_PROVIDERS = [
  { key: "codex", label: "Codex", icon: "icons/codex.svg" },
  { key: "claude", label: "Claude", icon: "icons/claude.svg" },
];

const DEFAULT_LOCAL_KEYS = ["codex", "claude", "antigravity", "opencode"];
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

function windowFor(snapshot, minutes) {
  const list = Array.isArray(snapshot?.windows) ? snapshot.windows : [];
  return list.find((window) => window.minutes === minutes);
}

function usedPercentColor(used, t) {
  return used >= 90 ? t.ansi9 : used >= 75 ? t.ansi11 : t.foreground;
}

function usageMetric({ label, used, resetText }, t, dense = false) {
  const color = used >= 90 ? t.ansi9 : used >= 75 ? t.ansi11 : t.accent;
  return v_flex().flex_1().min_w(0).gap(3)
    .child(h_flex().h(16).items_center().justify_between().gap(4)
      .child(div().min_w(0).truncate().text_size(dense ? 9.5 : 10.5).text_color(t.muted)
        .child(dense ? label : label + " used"))
      .child(div().flex_none().font_semibold().text_size(used === null ? 10 : dense ? 11 : 11.5)
        .text_color(used === null ? t.muted : t.foreground)
        .child(used === null ? "No data" : used + "%")))
    .child(div().w_full().h(4).rounded(2).overflow_hidden().bg(t.border)
      .when(used !== null, (track) => track.child(div()
        .w(Math.min(100, Math.max(0, used)) + "%").h_full().rounded(2).bg(color))))
    .child(div().min_w(0).truncate().text_size(dense ? 9 : 9.5).text_color(t.muted)
      .child(resetText));
}

export default class AgentQuota extends View {
  init(_props, cx) {
    this.codex = null;
    this.claude = null;
    this.antigravity = null;
    this.opencode = null;
    this.codexUnavailable = false;
    this.opencodeUnavailable = false;
    this.claudePlan = null;
    this.expandedProvider = {};
    this.height = null;
    this.dragContextId = null;
    this.dragSource = null;
    this.dragOver = null;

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
    const current = this.providersFor(ctx);
    const enabling = !current.includes(provider);
    const nextKeys = enabling ? [...current, provider] : current.filter((key) => key !== provider);
    const next = { ...(this.customProviders ?? {}), [ctx.id]: nextKeys };
    this.customProviders = next;
    writeStoredProviders(next);
    if (!enabling && this.expandedProvider[ctx.id] === provider) {
      delete this.expandedProvider[ctx.id];
    }
    if (enabling && cx && !checking()) {
      if (!ctx.machine) {
        if (provider === "codex") this.refreshCodex(cx);
        else if (provider === "claude") this.refreshClaude(cx);
        else if (provider === "antigravity") this.refreshAntigravity(cx);
        else if (provider === "opencode") this.refreshOpenCode(cx);
      } else if (provider === "codex") {
        this.refreshRemoteCodex(ctx, cx);
      } else if (provider === "claude") {
        this.refreshRemoteClaude(ctx, cx);
      }
    }
    cx?.notify();
  }

  moveProviderTo(ctx, from, to, cx) {
    const current = this.providersFor(ctx);
    if (from < 0 || to < 0 || from >= current.length || to >= current.length || from === to) return;
    const nextOrder = [...current];
    const [moved] = nextOrder.splice(from, 1);
    nextOrder.splice(to, 0, moved);
    const next = { ...(this.customProviders ?? {}), [ctx.id]: nextOrder };
    this.customProviders = next;
    writeStoredProviders(next);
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
      seen.add(key);
      if (!ctx.machine) {
        if (this.hasProvider(ctx, "codex")) this.refreshCodex(cx);
        if (this.hasProvider(ctx, "opencode")) this.refreshOpenCode(cx);
      } else if (this.hasProvider(ctx, "codex")) {
        this.refreshRemoteCodex(ctx, cx);
      }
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

  refreshOpenCode(cx) {
    cx.spawn(async (cx) => {
      try {
        const result = window()?.platform === "windows"
          ? await exec("pwsh", [
            "-NoProfile", "-NonInteractive",
            "-File", `${home}/mods/agent-quota/opencode-quota.ps1`,
          ], { timeout: 25_000 })
          : await exec(await this.nodePath(), [`${home}/mods/agent-quota/opencode-quota.mjs`], { timeout: 25_000 });
        this.opencode = JSON.parse(result.stdout);
        this.opencodeUnavailable = false;
      } catch {
        this.opencodeUnavailable = true;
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
      const enabled = this.providersFor(ctx);
      const providers = availableFor(ctx);
      const ordered = [
        ...enabled.map((key) => providers.find((item) => item.key === key)).filter(Boolean),
        ...providers.filter((item) => !enabled.includes(item.key)),
      ];
      const rows = ordered.map(({ key, label, icon }) => {
        const on = enabled.includes(key);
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
          .child(div().flex_1().min_w(0).truncate().child(label))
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
    body.child(
      div()
        .px(8)
        .pt(4)
        .text_size(10)
        .text_color(t.dim)
        .child("Drag usage rows in the sidebar to reorder"),
    );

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

  providerEntries(ctx) {
    const list = this.providersFor(ctx);
    const machine = ctx.machine;
    const isRemote = Boolean(machine);
    const remoteCodex = isRemote ? this.remoteCodex[machine] : null;
    const remoteClaude = isRemote ? this.remoteClaude[machine] : null;
    const offline = isRemote && !this.machineReady(machine) && !remoteCodex && !remoteClaude;
    const entries = [];
    for (const key of list) {
      if (key === "codex") {
        entries.push({
          key,
          name: "Codex",
          icon: "icons/codex.svg",
          plan: isRemote ? remoteCodex?.plan : this.codex?.plan,
          snapshot: isRemote ? remoteCodex : this.codex,
          unavailable: isRemote ? offline || Boolean(this.remoteCodexUnavailable[machine]) : this.codexUnavailable,
        });
      } else if (key === "claude") {
        entries.push({
          key,
          name: "Claude",
          icon: "icons/claude.svg",
          plan: isRemote ? this.remoteClaudePlan[machine] : this.claudePlan,
          snapshot: isRemote ? remoteClaude : this.claude,
          unavailable: isRemote ? offline : false,
        });
      } else if (key === "antigravity" && !isRemote) {
        entries.push({
          key,
          name: "Antigravity",
          icon: "mods/agent-quota/icons/antigravity.svg",
          plan: this.antigravity?.plan,
          snapshot: this.antigravity,
          unavailable: false,
        });
      } else if (key === "opencode" && !isRemote) {
        entries.push({
          key,
          name: "OpenCode",
          icon: "mods/agent-quota/icons/opencode.svg",
          plan: this.opencode?.plan,
          snapshot: this.opencode,
          unavailable: this.opencodeUnavailable,
        });
      }
    }
    return entries;
  }

  toggleExpanded(ctx, key, cx) {
    if (this.expandedProvider[ctx.id] === key) delete this.expandedProvider[ctx.id];
    else this.expandedProvider[ctx.id] = key;
    cx?.notify();
  }

  expandedKeyFor(ctx, entries) {
    const key = this.expandedProvider[ctx.id];
    return key && entries.some((entry) => entry.key === key) ? key : null;
  }

  targetHeight(entryCount, expanded, withHeader) {
    if (!entryCount) return withHeader ? 72 : 48;
    const row = 24;
    const pad = withHeader ? 10 : 12;
    const header = withHeader ? 18 : 0;
    const gap = withHeader ? 4 : 6;
    const gaps = withHeader ? entryCount : Math.max(0, entryCount - 1);
    return pad + header + row * entryCount + gap * gaps + (expanded ? 44 : 0);
  }

  syncHeight(entries, expandedKey, withHeader, collapsed) {
    if (checking() || collapsed) return;
    const target = this.targetHeight(entries.length, Boolean(expandedKey), withHeader);
    if (target === this.height) return;
    this.height = target;
    run("layout.resize", { id: "agent-quota", px: target });
  }

  row(entry) {
    const { key, name, plan, snapshot, unavailable, icon: iconPath } = entry;
    const t = theme();
    const now = Date.now();
    const showMonthly = key === "opencode";
    const specs = showMonthly
      ? [[300, "5-hour"], [10080, "Weekly"], [43200, "Monthly"]]
      : [[300, "5-hour"], [10080, "Weekly"]];
    const windows = specs.flatMap(([minutes, label]) => {
      const window = windowFor(snapshot, minutes);
      return window ? [readWindow(window, label, now)] : [];
    });
    const planLabel = plan?.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const status = unavailable ? "Unavailable" : "Waiting for data";
    const icon = image(iconPath).w(15).h(15).flex_none();

    return v_flex().id(name).flex_none().w_full().rounded(7).bg(t.surface)
      .px(9).py(4).gap(3)
      .cursor_pointer()
      .tooltip("Click to collapse · Drag to reorder")
      .hover((style) => style.bg(t.hover))
      .child(h_flex().h(17).items_center().gap(6)
        .child(image("mods/agent-quota/icons/grip.svg").w(10).h(14).flex_none())
        .child(icon)
        .child(div().min_w(0).truncate().font_semibold().text_size(12).text_color(t.foreground).child(name))
        .when(Boolean(planLabel), (header) => header
          .child(div().min_w(0).truncate().rounded(4).px(5).bg(t.raised)
            .text_size(10).text_color(t.muted).child(planLabel)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(10).text_color(t.muted).child("▾")))
      .when(windows.length > 0, (panel) => panel
        .child(h_flex().w_full().gap(showMonthly ? 6 : 12).children(windows.map((window) => usageMetric(window, t, showMonthly)))))
      .when(windows.length === 0, (panel) => panel
        .child(div().text_size(10.5).text_color(t.muted).child(status)));
  }

  summaryRow(entry) {
    const { key, name, snapshot, unavailable, icon: iconPath } = entry;
    const t = theme();
    const now = Date.now();
    const showMonthly = key === "opencode";
    const mini = (label, minutes) => {
      const window = windowFor(snapshot, minutes);
      const metric = window ? readWindow(window, label, now) : null;
      const used = metric?.used ?? null;
      return h_flex().flex_none().items_center().gap(5)
        .child(div().flex_none().text_size(9.5).text_color(t.muted).child(label))
        .child(div().flex_none().text_size(10.5).font_semibold()
          .text_color(used === null ? t.muted : usedPercentColor(used, t))
          .child(used === null ? "—" : used + "%"));
    };
    const metrics = [mini("5h", 300), mini("W", 10080)];
    if (showMonthly) metrics.push(mini("M", 43200));
    const detail = unavailable
      ? "Unavailable"
      : (showMonthly
        ? [[300, "5h"], [10080, "Weekly"], [43200, "Monthly"]]
        : [[300, "5h"], [10080, "Weekly"]]).flatMap(([minutes, label]) => {
        const window = windowFor(snapshot, minutes);
        if (!window) return [];
        const metric = readWindow(window, label, now);
        return [`${label} ${metric.used === null ? "No data" : metric.used + "%"} · ${metric.resetText}`];
      }).join("  |  ") || "Waiting for data";
    const tooltip = `${detail} · Click to expand · Drag to reorder`;

    return h_flex().id(name).flex_none().w_full().h(24).px(9).rounded(6).gap(5).items_center()
      .cursor_pointer()
      .tooltip(tooltip)
      .hover((style) => style.bg(t.hover))
      .child(image("mods/agent-quota/icons/grip.svg").w(10).h(14).flex_none())
      .child(image(iconPath).w(14).h(14).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(name))
      .when(unavailable, (row) => row.child(div().flex_none().text_size(10).text_color(t.muted).child("Unavailable")))
      .when(!unavailable, (row) => row.child(h_flex().flex_none().items_center().gap(14).children(metrics)))
      .child(div().flex_none().text_size(10).text_color(t.muted).child("▸"));
  }

  collapsedCard(entry) {
    const t = theme();
    return v_flex().id(entry.name).flex_1().min_h(0).w_full().rounded(7).bg(t.surface)
      .items_center().justify_center()
      .child(image(entry.icon).w(15).h(15).flex_none());
  }

  withReorderHandlers(node, ctx, index, info, onActivate) {
    const t = theme();
    let result = node
      .relative()
      .when(Boolean(info?.dimmed), (el) => el.opacity(0.55))
      .on_mouse_down("left", () => {
        this.dragContextId = ctx.id;
        this.dragSource = index;
        this.dragOver = index;
      })
      .on_mouse_move((_event, cx) => {
        if (this.dragContextId !== ctx.id || this.dragSource === null) return;
        if (this.dragOver !== index) {
          this.dragOver = index;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_event, cx) => {
        const from = this.dragSource;
        const over = this.dragOver;
        const sameContext = this.dragContextId === ctx.id;
        this.dragContextId = null;
        this.dragSource = null;
        this.dragOver = null;
        if (sameContext && from !== null && over === index) {
          if (from !== index) this.moveProviderTo(ctx, from, index, cx);
          else onActivate(cx);
        }
        cx.notify();
      });
    if (info?.drop) {
      result = result.child(
        div()
          .absolute()
          .left(0)
          .right(0)
          .h(2)
          .rounded(1)
          .bg(t.accent)
          .when(info.lineAtTop, (line) => line.top(0))
          .when(!info.lineAtTop, (line) => line.bottom(0)),
      );
    }
    return result;
  }

  cardsFor(ctx, entries, expandedKey) {
    if (shared("sidebar.collapsed") === true) {
      return entries.map((entry) => this.collapsedCard(entry));
    }
    const dragging = this.dragContextId === ctx.id && this.dragSource !== null;
    return entries.map((entry, index) => {
      const info = dragging ? {
        dimmed: this.dragSource === index && this.dragOver !== index,
        drop: this.dragSource !== index && this.dragOver === index,
        lineAtTop: this.dragSource > index,
      } : null;
      const node = entry.key === expandedKey ? this.row(entry) : this.summaryRow(entry);
      return this.withReorderHandlers(
        node,
        ctx,
        index,
        info,
        (cx) => this.toggleExpanded(ctx, entry.key, cx),
      );
    });
  }

  render() {
    const t = theme();
    const collapsed = shared("sidebar.collapsed") === true;
    const multi = this.isMultiContext();
    const hasPopover = typeof Popover !== "undefined" && typeof svg === "function";
    const withHeader = multi || hasPopover;
    const activeCtx = this.activeContext();
    const entries = this.providerEntries(activeCtx);
    const expandedKey = this.expandedKeyFor(activeCtx, entries);
    this.syncHeight(entries, expandedKey, withHeader, collapsed);
    const cards = this.cardsFor(activeCtx, entries, expandedKey);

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

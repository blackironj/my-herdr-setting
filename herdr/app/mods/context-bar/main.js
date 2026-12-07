import { View, div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  hc,
  layout,
  machines,
  nextCommand,
  openOverlay,
  props,
  readTextFile,
  run,
  setShared,
  setWindowTitle,
  shared,
  spaces,
  terminals,
  theme,
  window,
} from "herdr";

const NUDGE_EVERY = 15_000;
const OVERRIDES_KEY = "my.context-overrides";
const ACTIVE_KEY = "my.context";
const BAR_HEIGHT = 36;

const COLOR_PALETTE = [
  { hex: "#60a5fa", name: "Blue" },
  { hex: "#e3814f", name: "Amber" },
  { hex: "#22a99a", name: "Teal" },
  { hex: "#8b7cf6", name: "Violet" },
  { hex: "#3fae6a", name: "Green" },
  { hex: "#d9649a", name: "Rose" },
];

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function readJsonStorage(key, fallback) {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function agentMachine(agent, spaceById) {
  const space = spaceById.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

function localPlatformSub() {
  const platform = typeof window === "function" ? window()?.platform : null;
  if (platform === "windows") return "Win";
  if (platform === "macos") return "Mac";
  if (platform === "linux") return "Linux";
  return "Local";
}

async function detectDefaultDistro() {
  if (typeof window === "function" && window()?.platform !== "windows") return null;
  try {
    const result = await exec("wsl.exe", ["-l", "-v"]);
    const text = result.stdout.replaceAll("\u0000", "").replaceAll("\ufeff", "");
    const row = text.split(/\r?\n/).find((line) => line.trim().startsWith("*"));
    return row?.trim().slice(1).trim().split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

class EditContextDialog {
  constructor(spec, cx) {
    this.spec = spec;
    this.text = spec.currentLabel ?? "";
    this.color = spec.currentColor ?? COLOR_PALETTE[0].hex;
    this.input = InputState.new({ value: this.text });
    if (this.text) this.input.set_selected_range({ start: 0, end: this.text.length });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      cx.notify();
    });
    this.input.on("submit", () => this.submit());
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.input.focus();
    cx.timer.after(250, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  submit() {
    const p = props() ?? {};
    const trimmed = this.text.trim();
    const existing = shared("my.contexts") ?? { allLabel: "All", items: [] };
    const overrides = readJsonStorage(OVERRIDES_KEY, {});
    const targetId = this.spec.id;

    if (targetId === "__all__") {
      const nextAll = trimmed || this.spec.defaultLabel;
      if (!trimmed || nextAll === this.spec.defaultLabel) delete overrides.__all__;
      else overrides.__all__ = { label: nextAll };
      writeJsonStorage(OVERRIDES_KEY, overrides);
      setShared("my.contexts", { ...existing, allLabel: nextAll });
      closeOverlay(p.overlay);
      return;
    }

    const nextLabel = trimmed || this.spec.defaultLabel;
    const patch = {};
    if (nextLabel !== this.spec.defaultLabel) patch.label = nextLabel;
    if (this.color !== this.spec.defaultColor) patch.color = this.color;
    if (Object.keys(patch).length) overrides[targetId] = patch;
    else delete overrides[targetId];
    writeJsonStorage(OVERRIDES_KEY, overrides);

    setShared("my.contexts", {
      ...existing,
      items: (existing.items ?? []).map((item) =>
        item.id === targetId ? { ...item, label: nextLabel, color: this.color } : item,
      ),
    });
    closeOverlay(p.overlay);
  }

  swatches(t) {
    return h_flex()
      .gap(8)
      .items_center()
      .children(
        COLOR_PALETTE.map((swatch) => {
          const on = this.color.toLowerCase() === swatch.hex.toLowerCase();
          return h_flex()
            .id(`ctx-color-${swatch.name.toLowerCase()}`)
            .size(22)
            .rounded(6)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .tooltip(swatch.name)
            .border_1()
            .border_color(on ? t.foreground : t.border)
            .bg(on ? t.selected : t.surface)
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.color = swatch.hex;
              cx.notify();
            })
            .child(div().size(12).rounded(6).bg(swatch.hex));
        }),
      );
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const isAll = this.spec.id === "__all__";
    const button = (id, text, primary, action) =>
      h_flex()
        .id(id)
        .h(30)
        .px(12)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(action)
        .child(text);

    return v_flex()
      .id("context-edit-dialog")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(p.overlay);
          cx.stop_propagation();
        }
      })
      .w_full()
      .min_h(0)
      .p(16)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(14.5).font_semibold().child(this.spec.title || "Rename context"))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(div().pt(12).pb(5).text_size(11.5).text_color(t.dim).child("Name"))
      .child(
        Input.new(this.input)
          .h(34)
          .px(10)
          .rounded(8)
          .border_1()
          .border_color(this.inputFocused ? t.accent : t.input)
          .bg(t.background)
          .text_size(12.5)
          .text_color(t.foreground),
      )
      .when(!isAll, (el) =>
        el
          .child(div().pt(12).pb(6).text_size(11.5).text_color(t.dim).child("Color"))
          .child(this.swatches(t)),
      )
      .child(
        div()
          .pt(8)
          .text_size(10.5)
          .text_color(t.dim)
          .child(`Leave name empty to reset to "${this.spec.defaultLabel}".`),
      )
      .child(
        h_flex()
          .pt(16)
          .gap(8)
          .items_center()
          .child(div().flex_1())
          .child(button("ctx-dlg-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
          .child(button("ctx-dlg-save", "Save", true, () => this.submit())),
      );
  }
}

export default class ContextBar extends View {
  init(_props, cx) {
    const dialogSpec = props()?.dialog;
    if (dialogSpec) {
      this.dialog = new EditContextDialog(dialogSpec, cx);
      return;
    }

    this.width = 280;
    this.height = 0;
    this.baseAllLabel = "All";
    this.baseLocalLabel = "Local";
    this.wslMeta = null;
    this.why = {};
    this.lastNudge = {};
    this.launched = {};
    this.lastTitle = null;
    this.lastPublished = undefined;
    this.lastSpaceByCtx = {};

    if (checking()) return;

    const savedCtx = typeof localStorage !== "undefined" ? localStorage.getItem(ACTIVE_KEY) : null;
    const currentCtx = shared("my.context");
    if (!currentCtx) {
      const migrated = savedCtx === "indiv" ? "local" : savedCtx === "work" ? "wsl" : savedCtx;
      if (migrated && migrated !== savedCtx) {
        try {
          localStorage.setItem(ACTIVE_KEY, migrated);
        } catch {}
      }
      setShared("my.context", migrated || "all");
    }

    cx.spawn(async (cx) => {
      await this.loadConfig();
      this.publishContexts();
      this.keepAllAlive();
      cx.notify();
    });

    cx.timer.every(5000, (cx) => {
      this.publishContexts();
      this.health(cx);
    });
    cx.timer.every(1000, () => this.syncWindowTitle());

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        const items = this.resolvedItems();
        if (cmd === "all") this.selectContext("all", cx);
        else if (cmd === "cycle") this.cycleContext(cx);
        else if (cmd.startsWith("select-")) {
          const idx = Number(cmd.slice(7)) - 1;
          if (Number.isInteger(idx) && idx >= 0) this.selectByIndex(idx, cx);
        } else if (cmd === "new-remote-space") {
          this.newRemoteSpace();
        } else if (cmd === "new-local-space") {
          this.newLocalSpace();
        } else if (cmd === "add") {
          run("mod.open", { name: "machine-add" });
        } else if (cmd === "reconnect") {
          for (const item of items) if (item.machine) this.wake(item, cx, true);
        }
        cx.notify();
      }
    });
  }

  async loadConfig() {
    try {
      const raw = await readTextFile(`${appHome()}/mods/context-bar/mod.json`);
      const settings = raw ? JSON.parse(raw)?.settings : null;
      if (settings && typeof settings === "object") {
        if (typeof settings.allLabel === "string" && settings.allLabel.trim()) {
          this.baseAllLabel = settings.allLabel.trim();
        }
        if (typeof settings.localLabel === "string" && settings.localLabel.trim()) {
          this.baseLocalLabel = settings.localLabel.trim();
        }
      }
    } catch {}

    try {
      const raw = await readTextFile(`${appHome()}/mods/context-bar/config.json`);
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg?.machine) {
          this.wslMeta = {
            machine: String(cfg.machine),
            distro: cfg.distro ? String(cfg.distro) : null,
            home: cfg.wslHome || cfg.home || null,
          };
          if (!this.wslMeta.distro) {
            this.wslMeta.distro = await detectDefaultDistro();
          }
        }
      }
    } catch {}
  }

  resolvedConfig() {
    const overrides = readJsonStorage(OVERRIDES_KEY, {});
    const remoteMachines = (typeof machines === "function" ? machines() : []).filter((m) => m?.name);

    // Stay completely inert on single-machine setups (no remote/WSL machines connected).
    if (!remoteMachines.length) {
      return {
        allLabel: overrides.__all__?.label || this.baseAllLabel,
        defaultAllLabel: this.baseAllLabel,
        items: [],
      };
    }

    const localOv = overrides.local ?? {};
    const localDefaultColor = COLOR_PALETTE[0].hex;
    const items = [
      {
        id: "local",
        defaultLabel: this.baseLocalLabel,
        defaultColor: localDefaultColor,
        label: localOv.label || this.baseLocalLabel,
        sub: localPlatformSub(),
        machine: null,
        color: localOv.color || localDefaultColor,
        distro: null,
        home: null,
      },
    ];

    const seen = new Set();
    let colorIdx = 1;
    for (const m of remoteMachines) {
      if (seen.has(m.name)) continue;
      seen.add(m.name);
      const id = m.name;
      const ov = overrides[id] ?? {};
      const defaultColor = COLOR_PALETTE[colorIdx++ % COLOR_PALETTE.length].hex;
      const isWslMeta = Boolean(this.wslMeta && this.wslMeta.machine === m.name);
      items.push({
        id,
        defaultLabel: m.name,
        defaultColor,
        label: ov.label || m.name,
        sub: isWslMeta ? "WSL" : m.name,
        machine: m.name,
        color: ov.color || defaultColor,
        distro: isWslMeta ? this.wslMeta.distro : null,
        home: isWslMeta ? this.wslMeta.home : null,
      });
    }

    return {
      allLabel: overrides.__all__?.label || this.baseAllLabel,
      defaultAllLabel: this.baseAllLabel,
      items,
    };
  }

  resolvedItems() {
    return this.resolvedConfig().items;
  }

  publishContexts() {
    const { allLabel, items } = this.resolvedConfig();
    const payload = items.length
      ? {
          allLabel,
          items: items.map(({ defaultLabel: _dl, defaultColor: _dc, ...rest }) => rest),
        }
      : null;
    const serialized = JSON.stringify(payload);
    if (serialized !== this.lastPublished) {
      this.lastPublished = serialized;
      setShared("my.contexts", payload);
    }
    const active = items.length ? this.activeId(items) : "all";
    if (active !== shared("my.context")) {
      setShared("my.context", active);
    }
  }

  activeId(items = this.resolvedItems()) {
    const raw = shared("my.context");
    if (raw === "all") return "all";
    if (items.some((c) => c.id === raw)) return raw;
    return "all";
  }

  machineLayoutState(machineName) {
    if (!machineName) return "ready";
    return (typeof machines === "function" ? machines() : []).find((m) => m.name === machineName)?.layout ?? "missing";
  }

  selectContext(id, cx) {
    const items = this.resolvedItems();
    const target = id === "all" ? null : items.find((c) => c.id === id);
    const nextId = target ? target.id : "all";
    setShared("my.context", nextId);
    try {
      localStorage.setItem(ACTIVE_KEY, nextId);
    } catch {}
    if (target) {
      const sp = spaces();
      const activeSpace = sp.find((s) => s.active);
      if (!activeSpace || (activeSpace.machine ?? null) !== (target.machine ?? null)) {
        const remembered = this.lastSpaceByCtx[target.id];
        const match =
          sp.find((s) => s.id === remembered && (s.machine ?? null) === (target.machine ?? null)) ??
          sp.find((s) => (s.machine ?? null) === (target.machine ?? null));
        if (match) run("space.select", { id: match.id });
      }
    }
    this.syncWindowTitle();
    cx?.notify();
  }

  selectByIndex(index, cx) {
    const item = this.resolvedItems()[index];
    if (item) this.selectContext(item.id, cx);
  }

  cycleContext(cx) {
    const items = this.resolvedItems();
    if (!items.length) return;
    const current = this.activeId(items);
    let idx = items.findIndex((c) => c.id === current);
    if (idx === -1) {
      const activeSpace = spaces().find((s) => s.active);
      idx = items.findIndex((c) => (c.machine ?? null) === (activeSpace?.machine ?? null));
    }
    const next = items[(idx + 1 + items.length) % items.length];
    this.selectContext(next.id, cx);
  }

  newRemoteSpace() {
    const items = this.resolvedItems();
    const active = items.find((c) => c.id === this.activeId(items) && c.machine);
    const target =
      active ??
      items.find((c) => c.machine && this.machineLayoutState(c.machine) === "ready") ??
      items.find((c) => c.machine);
    if (!target || this.machineLayoutState(target.machine) !== "ready") return;
    setShared("my.context", target.id);
    try {
      localStorage.setItem(ACTIVE_KEY, target.id);
    } catch {}
    run("space.new", { machine: target.machine });
  }

  newLocalSpace() {
    const local = this.resolvedItems().find((c) => !c.machine);
    if (local) {
      setShared("my.context", local.id);
      try {
        localStorage.setItem(ACTIVE_KEY, local.id);
      } catch {}
    }
    run("space.new", { machine: "" });
  }

  openEditDialog(spec) {
    const isAll = spec.id === "__all__";
    openOverlay({
      mod: "context-bar",
      kind: "dialog",
      width: 340,
      height: isAll ? 185 : 255,
      props: { dialog: spec },
    });
  }

  keepAllAlive() {
    for (const item of this.resolvedItems()) {
      if (item.machine && item.distro && this.machineLayoutState(item.machine) !== "missing") {
        this.keepAlive(item);
      }
    }
  }

  health(cx) {
    for (const item of this.resolvedItems()) {
      if (!item.machine) continue;
      const state = this.machineLayoutState(item.machine);
      if (item.distro && state !== "missing") this.keepAlive(item);
      if (state === "unavailable") this.wake(item, cx, false);
      else if (this.why[item.machine]) {
        delete this.why[item.machine];
        cx.notify();
      }
    }
  }

  keepAlive(item) {
    const name = item.machine === "wsl" ? "wsl-keepalive" : `wsl-keepalive-${item.machine}`;
    if (terminals().some((t) => t.name === name && t.state === "live")) return false;
    if (Date.now() - (this.launched[name] ?? 0) < 10_000) return false;
    this.launched[name] = Date.now();
    hc([
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--rm",
      "--name",
      name,
      "--label",
      "wsl.role=keepalive",
      "wsl.exe",
      ...(item.distro ? ["-d", item.distro] : []),
      "--",
      "sleep",
      "infinity",
    ]).catch(() => {});
    return true;
  }

  wake(item, cx, immediate) {
    const now = Date.now();
    if (!immediate && now - (this.lastNudge[item.machine] ?? 0) < NUDGE_EVERY) return;
    this.lastNudge[item.machine] = now;
    if (item.distro) this.keepAlive(item);
    cx.spawn(async (cx) => {
      try {
        await hc(["exec", "--on", item.machine, "true"]);
        const res = await hc(["machine", "ls", "--json"]);
        const info = (JSON.parse(res.stdout).machines ?? []).find((m) => m.name === item.machine);
        if (info && info.state !== "connected") {
          this.why[item.machine] = info.why || info.state.replace(/_/g, " ");
        } else {
          delete this.why[item.machine];
        }
      } catch (err) {
        this.why[item.machine] = String(err?.message ?? err);
      }
      cx.notify();
    });
  }

  syncWindowTitle() {
    const items = this.resolvedItems();
    const sp = spaces();
    const activeSpace = sp.find((s) => s.active);
    const spaceCtx = activeSpace
      ? items.find((c) => (c.machine ?? null) === (activeSpace.machine ?? null))
      : items.find((c) => c.id === this.activeId(items));
    if (activeSpace && spaceCtx) {
      this.lastSpaceByCtx[spaceCtx.id] = activeSpace.id;
    }
    const allAgents = agents();
    const blocked = allAgents.filter((a) => a.status === "blocked").length;
    const done = allAgents.filter((a) => a.status === "done").length;
    const alertPrefix = blocked > 0 ? `(!${blocked}) ` : done > 0 ? `(✓${done}) ` : "";
    const tag = spaceCtx
      ? `[${spaceCtx.label}${spaceCtx.sub && spaceCtx.sub !== spaceCtx.label ? ` · ${spaceCtx.sub}` : ""}] `
      : "";
    const spacePart = activeSpace?.name || "Herdr";
    const next = activeSpace?.name ? `${alertPrefix}${tag}${spacePart} — Herdr` : `${alertPrefix}${tag}Herdr`;
    if (next !== this.lastTitle) {
      this.lastTitle = next;
      setWindowTitle(next);
    }
  }

  alertCounts(items) {
    const spaceById = new Map(spaces().map((s) => [s.id, s]));
    const counts = Object.fromEntries(items.map((item) => [item.id, { blocked: 0, done: 0 }]));
    for (const a of agents()) {
      const m = agentMachine(a, spaceById);
      const ctx = items.find((item) => (item.machine ?? null) === (m ?? null));
      if (!ctx) continue;
      if (a.status === "blocked") counts[ctx.id].blocked += 1;
      else if (a.status === "done") counts[ctx.id].done += 1;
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

  allSegment(allLabel, defaultAllLabel, activeMode, t) {
    const active = activeMode === "all";
    const open = () =>
      this.openEditDialog({
        id: "__all__",
        title: "Rename All tab",
        currentLabel: allLabel,
        defaultLabel: defaultAllLabel,
      });
    return h_flex()
      .id("ctx-seg-all")
      .flex_none()
      .h(26)
      .px(8)
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .tooltip("All environments (Alt+Shift+A) · Right-click to rename")
      .when(active, (el) => el.bg(t.selected))
      .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (e) => {
        if (e.click_count === 2) open();
      })
      .on_mouse_down("right", open)
      .on_click((_e, cx) => this.selectContext("all", cx))
      .child(
        div()
          .text_size(12)
          .font_medium()
          .text_color(active ? t.foreground : t.dim)
          .child(allLabel),
      );
  }

  contextSegment(item, index, counts, activeMode, t) {
    const active = activeMode === item.id;
    const blocked = counts[item.id]?.blocked ?? 0;
    const done = counts[item.id]?.done ?? 0;
    const state = this.machineLayoutState(item.machine);
    const offline = Boolean(item.machine) && state === "unavailable";
    const dotColor = offline ? t.blocked : item.color;
    const subtitle = item.machine
      ? `${item.sub}${item.distro ? ` · ${item.distro}` : ""} · ${state}`
      : item.sub;
    const tip = `${item.label} (${subtitle}) · Alt+Shift+${index + 1}\nRight-click or double-click to edit name & color`;
    const open = () =>
      this.openEditDialog({
        id: item.id,
        title: `Edit ${item.label}`,
        currentLabel: item.label,
        defaultLabel: item.defaultLabel,
        currentColor: item.color,
        defaultColor: item.defaultColor,
      });

    return h_flex()
      .id(`ctx-seg-${item.id}`)
      .flex_1()
      .min_w(0)
      .h(26)
      .px(6)
      .gap(5)
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .tooltip(tip)
      .when(active, (el) => el.bg(t.selected))
      .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (e) => {
        if (e.click_count === 2) open();
      })
      .on_mouse_down("right", open)
      .on_click((_e, cx) => {
        if (offline && active) {
          this.wake(item, cx, true);
          return;
        }
        this.selectContext(item.id, cx);
      })
      .child(div().size(6).rounded(3).flex_none().bg(dotColor))
      .child(
        div()
          .min_w(0)
          .truncate()
          .text_size(12)
          .font_medium()
          .text_color(active ? t.foreground : t.dim)
          .child(item.label),
      )
      .when(blocked > 0, (el) => el.child(this.countPill(blocked, t.blocked)))
      .when(blocked === 0 && done > 0 && !active, (el) => el.child(this.countPill(done, t.done)));
  }

  addButton(t) {
    return h_flex()
      .id("ctx-add-btn")
      .size(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(14)
      .text_color(t.dim)
      .tooltip("Add remote machine")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => run("mod.open", { name: "machine-add" }))
      .child("+");
  }

  render() {
    if (this.dialog) return this.dialog.render();

    const t = theme();
    const { allLabel, defaultAllLabel, items } = this.resolvedConfig();
    const targetHeight = items.length > 0 ? BAR_HEIGHT : 0;
    if (!checking() && targetHeight !== this.height) {
      this.height = targetHeight;
      run("layout.resize", { id: "context-bar", px: targetHeight });
    }
    if (!items.length) {
      return div().id("context-bar-hidden").size_full().bg(t.chrome);
    }

    const activeMode = this.activeId(items);
    const counts = this.alertCounts(items);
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
      const current = items.find((c) => c.id === activeMode) ?? items[0];
      const otherBlocked = items.some((c) => c.id !== current?.id && (counts[c.id]?.blocked ?? 0) > 0);
      return root.items_center().child(
        h_flex()
          .id("ctx-rail-toggle")
          .relative()
          .size(28)
          .rounded(6)
          .items_center()
          .justify_center()
          .cursor_pointer()
          .tooltip(`${current?.label ?? "All"} — click to switch (Alt+W)`)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.cycleContext(cx))
          .child(div().size(8).rounded(4).bg(current?.color ?? t.accent))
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
        .child(this.allSegment(allLabel, defaultAllLabel, activeMode, t))
        .children(items.map((item, index) => this.contextSegment(item, index, counts, activeMode, t)))
        .child(this.addButton(t)),
    );
  }
}

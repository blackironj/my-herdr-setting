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
} from "herdr";

const NUDGE_EVERY = 15_000;
const OVERRIDES_KEY = "my.context-overrides";
const CUSTOM_KEY = "my.context-custom";
const ACTIVE_KEY = "my.context";

const COLOR_PALETTE = [
  { hex: "#60a5fa", name: "Blue" },
  { hex: "#e3814f", name: "Amber" },
  { hex: "#22a99a", name: "Teal" },
  { hex: "#8b7cf6", name: "Violet" },
  { hex: "#3fae6a", name: "Green" },
  { hex: "#d9649a", name: "Rose" },
];

const DEFAULT_CONFIG = {
  allLabel: "All",
  contexts: [
    { id: "local", label: "Home", sub: "Win", machine: null, color: "#60a5fa" },
    { id: "wsl", label: "Work", sub: "WSL", machine: "wsl", color: "#e3814f" },
  ],
};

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
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function agentMachine(agent, spaceById) {
  const space = spaceById.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

function slugify(text, fallback) {
  const slug = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

function normalizeContextEntry(entry, index) {
  const machine = entry?.machine ? String(entry.machine) : null;
  const id = String(entry?.id || (machine ?? "local"));
  const defaultLabel = machine ?? "Home";
  return {
    id,
    label: String(entry?.label || defaultLabel),
    sub: entry?.sub ? String(entry.sub) : machine ? machine : "Local",
    machine,
    color: String(entry?.color || COLOR_PALETTE[index % COLOR_PALETTE.length].hex),
    distro: entry?.distro ? String(entry.distro) : null,
    home: entry?.home ? String(entry.home) : null,
    custom: Boolean(entry?.custom),
  };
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

class ContextDialog {
  constructor(spec, cx) {
    this.spec = spec;
    this.mode = spec.mode; // "edit" | "add"
    this.text = spec.currentLabel ?? "";
    this.color = spec.currentColor ?? COLOR_PALETTE[0].hex;
    this.machine = spec.currentMachine ?? null;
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

  availableMachines() {
    const bound = new Set((shared("my.contexts")?.items ?? []).map((c) => c.machine ?? null));
    const list = [];
    if (!bound.has(null)) list.push({ name: null, label: "Local (This PC)" });
    const seen = new Set([null]);
    for (const m of machines()) {
      if (!m?.name || seen.has(m.name) || bound.has(m.name)) continue;
      seen.add(m.name);
      list.push({ name: m.name, label: m.name });
    }
    return list;
  }

  submit() {
    const p = props() ?? {};
    const trimmed = this.text.trim();
    const existing = shared("my.contexts") ?? { allLabel: "All", items: [] };

    if (this.mode === "add") {
      if (!trimmed) return;
      const unbound = this.availableMachines();
      if (!unbound.some((m) => (m.name ?? null) === (this.machine ?? null))) return;
      const custom = readJsonStorage(CUSTOM_KEY, []);
      const usedIds = new Set([...(existing.items ?? []).map((i) => i.id), ...custom.map((i) => i.id)]);
      let id = slugify(trimmed, `ctx-${Date.now()}`);
      let n = 2;
      while (usedIds.has(id)) id = `${slugify(trimmed, "ctx")}-${n++}`;
      const entry = {
        id,
        label: trimmed,
        sub: this.machine ? this.machine : "Win",
        machine: this.machine,
        color: this.color,
        distro: null,
        home: null,
        custom: true,
      };
      custom.push(entry);
      writeJsonStorage(CUSTOM_KEY, custom);
      setShared("my.contexts", {
        ...existing,
        items: [...(existing.items ?? []), entry],
      });
      setShared("my.context", entry.id);
      try {
        localStorage.setItem(ACTIVE_KEY, entry.id);
      } catch {}
      closeOverlay(p.overlay);
      return;
    }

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
    if (this.spec.custom) {
      const custom = readJsonStorage(CUSTOM_KEY, []).map((item) =>
        item.id === targetId ? { ...item, label: nextLabel, color: this.color } : item,
      );
      writeJsonStorage(CUSTOM_KEY, custom);
    } else {
      const patch = {};
      if (nextLabel !== this.spec.defaultLabel) patch.label = nextLabel;
      if (this.color !== this.spec.defaultColor) patch.color = this.color;
      if (Object.keys(patch).length) overrides[targetId] = patch;
      else delete overrides[targetId];
      writeJsonStorage(OVERRIDES_KEY, overrides);
    }

    setShared("my.contexts", {
      ...existing,
      items: (existing.items ?? []).map((item) =>
        item.id === targetId ? { ...item, label: nextLabel, color: this.color } : item,
      ),
    });
    closeOverlay(p.overlay);
  }

  removeCustom() {
    const p = props() ?? {};
    const targetId = this.spec.id;
    const custom = readJsonStorage(CUSTOM_KEY, []).filter((item) => item.id !== targetId);
    writeJsonStorage(CUSTOM_KEY, custom);
    const existing = shared("my.contexts") ?? { allLabel: "All", items: [] };
    setShared("my.contexts", {
      ...existing,
      items: (existing.items ?? []).filter((item) => item.id !== targetId),
    });
    if (shared("my.context") === targetId) {
      setShared("my.context", "all");
      try {
        localStorage.setItem(ACTIVE_KEY, "all");
      } catch {}
    }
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

  machinePicker(t) {
    const list = this.availableMachines();
    return h_flex()
      .gap(6)
      .items_center()
      .children(
        list.map((m) => {
          const on = (this.machine ?? null) === (m.name ?? null);
          return div()
            .id(`ctx-mach-${m.name ?? "local"}`)
            .px(8)
            .h(26)
            .rounded(6)
            .border_1()
            .border_color(on ? t.accent : t.border)
            .bg(on ? t.selected : t.surface)
            .text_size(11.5)
            .font_medium()
            .text_color(on ? t.foreground : t.muted)
            .flex()
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(on ? t.selected : t.hover))
            .on_click((_e, cx) => {
              this.machine = m.name;
              cx.notify();
            })
            .child(m.label);
        }),
      )
      .child(
        div()
          .id("ctx-add-machine-link")
          .px(8)
          .h(26)
          .rounded(6)
          .text_size(11.5)
          .text_color(t.dim)
          .flex()
          .items_center()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => {
            closeOverlay(props()?.overlay);
            run("mod.open", { name: "machine-add" });
          })
          .child("+ Machine"),
      );
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const isAll = this.spec.id === "__all__";
    const isAdd = this.mode === "add";
    const unbound = isAdd ? this.availableMachines() : [];
    const noUnbound = isAdd && unbound.length === 0;
    const button = (id, text, primary, action, danger = false) =>
      h_flex()
        .id(id)
        .h(30)
        .px(12)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(primary ? t.solid : danger ? `${t.blocked}66` : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : danger ? t.blocked : t.foreground)
        .text_size(12)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(action)
        .child(text);

    if (noUnbound) {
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
            .child(div().flex_1().text_size(14.5).font_semibold().child("Add context"))
            .child(div().text_size(11).text_color(t.dim).child("Esc")),
        )
        .child(
          div()
            .pt(12)
            .text_size(12)
            .text_color(t.muted)
            .child("Every connected machine already has a context tab. Add another machine first to create a new context."),
        )
        .child(
          h_flex()
            .pt(18)
            .gap(8)
            .items_center()
            .child(div().flex_1())
            .child(button("ctx-dlg-cancel", "Close", false, () => closeOverlay(p.overlay)))
            .child(
              button("ctx-dlg-add-machine", "+ Add Machine", true, () => {
                closeOverlay(p.overlay);
                run("mod.open", { name: "machine-add" });
              }),
            ),
        );
    }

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
          .child(div().flex_1().text_size(14.5).font_semibold().child(this.spec.title || "Context"))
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
      .when(isAdd, (el) =>
        el
          .child(div().pt(12).pb(6).text_size(11.5).text_color(t.dim).child("Machine"))
          .child(this.machinePicker(t)),
      )
      .when(!isAll, (el) =>
        el
          .child(div().pt(12).pb(6).text_size(11.5).text_color(t.dim).child("Color"))
          .child(this.swatches(t)),
      )
      .when(!isAdd && !this.spec.custom, (el) =>
        el.child(
          div()
            .pt(8)
            .text_size(10.5)
            .text_color(t.dim)
            .child(`Leave name empty to reset to "${this.spec.defaultLabel}".`),
        ),
      )
      .child(
        h_flex()
          .pt(16)
          .gap(8)
          .items_center()
          .when(!isAdd && Boolean(this.spec.custom), (el) =>
            el.child(button("ctx-dlg-remove", "Remove", false, () => this.removeCustom(), true)),
          )
          .child(div().flex_1())
          .child(button("ctx-dlg-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
          .child(button("ctx-dlg-save", isAdd ? "Add" : "Save", true, () => this.submit())),
      );
  }
}

export default class ContextBar extends View {
  init(_props, cx) {
    const dialogSpec = props()?.dialog;
    if (dialogSpec) {
      this.dialog = new ContextDialog(dialogSpec, cx);
      return;
    }

    this.width = 280;
    this.baseAllLabel = DEFAULT_CONFIG.allLabel;
    this.baseContexts = DEFAULT_CONFIG.contexts.map(normalizeContextEntry);
    this.wslMeta = { machine: "wsl", distro: "Ubuntu", home: null };
    this.why = {};
    this.lastNudge = {};
    this.launched = {};
    this.lastTitle = null;
    this.lastPublished = null;
    this.lastSpaceByCtx = {};

    if (checking()) return;

    const savedCtx = localStorage.getItem(ACTIVE_KEY);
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
          this.openAddDialog();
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
        if (Array.isArray(settings.contexts) && settings.contexts.length > 0) {
          this.baseContexts = settings.contexts.map(normalizeContextEntry);
        }
      }
    } catch {}

    try {
      const raw = await readTextFile(`${appHome()}/mods/context-bar/config.json`);
      if (raw) {
        const cfg = JSON.parse(raw);
        this.wslMeta = {
          machine: cfg.machine || this.wslMeta.machine,
          distro: cfg.distro || this.wslMeta.distro,
          home: cfg.wslHome || cfg.home || null,
        };
      }
    } catch {}
    if (!this.wslMeta.distro) {
      this.wslMeta.distro = (await detectDefaultDistro()) ?? "Ubuntu";
    }
  }

  resolvedConfig() {
    const overrides = readJsonStorage(OVERRIDES_KEY, {});
    const custom = readJsonStorage(CUSTOM_KEY, []);
    const items = this.baseContexts.map((entry) => {
      const isPrimaryWsl = entry.machine && entry.machine === this.wslMeta.machine;
      const ov = overrides[entry.id] ?? {};
      return {
        ...entry,
        defaultLabel: entry.label,
        defaultColor: entry.color,
        label: ov.label || entry.label,
        color: ov.color || entry.color,
        distro: entry.distro || (isPrimaryWsl ? this.wslMeta.distro : null),
        home: entry.home || (isPrimaryWsl ? this.wslMeta.home : null),
        custom: false,
      };
    });

    const knownIds = new Set(items.map((i) => i.id));
    for (const entry of Array.isArray(custom) ? custom : []) {
      if (!entry?.id || knownIds.has(entry.id)) continue;
      knownIds.add(entry.id);
      const normalized = normalizeContextEntry({ ...entry, custom: true }, items.length);
      items.push({
        ...normalized,
        defaultLabel: normalized.label,
        defaultColor: normalized.color,
        custom: true,
      });
    }

    const knownMachines = new Set(items.map((item) => item.machine));
    let extraIndex = items.length;
    for (const m of machines()) {
      if (!m?.name || knownMachines.has(m.name)) continue;
      knownMachines.add(m.name);
      const id = m.name;
      const ov = overrides[id] ?? {};
      const defaultColor = COLOR_PALETTE[extraIndex++ % COLOR_PALETTE.length].hex;
      items.push({
        id,
        defaultLabel: m.name,
        defaultColor,
        label: ov.label || m.name,
        sub: m.name,
        machine: m.name,
        color: ov.color || defaultColor,
        distro: null,
        home: null,
        custom: false,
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
    const payload = {
      allLabel,
      items: items.map(({ defaultLabel: _dl, defaultColor: _dc, ...rest }) => rest),
    };
    const serialized = JSON.stringify(payload);
    if (serialized !== this.lastPublished) {
      this.lastPublished = serialized;
      setShared("my.contexts", payload);
    }
    const active = this.activeId(items);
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
    return machines().find((m) => m.name === machineName)?.layout ?? "missing";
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
      props: { dialog: { mode: "edit", ...spec } },
    });
  }

  openAddDialog() {
    const items = this.resolvedItems();
    const nextColor = COLOR_PALETTE[items.length % COLOR_PALETTE.length].hex;
    const firstMachine = machines().find((m) => m.name && !items.some((c) => c.machine === m.name))?.name ?? null;
    openOverlay({
      mod: "context-bar",
      kind: "dialog",
      width: 360,
      height: 295,
      props: {
        dialog: {
          mode: "add",
          title: "Add context",
          currentLabel: "",
          currentColor: nextColor,
          currentMachine: firstMachine,
        },
      },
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
      ? `[${spaceCtx.label}${spaceCtx.sub && spaceCtx.sub !== spaceCtx.label ? ` · ${spaceCtx.sub}` : ""}]`
      : "[Herdr]";
    const spacePart = activeSpace?.name ? ` ${activeSpace.name}` : "";
    const next = `${alertPrefix}${tag}${spacePart} — Herdr`;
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
        custom: item.custom,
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
      .tooltip("Add context")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.openAddDialog())
      .child("+");
  }

  render() {
    if (this.dialog) return this.dialog.render();

    const t = theme();
    const { allLabel, defaultAllLabel, items } = this.resolvedConfig();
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

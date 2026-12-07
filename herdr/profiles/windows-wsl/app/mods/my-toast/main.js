import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  exec,
  props,
  run,
  setShared,
  shared,
  spaces,
  theme,
  window,
} from "herdr";

const LEVEL_META = {
  error: { color: (t) => t.blocked, pill: "Needs you" },
  warning: { color: () => "#e3814f", pill: "Attention" },
  success: { color: (t) => t.done, pill: "Done" },
  info: { color: (t) => t.accent, pill: "Info" },
};

const FALLBACK_CONTEXTS = [
  { id: "local", label: "Indiv", sub: "Win", machine: null, color: "#60a5fa" },
  { id: "wsl", label: "Work", sub: "WSL", machine: "wsl", color: "#e3814f" },
];

function contextItems() {
  const published = shared("my.contexts")?.items;
  return Array.isArray(published) && published.length ? published : FALLBACK_CONTEXTS;
}

function detectContext(p) {
  const items = contextItems();
  const findByMachine = (machine) => items.find((c) => (c.machine ?? null) === (machine ?? null)) ?? null;
  const args = p?.action?.args ?? {};
  const target = String(args.pane ?? args.terminal ?? args.id ?? "");

  if (target.includes("/")) {
    const machine = target.split("/")[0];
    const matched = findByMachine(machine);
    if (matched) return matched;
  }

  const allSpaces = spaces();
  const matchedSpace = allSpaces.find((s) => s.id === target);
  if (matchedSpace) return findByMachine(matchedSpace.machine ?? null);

  const matchedAgent = agents().find((a) => a.pane === target || a.address === target);
  if (matchedAgent) {
    const sp = allSpaces.find((s) => s.id === matchedAgent.space);
    if (sp) return findByMachine(sp.machine ?? null);
    const machine = matchedAgent.address.includes("/") ? matchedAgent.address.split("/")[0] : null;
    return findByMachine(machine);
  }

  const combined = `${p?.title ?? ""} ${p?.body ?? ""}`;
  for (const item of items) {
    if (!item.machine) continue;
    const escaped = item.machine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(combined)) return item;
  }
  return null;
}

function escapeXml(text) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function sendWindowsToast(title, body) {
  if (checking() || window()?.platform !== "windows" || window()?.active !== false) return;
  const safeTitle = escapeXml(title).slice(0, 120);
  const safeBody = escapeXml(body).slice(0, 200);
  const script = [
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
    "$xml = [Windows.Data.Xml.Dom.XmlDocument]::new()",
    `$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>')`,
    "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Herdr').Show($toast)",
  ].join("; ");
  exec("pwsh", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
    timeout: 5000,
  }).catch(() => {});
}

export default class MyToast extends View {
  init(given) {
    this.copied = false;
    this.osNotified = false;
    const p = given ?? props() ?? {};
    const level = p.level ?? "info";
    if (!this.osNotified && (level === "error" || level === "warning" || level === "success")) {
      this.osNotified = true;
      const ctx = detectContext(p);
      const tag = ctx ? `${ctx.label}${ctx.sub && ctx.sub !== ctx.label ? ` · ${ctx.sub}` : ""}` : null;
      const prefix = tag ? `[${tag}] ` : "";
      sendWindowsToast(`${prefix}${p.title ?? "Herdr"}`, p.body ?? "");
    }
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const level = p.level ?? "info";
    const meta = LEVEL_META[level] ?? LEVEL_META.info;
    const accent = meta.color(t);
    const ctx = detectContext(p);
    const ctxText = ctx ? `${ctx.label}${ctx.sub && ctx.sub !== ctx.label ? ` · ${ctx.sub}` : ""}` : null;
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const hasAction = Boolean(p.action?.name);

    const line = (value) =>
      p.fitHeight
        ? div().child(value)
        : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);

    return h_flex()
      .id("my-toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(76).flex_none().py(10))
      .when(!p.fitHeight, (el) => el.size_full())
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .border_l(4)
      .rounded(8)
      .px(14)
      .py(10)
      .gap(12)
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (ctx) {
          const current = shared("my.context");
          if (current && current !== "all" && current !== ctx.id) {
            setShared("my.context", ctx.id);
            try {
              localStorage.setItem("my.context", ctx.id);
            } catch {}
          }
        }
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(
        p.icon
          ? image(p.icon).w(20).h(20).flex_none()
          : div().size(10).rounded(5).flex_none().bg(accent),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .flex_none()
                  .px(5)
                  .h(16)
                  .rounded(4)
                  .bg(`${accent}26`)
                  .text_size(10)
                  .font_semibold()
                  .text_color(accent)
                  .flex()
                  .items_center()
                  .child(meta.pill),
              )
              .when(Boolean(ctxText), (el) =>
                el.child(
                  div()
                    .flex_none()
                    .px(5)
                    .h(16)
                    .rounded(4)
                    .bg(`${ctx.color}22`)
                    .text_size(10)
                    .font_semibold()
                    .text_color(ctx.color)
                    .flex()
                    .items_center()
                    .child(ctxText),
                ),
              )
              .child(div().flex_1())
              .when(hasAction, (el) =>
                el.child(div().flex_none().text_size(10).text_color(t.dim).child("Jump ↵")),
              ),
          )
          .child(
            line(login ? `${login[1]} needs a login: run` : p.title ?? "")
              .font_semibold()
              .text_size(13)
              .text_color(t.foreground),
          )
          .when(!login && Boolean(p.body), (el) =>
            el.child(line(p.body).text_size(12).text_color(t.muted)),
          )
          .when(Boolean(login), (el) =>
            el.child(
              h_flex()
                .gap(8)
                .items_center()
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .tooltip(command)
                    .text_size(12)
                    .text_color(t.muted)
                    .child(command),
                )
                .child(
                  div()
                    .id("toast-login-copy")
                    .flex_none()
                    .px(6)
                    .py(3)
                    .rounded(4)
                    .bg(t.raised)
                    .text_size(12)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      cx.write_to_clipboard(command);
                      this.copied = true;
                      cx.notify();
                    })
                    .child(this.copied ? "Copied" : "Copy"),
                ),
            ),
          ),
      )
      .child(
        div()
          .id("my-toast-dismiss")
          .flex_none()
          .size(20)
          .rounded(4)
          .flex()
          .items_center()
          .justify_center()
          .text_size(12)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            closeOverlay(p.overlay);
          })
          .child("×"),
      );
  }
}

import { View, div, image } from "gpui-kit";
import { Textarea, TextareaState, TextView, h_flex, v_flex } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  hc,
  home,
  openOverlay,
  props,
  readTextFile,
  run,
  settings,
  spaces,
  theme,
  watchFolder,
  window,
  writeTextFile,
} from "herdr";
import * as fs from "fs/promises";

const BLOCK_ID = "desk";
const OPEN_WIDTH = 440;
const MIN_OPEN_WIDTH = 280;
const WIDTH_KEY = "desk.width";
const CACHE_DIR = "data/desk/images";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const LIST_PADDING = 10;
const CARD_PADDING = 12;
const MAX_IMAGE_HEIGHT = 420;
const TILE_GAP = 8;

const slash = (path) => path.replaceAll("\\", "/");
const deskDir = () => `${slash(home())}/.herdr-desk`;
const answerPath = (id) => `${deskDir()}/answers/${id}.json`;
const zoom = () => Number(settings()?.zoom) || 1;

function text(value, where, required = true) {
  if (typeof value === "string" && value.trim()) return value;
  if (!required && (value === undefined || value === null)) return null;
  throw new Error(`${where}: 문자열이 필요합니다`);
}

function absolute(path, where) {
  const value = text(path, where);
  if (!/^([A-Za-z]:[\\/]|\/|\\\\)/.test(value)) throw new Error(`${where}: 절대 경로가 아닙니다`);
  return value;
}

function parseCard(file, raw) {
  const card = JSON.parse(raw);
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("JSON 객체가 아닙니다");
  const id = file.slice(0, -".json".length);
  if (!ID_PATTERN.test(id)) throw new Error("파일 이름이 카드 id 형식이 아닙니다");
  if (card.id !== id) throw new Error(`id "${card.id}"가 파일 이름과 다릅니다`);
  const created = Date.parse(text(card.created, "created"));
  if (Number.isNaN(created)) throw new Error("created가 ISO 시각이 아닙니다");
  const questions = card.questions === undefined ? [] : card.questions;
  if (!Array.isArray(questions)) throw new Error("questions는 목록이어야 합니다");
  const images = card.images === undefined ? [] : card.images;
  if (!Array.isArray(images)) throw new Error("images는 목록이어야 합니다");
  let play = null;
  if (card.play !== undefined && card.play !== null) {
    const argv = card.play.argv;
    if (!Array.isArray(argv) || !argv.length) throw new Error("play.argv는 비어 있지 않은 목록이어야 합니다");
    play = {
      label: text(card.play.label, "play.label", false),
      argv: argv.map((arg, i) => text(arg, `play.argv[${i}]`)),
      cwd: absolute(card.play.cwd, "play.cwd"),
    };
  }
  let options = null;
  if (card.options !== undefined) {
    if (!Array.isArray(card.options) || !card.options.length) throw new Error("options는 비어 있지 않은 목록이어야 합니다");
    options = card.options.map((option, i) => ({
      id: text(option?.id, `options[${i}].id`),
      label: text(option?.label, `options[${i}].label`),
      image: option?.image === undefined ? null : absolute(option.image, `options[${i}].image`),
    }));
    if (new Set(options.map((o) => o.id)).size !== options.length) throw new Error("option id가 겹칩니다");
  }
  return {
    id,
    project: text(card.project, "project"),
    from: text(card.from, "from"),
    title: text(card.title, "title"),
    body: text(card.body, "body", false),
    questions: questions.map((q, i) => text(q, `questions[${i}]`)),
    play,
    images: images.map((img, i) => ({
      path: absolute(img?.path, `images[${i}].path`),
      caption: text(img?.caption, `images[${i}].caption`, false),
    })),
    options,
    multi: card.multi === true,
    created,
  };
}

function picturePaths(card) {
  const paths = card.images.map((img) => img.path);
  for (const option of card.options ?? []) if (option.image) paths.push(option.image);
  return [...new Set(paths)];
}

function ago(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

function fit(w, h, maxW, maxH) {
  const scale = Math.min(maxW / w, maxH / h);
  return { w: Math.max(1, Math.floor(w * scale)), h: Math.max(1, Math.floor(h * scale)) };
}

class LargeImage {
  constructor(spec) {
    this.spec = spec;
    this.size = null;
  }

  close() {
    closeOverlay(props().overlay);
  }

  render() {
    const { file, w, h, caption } = this.spec;
    const z = zoom();
    const room = this.size ? { w: this.size.width / z - 48, h: this.size.height / z - (caption ? 88 : 64) } : null;
    let picture = image(file);
    if (room && w && h) {
      const size = fit(w, h, room.w, room.h);
      picture = picture.w(size.w).h(size.h);
    } else {
      picture = picture.max_h_full();
    }
    return v_flex()
      .id("desk-large")
      .size_full()
      .bg("#000000e0")
      .items_center()
      .justify_center()
      .gap(10)
      .p(24)
      .cursor_pointer()
      .on_size_change((size, cx) => {
        this.size = size;
        cx.notify();
      })
      .on_click(() => this.close())
      .child(picture)
      .when(Boolean(caption), (el) => el.child(div().text_size(13).text_color("#e6e6e6").child(caption)))
      .child(div().text_size(11).text_color("#9a9a9a").child("클릭하거나 Esc를 누르면 닫힙니다"));
  }
}

export default class Desk extends View {
  init(_props, cx) {
    const spec = props()?.large;
    if (spec) {
      this.large = new LargeImage(spec);
      return;
    }
    this.cards = [];
    this.invalid = [];
    this.drafts = new Map();
    this.unreached = new Map();
    this.pictures = new Map();
    this.width = OPEN_WIDTH;
    this.open = null;
    this.loaded = false;
    this.missing = false;
    this.watch = null;
    this.prunedFor = null;
    if (checking()) return;

    this.refresh(cx);
    cx.timer.every(5000, (cx) => {
      if (!this.watch) this.refresh(cx);
    });
    cx.timer.every(60_000, (cx) => {
      if (this.cards.length) cx.notify();
    });
  }

  async close() {
    this.watch?.cancel();
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      await this.reload(cx);
      cx.notify();
      if (!this.missing) this.startWatch(cx);
    });
  }

  startWatch(cx) {
    if (this.watch) return;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          this.watch = watchFolder(`${deskDir()}/cards`);
          const changed = await this.watch;
          if (!changed.length) return;
          await this.reload(cx);
          cx.notify();
        }
      } catch {
        this.missing = true;
      } finally {
        this.watch = null;
      }
    });
  }

  async listJson(dir) {
    try {
      return (await fs.readdir(dir)).filter((name) => name.endsWith(".json") && !name.startsWith("."));
    } catch {
      return null;
    }
  }

  async reload(cx) {
    const names = await this.listJson(`${deskDir()}/cards`);
    this.missing = names === null;
    const answered = new Set(((await this.listJson(`${deskDir()}/answers`)) ?? []).map((n) => n.slice(0, -5)));
    const cards = [];
    const invalid = [];
    for (const name of names ?? []) {
      const id = name.slice(0, -5);
      if (answered.has(id)) continue;
      try {
        const raw = await readTextFile(`${deskDir()}/cards/${name}`);
        if (raw === null) continue;
        cards.push(parseCard(name, raw));
      } catch (err) {
        invalid.push({ name, error: String(err?.message ?? err) });
      }
    }
    this.cards = cards;
    this.invalid = invalid;
    this.loaded = true;

    const live = new Set([...cards.map((c) => c.id), ...this.unreached.keys()]);
    for (const [id, draft] of this.drafts) {
      if (!live.has(id)) {
        draft.text.release();
        this.drafts.delete(id);
      }
    }
    for (const card of cards) {
      if (!this.drafts.has(card.id)) this.drafts.set(card.id, this.newDraft(card, cx));
      this.cachePictures(card, cx);
    }
    for (const key of this.pictures.keys()) {
      if (!live.has(key.split("\n")[0])) this.pictures.delete(key);
    }
    this.prune([...live].sort(), cx);
  }

  newDraft(card, cx) {
    const textState = TextareaState.new({
      placeholder: card.options ? "메모 (선택)" : "답을 적어 주세요",
      rows: card.options ? 2 : 4,
    });
    textState.set_auto_grow(card.options ? 2 : 4, 12);
    textState.on("change", (_e, cx) => cx.notify());
    return { text: textState, chosen: new Set(), sending: false, error: null, play: null };
  }

  cacheKey(card) {
    return [card.id, ...picturePaths(card)].join("\n");
  }

  cachePictures(card, cx) {
    const key = this.cacheKey(card);
    if (this.pictures.has(key)) return;
    const paths = picturePaths(card);
    const entry = { ready: !paths.length, byPath: new Map(), error: null };
    this.pictures.set(key, entry);
    if (!paths.length) return;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(
          "pwsh",
          ["-NoProfile", "-NonInteractive", "-File", `${appHome()}/mods/desk/cache.ps1`,
            "-Mode", "copy", "-Root", `${appHome()}/${CACHE_DIR}`, "-Name", card.id, ...paths],
          { timeout: 120_000 },
        );
        if (result.code !== 0) throw new Error(result.stderr.trim() || `pwsh exit ${result.code}`);
        for (const item of JSON.parse(result.stdout)) {
          entry.byPath.set(paths[item.i], {
            file: item.file ? `${CACHE_DIR}/${card.id}/${item.file}` : null,
            w: item.w,
            h: item.h,
            error: item.error,
          });
        }
      } catch (err) {
        entry.error = String(err?.message ?? err);
      }
      entry.ready = true;
      cx.notify();
    });
  }

  prune(ids, cx) {
    const signature = ids.join("\n");
    if (signature === this.prunedFor) return;
    this.prunedFor = signature;
    cx.spawn(async () => {
      try {
        await exec("pwsh", ["-NoProfile", "-NonInteractive", "-File", `${appHome()}/mods/desk/cache.ps1`,
          "-Mode", "prune", "-Root", `${appHome()}/${CACHE_DIR}`, ...ids]);
      } catch {
        this.prunedFor = null;
      }
    });
  }

  picture(card, path) {
    const entry = this.pictures.get(this.cacheKey(card));
    if (!entry || !entry.ready) return { loading: true };
    if (entry.error) return { error: entry.error };
    return entry.byPath.get(path) ?? { error: "not cached" };
  }

  focusedProject() {
    const all = spaces();
    const id = focused()?.space;
    return (all.find((s) => s.id === id) ?? all.find((s) => s.active))?.name?.trim().toLowerCase() ?? null;
  }

  sortedCards(project) {
    const near = (card) => (card.project.trim().toLowerCase() === project ? 1 : 0);
    return [...this.cards].sort((a, b) => near(b) - near(a) || b.created - a.created);
  }

  syncWidth() {
    if (checking() || !this.loaded) return;
    const open = this.cards.length + this.unreached.size + this.invalid.length > 0;
    if (open === this.open) return;
    this.open = open;
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    const px = open ? (saved >= MIN_OPEN_WIDTH ? saved : OPEN_WIDTH) : 0;
    run("layout.resize", { id: BLOCK_ID, px });
  }

  rememberWidth(size, cx) {
    const width = size.width / zoom();
    if (Math.abs(width - this.width) < 1) return;
    this.width = width;
    if (this.open && width >= MIN_OPEN_WIDTH) localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
    cx.notify();
  }

  openLarge(info, caption) {
    if (!info?.file) return;
    openOverlay({
      mod: "desk",
      kind: "dialog",
      width: 1,
      height: 1,
      frame: "none",
      props: { large: { file: info.file, w: info.w, h: info.h, caption: caption ?? null } },
    });
  }

  async play(card, cx) {
    const draft = this.drafts.get(card.id);
    draft.play = { state: "starting" };
    cx.notify();
    try {
      // Started inside an hc terminal, a program that attaches to its console (Godot does, for its log) quits when
      // the launcher exits and the pseudo console closes; `start` gives it a console of its own, nohup detaches it.
      const result = window()?.platform === "windows"
        ? await exec("cmd", ["/c", "start", "", "/min", ...card.play.argv], { cwd: card.play.cwd })
        : await exec("sh", ["-c", 'nohup "$@" >/dev/null 2>&1 &', "sh", ...card.play.argv], { cwd: card.play.cwd });
      draft.play = result.code === 0
        ? { state: "started" }
        : { state: "failed", why: (result.stderr || result.stdout).trim() || `exit ${result.code}` };
    } catch (err) {
      draft.play = { state: "failed", why: String(err?.message ?? err) };
    }
    cx.notify();
  }

  async notifyAgent(card) {
    try {
      const result = await hc(["send", card.from, `desk: ${card.id} answered; ${answerPath(card.id)}`]);
      if (result.code === 0) return null;
      const output = (result.stderr || result.stdout).trim();
      let message = null;
      try {
        message = JSON.parse(output)?.error?.message;
      } catch {}
      return typeof message === "string" && message ? message : output || `hc send exit ${result.code}`;
    } catch (err) {
      return String(err?.message ?? err);
    }
  }

  async send(card, cx) {
    const draft = this.drafts.get(card.id);
    if (!draft || draft.sending) return;
    if (card.options && !draft.chosen.size) return;
    draft.sending = true;
    draft.error = null;
    cx.notify();
    const answer = { id: card.id };
    if (card.options) answer.choice = card.options.map((o) => o.id).filter((id) => draft.chosen.has(id));
    answer.text = draft.text.value().trim();
    answer.answered_at = new Date().toISOString();
    try {
      await writeTextFile(answerPath(card.id), `${JSON.stringify(answer, null, 2)}\n`, null);
    } catch (err) {
      draft.sending = false;
      draft.error = `답을 저장하지 못했습니다: ${err?.message ?? err}`;
      cx.notify();
      return;
    }
    const why = await this.notifyAgent(card);
    if (why) this.unreached.set(card.id, { card, why, retrying: false });
    draft.sending = false;
    await this.reload(cx);
    cx.notify();
  }

  async retry(id, cx) {
    const entry = this.unreached.get(id);
    if (!entry || entry.retrying) return;
    entry.retrying = true;
    cx.notify();
    const why = await this.notifyAgent(entry.card);
    entry.retrying = false;
    if (why) entry.why = why;
    else this.unreached.delete(id);
    await this.reload(cx);
    cx.notify();
  }

  dismiss(id, cx) {
    this.unreached.delete(id);
    cx.spawn(async (cx) => {
      await this.reload(cx);
      cx.notify();
    });
  }

  toggle(card, optionId, cx) {
    const draft = this.drafts.get(card.id);
    if (card.multi) {
      if (draft.chosen.has(optionId)) draft.chosen.delete(optionId);
      else draft.chosen.add(optionId);
    } else {
      draft.chosen = draft.chosen.has(optionId) ? new Set() : new Set([optionId]);
    }
    cx.notify();
  }

  button(id, label, t, { primary = false, enabled = true, onClick }) {
    return h_flex()
      .id(id)
      .h(30)
      .px(12)
      .flex_none()
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(primary ? t.solid : t.input)
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12)
      .font_medium()
      .when(!enabled, (el) => el.opacity(0.4))
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick))
      .child(label);
  }

  placeholderBox(width, height, label, color, t) {
    return h_flex()
      .w(width)
      .h(height)
      .rounded(6)
      .bg(t.background)
      .items_center()
      .justify_center()
      .px(8)
      .text_size(11)
      .text_color(color)
      .child(div().truncate().child(label));
  }

  cardImage(card, img, index, inner, t) {
    const info = this.picture(card, img.path);
    let view;
    if (info.loading) view = this.placeholderBox(inner, 120, "그림 불러오는 중…", t.dim, t);
    else if (!info.file) view = this.placeholderBox(inner, 64, `그림을 열 수 없습니다: ${info.error ?? ""}`, t.blocked, t);
    else {
      const size = info.w && info.h ? fit(info.w, info.h, inner, MAX_IMAGE_HEIGHT) : null;
      view = h_flex()
        .id(`desk-img-${card.id}-${index}`)
        .w(inner)
        .justify_center()
        .rounded(6)
        .overflow_hidden()
        .bg(t.background)
        .cursor_pointer()
        .tooltip("크게 보기")
        .on_click(() => this.openLarge(info, img.caption))
        .child(size ? image(info.file).w(size.w).h(size.h) : image(info.file).w(inner));
    }
    return v_flex()
      .gap(4)
      .child(view)
      .when(Boolean(img.caption), (el) =>
        el.child(div().text_size(11.5).text_color(t.muted).whitespace_normal().child(img.caption)),
      );
  }

  tile(card, option, draft, tileW, t) {
    const chosen = draft.chosen.has(option.id);
    const boxH = Math.round(tileW * 0.62);
    const info = option.image ? this.picture(card, option.image) : null;
    let picture = null;
    if (info?.loading) picture = this.placeholderBox(tileW - 4, boxH, "불러오는 중…", t.dim, t);
    else if (info && !info.file) picture = this.placeholderBox(tileW - 4, boxH, "그림 없음", t.blocked, t);
    else if (info) {
      const size = info.w && info.h ? fit(info.w, info.h, tileW - 4, boxH) : { w: tileW - 4, h: boxH };
      picture = h_flex()
        .relative()
        .w(tileW - 4)
        .h(boxH)
        .items_center()
        .justify_center()
        .bg(t.background)
        .child(image(info.file).w(size.w).h(size.h))
        .child(
          h_flex()
            .id(`desk-zoom-${card.id}-${option.id}`)
            .absolute()
            .top(6)
            .right(6)
            .size(24)
            .rounded(6)
            .items_center()
            .justify_center()
            .bg("#000000b3")
            .text_color("#ffffff")
            .text_size(13)
            .cursor_pointer()
            .tooltip("크게 보기")
            .hover((s) => s.bg("#000000e6"))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.openLarge(info, option.label);
            })
            .child("⤢"),
        );
    }
    return v_flex()
      .id(`desk-tile-${card.id}-${option.id}`)
      .w(tileW)
      .rounded(8)
      .overflow_hidden()
      .border_2()
      .border_color(chosen ? t.accent : t.border)
      .bg(chosen ? t.selected : t.background)
      .cursor_pointer()
      .hover((s) => s.border_color(chosen ? t.accent : t.input))
      .on_click((_e, cx) => this.toggle(card, option.id, cx))
      .when(Boolean(picture), (el) => el.child(picture))
      .child(
        h_flex()
          .px(8)
          .py(6)
          .gap(6)
          .items_center()
          .child(
            div()
              .size(14)
              .flex_none()
              .rounded(card.multi ? 3 : 7)
              .border_1()
              .border_color(chosen ? t.accent : t.input)
              .bg(chosen ? t.accent : t.background)
              .text_size(10)
              .text_color(t.accent_foreground)
              .flex()
              .items_center()
              .justify_center()
              .when(chosen, (el) => el.child("✓")),
          )
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).whitespace_normal().child(option.label)),
      );
  }

  playRow(card, draft, t) {
    const state = draft.play?.state;
    const status =
      state === "starting" ? ["시작하는 중…", t.dim]
        : state === "started" ? ["실행했습니다", t.done]
          : state === "failed" ? [`실행하지 못했습니다: ${draft.play.why}`, t.blocked]
            : null;
    return h_flex()
      .gap(10)
      .items_center()
      .child(
        this.button(`desk-play-${card.id}`, `▶ ${card.play.label ?? "실행"}`, t, {
          enabled: state !== "starting",
          onClick: (_e, cx) => cx.spawn(async (cx) => this.play(card, cx)),
        }),
      )
      .when(Boolean(status), (el) =>
        el.child(div().flex_1().min_w(0).text_size(11.5).text_color(status[1]).whitespace_normal().child(status[0])),
      );
  }

  cardView(card, near, t) {
    const draft = this.drafts.get(card.id);
    const inner = Math.max(120, Math.floor(this.width - LIST_PADDING * 2 - CARD_PADDING * 2 - 2));
    const tileW = Math.floor((inner - TILE_GAP) / 2);
    const canSend = !draft.sending && (!card.options || draft.chosen.size > 0);
    return v_flex()
      .id(`desk-card-${card.id}`)
      .p(CARD_PADDING)
      .gap(10)
      .rounded(10)
      .border_1()
      .border_color(near ? t.input : t.border)
      .bg(t.surface)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            div().px(6).h(18).rounded(5).bg(t.selected).text_size(10.5).font_medium()
              .text_color(near ? t.foreground : t.muted).flex().items_center().child(card.project),
          )
          .child(div().text_size(10.5).text_color(t.dim).child(card.options ? (card.multi ? "여러 개 고르기" : "하나 고르기") : "판단"))
          .child(div().flex_1())
          .child(div().text_size(10.5).text_color(t.dim).child(ago(card.created))),
      )
      .child(div().text_size(14).font_semibold().text_color(t.foreground).whitespace_normal().child(card.title))
      .when(Boolean(card.body), (el) =>
        el.child(
          div().text_size(12.5).text_color(t.foreground).child(
            TextView.markdown(`desk-body-${card.id}`, card.body).raw_html(false).selectable(true),
          ),
        ),
      )
      .when(card.questions.length > 0, (el) =>
        el.child(
          v_flex().gap(5).children(
            card.questions.map((q, i) =>
              h_flex()
                .gap(6)
                .items_start()
                .child(div().w(18).flex_none().text_size(12.5).font_semibold().text_color(t.accent).child(`${i + 1}.`))
                .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).whitespace_normal().child(q)),
            ),
          ),
        ),
      )
      .when(card.images.length > 0, (el) =>
        el.child(v_flex().gap(10).children(card.images.map((img, i) => this.cardImage(card, img, i, inner, t)))),
      )
      .when(Boolean(card.options), (el) =>
        el.child(
          h_flex().flex_wrap().gap(TILE_GAP).children(card.options.map((o) => this.tile(card, o, draft, tileW, t))),
        ),
      )
      .when(Boolean(card.play), (el) => el.child(this.playRow(card, draft, t)))
      .child(
        Textarea.new(draft.text)
          .w_full()
          .px(10)
          .py(8)
          .rounded(8)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .text_size(12.5)
          .text_color(t.foreground),
      )
      .when(Boolean(draft.error), (el) =>
        el.child(div().text_size(11.5).text_color(t.blocked).whitespace_normal().child(draft.error)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.dim).truncate().child(`${card.from}에게 보냅니다`))
          .child(
            this.button(`desk-send-${card.id}`, draft.sending ? "보내는 중…" : "보내기", t, {
              primary: true,
              enabled: canSend,
              onClick: (_e, cx) => cx.spawn(async (cx) => this.send(card, cx)),
            }),
          ),
      );
  }

  unreachedView(id, entry, t) {
    return v_flex()
      .id(`desk-unreached-${id}`)
      .p(CARD_PADDING)
      .gap(8)
      .rounded(10)
      .border_1()
      .border_color(t.blocked)
      .bg(t.surface)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().px(6).h(18).rounded(5).bg(t.selected).text_size(10.5).text_color(t.muted).flex().items_center().child(entry.card.project))
          .child(div().text_size(10.5).text_color(t.blocked).child("전달 안 됨")),
      )
      .child(div().text_size(13).font_semibold().text_color(t.foreground).whitespace_normal().child(entry.card.title))
      .child(
        div().text_size(11.5).text_color(t.blocked).whitespace_normal()
          .child(`답은 저장했지만 ${entry.card.from}에게 알리지 못했습니다: ${entry.why}`),
      )
      .child(
        h_flex()
          .gap(8)
          .child(div().flex_1())
          .child(this.button(`desk-dismiss-${id}`, "닫기", t, { onClick: (_e, cx) => this.dismiss(id, cx) }))
          .child(
            this.button(`desk-retry-${id}`, entry.retrying ? "알리는 중…" : "다시 알리기", t, {
              primary: true,
              enabled: !entry.retrying,
              onClick: (_e, cx) => cx.spawn(async (cx) => this.retry(id, cx)),
            }),
          ),
      );
  }

  render() {
    if (this.large) return this.large.render();
    const t = theme();
    this.syncWidth();
    const project = this.focusedProject();
    const cards = this.sortedCards(project).filter((card) => this.drafts.has(card.id));
    const waiting = cards.length + this.unreached.size;

    const root = v_flex()
      .id("desk-root")
      .size_full()
      .bg(t.background)
      .text_color(t.foreground)
      .on_size_change((size, cx) => this.rememberWidth(size, cx));

    const header = h_flex()
      .h(40)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .border_b_1()
      .border_color(t.border)
      .child(div().text_size(13).font_semibold().child("데스크"))
      .when(waiting > 0, (el) =>
        el.child(div().px(6).h(18).rounded(5).bg(t.selected).text_size(10.5).text_color(t.muted).flex().items_center().child(`${waiting}개 기다림`)),
      );

    if (!waiting && !this.invalid.length) {
      return root.child(header).child(
        v_flex().flex_1().items_center().justify_center().gap(4)
          .child(div().text_size(12.5).text_color(t.muted).child("기다리는 질문이 없습니다"))
          .child(div().text_size(11).text_color(t.dim).child(this.missing ? "~/.herdr-desk/cards 폴더가 아직 없습니다" : "에이전트가 카드를 올리면 여기에 열립니다")),
      );
    }

    return root.child(header).child(
      v_flex()
        .id("desk-list")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .p(LIST_PADDING)
        .gap(10)
        .children([...this.unreached].map(([id, entry]) => this.unreachedView(id, entry, t)))
        .children(cards.map((card) => this.cardView(card, card.project.trim().toLowerCase() === project, t)))
        .children(
          this.invalid.map((bad) =>
            v_flex()
              .id(`desk-invalid-${bad.name}`)
              .p(10)
              .gap(2)
              .rounded(8)
              .border_1()
              .border_color(t.blocked)
              .child(div().text_size(11.5).font_medium().text_color(t.blocked).child(`읽을 수 없는 카드: ${bad.name}`))
              .child(div().text_size(11).text_color(t.muted).whitespace_normal().child(bad.error)),
          ),
        ),
    );
  }
}

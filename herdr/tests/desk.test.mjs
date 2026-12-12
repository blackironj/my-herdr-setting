import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";

const deskScript = fileURLToPath(new URL("../desk/desk.ps1", import.meta.url));
const modSource = readFileSync(new URL("../app/mods/desk/main.js", import.meta.url), "utf8");
const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

// The desk's own card rules: main.js from ID_PATTERN through parseCard, without the UI.
const rules = modSource.slice(modSource.indexOf("const ID_PATTERN"), modSource.indexOf("const LIST_PADDING"))
  + modSource.slice(modSource.indexOf("function text("), modSource.indexOf("function picturePaths("));
const parseCard = vm.runInNewContext(`${rules}\nparseCard`);

function post(home, card) {
  const file = join(home, "card in.json");
  writeFileSync(file, JSON.stringify(card));
  // pwsh takes $HOME from USERPROFILE on Windows and HOME elsewhere.
  return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", deskScript, "post", file], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: home, HOME: home, HC_TERMINAL_ID: "t-test" },
  });
}

test("desk.ps1 post refuses every card the desk would drop, and posts one it shows", { skip: !hasPwsh && "pwsh not found" }, () => {
  const home = mkdtempSync(join(tmpdir(), "herdr desk home "));
  try {
    const picture = join(home, "a picture.png");
    writeFileSync(picture, "");
    const game = join(home, "game dir");
    mkdirSync(game);
    const good = {
      project: "shardline",
      title: "Keep the emitter?",
      body: "Markdown",
      questions: ["Too bright?"],
      play: { label: "Run build", argv: ["cmd", "/c", "start", "x", "run.bat"], cwd: game },
      images: [{ path: picture, caption: "before" }],
      options: [{ id: "a", label: "Grid", image: picture }],
    };
    const bad = {
      "empty argv entry": { play: { ...good.play, argv: ["cmd", "/c", "start", "", "run.bat"] } },
      "blank argv entry": { play: { ...good.play, argv: ["cmd", "   "] } },
      "argv entry not a string": { play: { ...good.play, argv: ["cmd", 1] } },
      "argv not a list": { play: { ...good.play, argv: "cmd" } },
      "empty argv": { play: { ...good.play, argv: [] } },
      "empty play label": { play: { ...good.play, label: "" } },
      "relative cwd": { play: { ...good.play, cwd: "game dir" } },
      "drive-relative cwd": { play: { ...good.play, cwd: "C:game" } },
      "play not an object": { play: "run.bat" },
      "empty question": { questions: [""] },
      "questions not a list": { questions: "Too bright?" },
      "empty body": { body: "" },
      "empty caption": { images: [{ path: picture, caption: "" }] },
      "null images": { images: null },
      "empty option id": { options: [{ id: " ", label: "Grid" }] },
      "null option image": { options: [{ id: "a", label: "Grid", image: null }] },
      "blank title": { title: " " },
    };

    for (const [name, change] of Object.entries(bad)) {
      const card = { ...good, ...change };
      assert.throws(
        () => parseCard("c.json", JSON.stringify({ id: "c", from: "t-test", created: new Date().toISOString(), ...card })),
        undefined,
        `the desk accepts the "${name}" card`,
      );
      const result = post(home, card);
      assert.notEqual(result.status, 0, `post accepted the "${name}" card`);
    }
    assert.equal(existsSync(join(home, ".herdr-desk", "cards")), false);

    const result = post(home, good);
    assert.equal(result.status, 0, result.stderr);
    const [name] = readdirSync(join(home, ".herdr-desk", "cards"));
    const shown = parseCard(name, readFileSync(join(home, ".herdr-desk", "cards", name), "utf8"));
    assert.deepEqual([...shown.play.argv], good.play.argv);
    assert.equal(shown.from, "t-test");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { chars } = require("../ui/core.js");
const { englishRegions, areaText, areaTranslator } = require("../ui/area.js");
global.t = require("../ui/i18n.js").t;

const area = { x: 0, y: 0, w: 1000, h: 100 };
const glyphs = (s) => chars([[s, 0, 0, s.length / 100, .2]], area, [], () => 1);

test("mixed rows keep Chinese, numbers, emails and URLs outside the drawing bounds", () => {
  const mixed = glyphs("中文 Settings 账户 2026");
  assert.deepEqual(englishRegions(mixed), [
    { text: "Settings", x: 30, y: 0, w: 80, h: 20 },
  ]);
  const words = glyphs("Read https://site.test/help 联系 a@b.io 123 Save.");
  assert.deepEqual(englishRegions(words).map((v) => v.text), ["Read", "Save."]);
  assert.equal(areaText({ dictionary: true, text: "n. 文件，文档" }), "文件");
});

test("OCR words on one baseline form a phrase without joining other columns or masked rows", () => {
  const rows = [
    ["Sign", .01, .2, .04, .2], ["in", .06, .2, .02, .2],
    ["Help", .22, .2, .04, .2], ["Private", .01, .6, .07, .2],
  ];
  const mask = { x: 20, y: 63, w: 10, h: 10 };
  const regions = englishRegions(chars(rows, area, [mask], () => 1));
  assert.deepEqual(regions.map((r) => r.text), ["Sign in", "Help"]);
});

test("a pending request waits for OCR, deduplicates text and drops stale results", async () => {
  let release, calls = [];
  const view = areaTranslator(() => {}, (op, texts) => {
    calls.push([op, texts]);
    return new Promise((resolve) => { release = resolve; });
  }, () => {});
  view.toggle();
  assert.equal(view.busy, true);
  assert.equal(calls.length, 0);
  view.ready(null, glyphs("Save 保存 Save"));
  assert.deepEqual(calls, [["translate_area", ["Save"]]]);
  view.invalidate();
  release([{text: "保存"}]);
  await Promise.resolve();
  assert.equal(view.active, false);
  assert.equal(view.key, "translateArea");
});

test("no English makes no request and a missing resource leaves the original visible", async () => {
  const messages = [];
  let calls = 0;
  const view = areaTranslator(() => {}, async () => {
    calls++;
    return [{ error: "modelMissing" }];
  }, (s) => messages.push(s));
  view.ready(null, glyphs("账户设置 123"));
  await view.toggle();
  assert.equal(calls, 0);
  assert.equal(messages.at(-1), t("noEnglish"));
  view.ready(null, glyphs("Please continue"), true);
  await view.toggle();
  assert.equal(calls, 1);
  assert.equal(messages.at(-1), t("modelMissing"));
  assert.equal(view.active, false);
});

function prose(lines) {
  const rows = lines.map(([s, x, y, w, h]) => [s, x/1000, y/1000, w/1000, h/1000]);
  return chars(rows, { ...area, h: 1000 }, [], () => 1);
}

test("five OCR lines with full-width punctuation and a short tail form one request", () => {
  const letters = prose([
    ["New research shows how to improve a service", 56, 94, 896, 42],
    ["with a system for identifying and removing stale", 48, 153, 905, 59],
    ["content. The new system, Decay Filtering （SDF）， is", 56, 226, 900, 44],
    ["already in use and affects the content shown to", 54, 290, 895, 44],
    ["users.", 56, 364, 106, 28],
  ]);
  const regions = englishRegions(letters);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].rows.length, 5);
  assert.match(regions[0].text, /stale content\..+Filtering \(SDF\), is already.+to users\.$/);
});

test("mixed text, adjacent controls, columns and separate paragraphs stay separate", () => {
  const start = ["An English line with several consecutive words", 40, 20, 540, 24];
  for (const row of [
    ["中文 and the rest of this text", 40, 56, 510, 24],
    ["and the rest of the line.", 360, 56, 440, 24],
    ["and the rest of the line.", 40, 170, 440, 24],
    ["Save", 40, 56, 54, 24],
  ]) {
    const regions = englishRegions(prose([start, row]));
    assert.equal(regions.length, 2);
    assert.equal(regions[0].text, start[0]);
  }
});

test("paragraph lines share size, start and spacing, with acronyms and punctuation attached", () => {
  const { paragraphLayout } = require("../ui/area.js");
  const ctx = { measureText: (s) => ({ width: Array.from(s).length * 10 }) };
  const rows = [0, 1, 2, 3].map((i) => ({ x: 12 + i%2, y: i*32, w: 125, h: 20 }));
  const text = "研究人员发布新系统，应用过滤（SDF）技术。 目前已在使用。";
  const lines = paragraphLayout(ctx, text, rows);
  assert.equal(lines.map((l) => l.text).join(""), text.replace(" ", ""));
  assert.equal(lines[0].text, "研究人员发布新系统，");
  assert.ok(lines.some((l) => l.text.includes("（SDF）")));
  lines.forEach((l, i) => {
    assert.equal(l.font, lines[0].font);
    assert.equal(l.x, lines[0].x);
    assert.equal(l.y, lines[0].y + i*32);
    assert.ok(ctx.measureText(l.text).width <= 125);
    assert.doesNotMatch(l.text, /^[，。）]/);
  });
});

test("a short final word follows the paragraph pitch despite a shallow OCR box", () => {
  for (const [prevHeight, lastHeight] of [[52, 28], [57, 24], [46, 22]]) {
    const rows = [
      ["This paragraph describes how we display content", 8, 40, 1177, 42],
      ["and explains the changes that are visible to", 0, 127 - prevHeight / 2, 1154, prevHeight],
      ["users.", 8, 193 - lastHeight / 2, 106, lastHeight],
    ];
    for (const sample of [rows, rows.slice(1)]) {
      const blocks = englishRegions(prose(sample));
      assert.equal(blocks.length, 1);
      assert.equal(blocks[0].rows.length, sample.length);
      assert.ok(blocks[0].text.endsWith("visible to users."));
    }
  }
});

test("small labels, distant footnotes and new columns stay out of the paragraph", () => {
  const lines = [
    ["This paragraph describes how we display content", 8, 40, 1177, 42],
    ["and explains the changes that are visible to", 0, 101, 1154, 52],
  ];
  for (const tail of [
    ["Save", 8, 179, 106, 28],
    ["notes.", 8, 201, 106, 28],
    ["users.", 170, 179, 106, 28],
    ["fine print in a separate text block.", 8, 179, 715, 28],
    ["用户 users.", 8, 179, 160, 28],
  ]) {
    assert.equal(englishRegions(prose([...lines, tail])).length, 2, tail[0]);
  }
});

const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { I18N, setLang, getLang, t } = require("../ui/i18n.js");

test("zh and en dictionaries have identical non-empty keys and placeholders", () => {
  const zhKeys = Object.keys(I18N.zh).sort();
  const enKeys = Object.keys(I18N.en).sort();
  assert.deepEqual(enKeys, zhKeys);
  for (const key of zhKeys) {
    assert.equal(typeof I18N.zh[key], "string");
    assert.equal(typeof I18N.en[key], "string");
    assert(I18N.zh[key].length > 0, "empty zh key: " + key);
    assert(I18N.en[key].length > 0, "empty en key: " + key);
    const zhVars = (I18N.zh[key].match(/\{[^}]+\}/g) || []).sort();
    const enVars = (I18N.en[key].match(/\{[^}]+\}/g) || []).sort();
    assert.deepEqual(enVars, zhVars, "placeholder mismatch for key: " + key);
  }
});

test("setLang and t interpolate and switch languages", () => {
  setLang("en");
  assert.equal(getLang(), "en");
  assert.equal(t("appName"), "ZyShot");
  assert.equal(t("quitPins", { pins: 3 }), "3 pinned image(s) will be closed.");
  setLang("zh");
  assert.equal(getLang(), "zh");
  assert.equal(t("appName"), "指影截图");
  assert.equal(t("quitPins", { pins: 3 }), "将关闭 3 张贴图。");
});

test("ui scripts contain no hardcoded Chinese strings outside comments", () => {
  const uiDir = path.join(__dirname, "../ui");
  for (const file of ["area.js", "translation.js", "app.js", "tools.js", "editor.js"]) {
    const src = fs
      .readFileSync(path.join(uiDir, file), "utf8")
      .replace(/\/\/[^\n]*/g, "");
    const match = src.match(/[\u4e00-\u9fff]+/);
    assert.equal(match, null, file + " still has hardcoded Chinese: " + match?.[0]);
  }
});

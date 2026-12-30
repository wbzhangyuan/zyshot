const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the actual pin handlers. Only the WebView, canvas and native IPC are stubs.
const rows = [["20481", 0.1, 0.2, 0.1, 0.1]];
async function openPin(results = [rows], width = 1000, height = 200, onSave = null) {
  const calls = [], tip = {}, events = {};
  const ctx = {
    clearRect() {}, drawImage() {}, fillRect() {}, save() {}, restore() {},
    measureText: () => ({ width: 12 }),
  };
  let canvas;
  const main = { append(el) { if (el.getContext) canvas = el; } };
  const app = {
    __TAURI__: {
      webviewWindow: { getCurrentWebviewWindow: () => ({ label: "pin1" }) },
      core: { async invoke(cmd, args, options) {
        if (cmd === "frame") return new ArrayBuffer(10);
        if (cmd === "output") {
          calls.push([options.headers.operation]);
          if (options.headers.operation === "save" && onSave) return onSave();
          const next = results.shift();
          if (next instanceof Error) throw next;
          return JSON.stringify(next);
        }
        calls.push([args.op, args.arg]);
        if (args.op === "copy_prepare") app.pinCopyReady();
      } },
    },
    document: {
      querySelector: (s) => s === "main" ? main : tip,
      createElement: () => ({
        style: {}, getContext: () => ctx, setPointerCapture() {},
        toBlob: (cb) => cb(new Blob(["png"])),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: width / 2, height: height / 2 }),
      }),
    },
    Image: class { naturalWidth = width; naturalHeight = height; async decode() {} },
    addEventListener(key, cb) { events[key] = cb; },
    getComputedStyle: () => ({ fontFamily: "sans-serif" }),
    Blob, URL: { createObjectURL: () => "blob:pin" }, clearTimeout,
    setTimeout: (...args) => setTimeout(...args).unref(),
  };
  app.window = app;
  vm.createContext(app);
  for (const name of ["core", "i18n", "area", "editor", "app"]) {
    vm.runInContext(fs.readFileSync(require.resolve("../ui/" + name + ".js"), "utf8"), app);
  }
  await app.pinView();
  await new Promise(setImmediate);
  const point = (x, y) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, preventDefault() {} });
  async function drag(x, y, extra) {
    const start = calls.length;
    canvas.onpointerdown({ ...point(x, y), ...extra });
    canvas.onpointermove(point(85, 25));
    canvas.onpointerup(point(85, 25));
    await app.pinMenuAction("toolTextCopy");
    return calls.slice(start).find(([op]) => op === "text" || op === "drag");
  }
  return { app, calls, tip, drag, events };
}

test("从字边拖选命中最近字符，空白和 Alt 仍可移动贴图", async () => {
  const { drag, tip } = await openPin();
  assert.deepEqual(await drag(48, 25), ["text", "2048"]);
  assert.ok(!tip.textContent, "复制成功后不弹出提示");
  assert.deepEqual(await drag(55, 18), ["text", "2048"]);
  assert.equal((await drag(35, 25))[0], "drag");
  assert.equal((await drag(55, 25, { altKey: true }))[0], "drag");
});

test("按空格移动后在其他窗口松键，回到贴图能直接拖选", async () => {
  const { app, drag, events } = await openPin();
  app.onkeydown({ code: "Space", key: " " });
  assert.equal((await drag(55, 25))[0], "drag");
  events.blur?.();
  assert.deepEqual(await drag(55, 25), ["text", "2048"]);
});

test("贴图首次识别失败后自动重试，复制精确子串", async () => {
  const { drag, calls } = await openPin([new Error("timeout"), rows]);
  assert.deepEqual(await drag(55, 25), ["text", "2048"]);
  assert.equal(calls.filter(([op]) => op === "ocr").length, 2);
});

test("识别连续失败后可原地重试，不无限重发", async () => {
  const error = new Error("offline OCR");
  const { app, calls, drag, tip } = await openPin([error, error, rows]);
  assert.ok(!tip.textContent, "OCR failure must not cover the pinned image");
  assert.equal(calls.find(([op]) => op === "copy_notice")?.[1][0], "文字识别失败，右键重试");
  assert.equal(calls.filter(([op]) => op === "ocr").length, 2);
  await app.pinMenuAction("retryOcr");
  assert.deepEqual(await drag(55, 25), ["text", "2048"]);
  assert.ok(calls.some(([op, arg]) => op === "copy_position" && arg === null),
    "retry must hide the failed notice");
});

test("小贴图放大补边后，文字仍映射回原位置；空结果用原图重试", async () => {
  const padded = [["20481", 112 / 224, 52 / 124, 100 / 224, 20 / 124]];
  const original = [["20481", 0.5, 0.4, 0.5, 0.2]];
  for (const results of [[padded], [[], original]]) {
    const { drag } = await openPin(results, 200, 100);
    assert.deepEqual(await drag(55, 25), ["text", "2048"]);
  }
});

test("长贴图后段失败时前段仍可选字，重试不叠加旧字框", async () => {
  const first = [["20481", 0.1, 40 / 2200, 0.1, 20 / 2200]];
  const error = new Error("timeout");
  const { drag, app } = await openPin([first, error, error, [], []], 1000, 2400);
  assert.deepEqual(await drag(55, 25), ["text", "2048"]);
  await app.pinMenuAction("retryOcr");
  assert.equal((await drag(55, 25))[0], "drag");
});

test("贴图保存中忽略重复保存，取消或完成后恢复可再次保存", async () => {
  let releaseSave;
  const saveCalls = [];
  const { app, tip, calls } = await openPin([rows], 1000, 200, () => {
    saveCalls.push(saveCalls.length + 1);
    return new Promise((resolve) => {
      releaseSave = resolve;
    });
  });
  const first = app.pinMenuAction("savePng");
  const dup = app.pinMenuAction("savePng");
  await dup;
  assert.equal(saveCalls.length, 1);
  releaseSave("cancel");
  await first;
  assert.ok(!tip.textContent);

  const second = app.pinMenuAction("savePng");
  assert.equal(saveCalls.length, 2);
  releaseSave("ok");
  await second;
  await new Promise(setImmediate);
  assert.ok(!tip.textContent);
  assert.equal(calls.find(([op]) => op === "copy_notice")?.[1][0], "图片已保存");
});

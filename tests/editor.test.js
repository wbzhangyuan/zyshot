const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the real editor Escape state machine (handleShotEscape & onkeydown).
async function openEditor({ onSave = null, onOcr = null, onTranslateArea = null } = {}) {
  const calls = [];
  const docListeners = new Map();
  const winListeners = new Map();

  function makeEl(tag) {
    const classes = new Set();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {},
      hidden: false,
      disabled: false,
      value: "",
      textContent: "",
      innerHTML: "",
      children,
      parentElement: null,
      offsetWidth: 40,
      offsetHeight: 32,
      classList: {
        add: (...c) => c.forEach((v) => classes.add(v)),
        remove: (...c) => c.forEach((v) => classes.delete(v)),
        toggle: (v, force) => {
          const on = force === undefined ? !classes.has(v) : !!force;
          if (on) classes.add(v);
          else classes.delete(v);
        },
        contains: (v) => classes.has(v),
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === "object") {
            n.parentElement = el;
            children.push(n);
          }
        }
      },
      replaceChildren(...nodes) {
        children.length = 0;
        el.append(...nodes);
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c.contains?.(target));
      },
      get childElementCount() {
        return children.length;
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (node) => {
          if (sel === "[data-icon]") return Boolean(node.dataset?.icon);
          if (sel === ".choices") return node.classList.contains("choices");
          if (sel === ".choices:not([hidden])")
            return node.classList.contains("choices") && !node.hidden;
          if (sel === ".translation") return node.classList.contains("translation");
          if (sel.startsWith("[data-icon=")) {
            const want = sel.slice(11, -1).replace(/^["']|["']$/g, "");
            return node.dataset?.icon === want;
          }
          return node.tagName === sel.toUpperCase();
        };
        const walk = (node) => {
          for (const c of node.children || []) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 1000,
        bottom: 600,
        width: 1000,
        height: 600,
      }),
      focus() {},
      blur() {
        el.onblur?.();
      },
      click() {
        el.onclick?.({ currentTarget: el });
      },
      setPointerCapture() {},
    };
    if (tag === "canvas") {
      const ctx = {
        canvas: el,
        drawImage() {},
        fillRect() {},
        strokeRect() {},
        clearRect() {},
        beginPath() {},
        rect() {},
        ellipse() {},
        arc() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        save() {},
        restore() {},
        setLineDash() {},
        translate() {},
        rotate() {},
        fillText() {},
        measureText: (s) => ({ width: String(s).length * 10 }),
        getImageData: () => ({ data: new Uint8ClampedArray(48 * 20 * 4) }),
      };
      el.getContext = () => ctx;
      el.toBlob = (cb) => cb(new Blob(["png"]));
    }
    return el;
  }

  const main = makeEl("main");
  const tip = makeEl("div");
  const dialog = makeEl("dialog");
  const dialogP = makeEl("p");
  const dialogFooter = makeEl("footer");
  dialog.append(dialogP, dialogFooter);
  dialog.open = false;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = (val) => {
    dialog.returnValue = val;
    dialog.open = false;
    dialog.onclose?.();
  };
  const body = makeEl("body");
  body.append(main, tip, dialog);

  const document = {
    body,
    querySelector: (s) => {
      if (s === "main") return main;
      if (s === "dialog") return dialog;
      if (s === "#tip") return tip;
      return body.querySelector(s);
    },
    querySelectorAll: (s) => body.querySelectorAll(s),
    createElement: (tag) => makeEl(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };

  const app = {
    innerWidth: 1000,
    innerHeight: 600,
    devicePixelRatio: 1,
    localStorage: { getItem: () => "on", setItem() {} },
    __TAURI__: {
      webviewWindow: { getCurrentWebviewWindow: () => ({ label: "shot0" }) },
      core: {
        async invoke(cmd, args, options) {
          if (cmd === "frame") return new ArrayBuffer(10);
          if (cmd === "output") {
            const op = options.headers.operation;
            calls.push(["output", op]);
            if (op === "save" && onSave) return onSave();
            if (op === "ocr") return JSON.stringify(onOcr ? onOcr() : []);
            return "ok";
          }
          calls.push([args.op, args.arg]);
          if (args.op === "translate_area" && onTranslateArea)
            return onTranslateArea(args.arg);
          return null;
        },
      },
    },
    document,
    Image: class {
      width = 1000;
      height = 600;
      naturalWidth = 1000;
      naturalHeight = 600;
      async decode() {}
    },
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    Blob,
    URL: { createObjectURL: () => "blob:shot", revokeObjectURL() {} },
    clearTimeout,
    setTimeout: (...a) => setTimeout(...a).unref(),
  };
  app.window = app;
  vm.createContext(app);
  for (const name of ["core", "i18n", "translation", "area", "app", "tools", "editor"]) {
    vm.runInContext(
      fs.readFileSync(require.resolve("../ui/" + name + ".js"), "utf8"),
      app,
    );
  }
  await app.editor();
  const display = main.children.find((c) => c.tagName === "CANVAS");
  const pt = (x, y) => ({
    clientX: x,
    clientY: y,
    button: 0,
    pointerId: 1,
    preventDefault() {},
  });
  function drag(x, y, u, v) {
    display.onpointerdown(pt(x, y));
    display.onpointermove(pt(u, v));
    display.onpointerup(pt(u, v));
  }
  const clickIcon = (id) => {
    const btn = main.querySelector(`[data-icon="${id}"]`);
    assert.ok(btn, "missing icon " + id);
    btn.click();
  };
  return { app, calls, main, dialog, display, pt, drag, clickIcon };
}

test("无选区和已框选无工具态调用 handleShotEscape 直接关闭截图", async () => {
  const s1 = await openEditor();
  assert.equal(s1.app.handleShotEscape(), true);
  assert.deepEqual(
    s1.calls.filter(([op]) => op === "close"),
    [["close", null]],
  );

  const s2 = await openEditor();
  s2.drag(100, 100, 400, 300);
  assert.equal(s2.app.handleShotEscape(), true);
  assert.deepEqual(
    s2.calls.filter(([op]) => op === "close"),
    [["close", null]],
  );
});

test("拖拽中、工具下拉、激活工具与翻译弹层按优先级逐级退回后再取消", async () => {
  const { app, calls, main, display, pt, drag, clickIcon } = await openEditor();

  // 1. 拖拽进行中按 Esc 先中止当前拖拽，不关闭截图；再按一次才关闭
  display.onpointerdown(pt(100, 100));
  display.onpointermove(pt(240, 220));
  assert.equal(app.handleShotEscape(), true);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);
  display.onpointerup(pt(240, 220));

  // 2. 框选后打开形状下拉菜单，先关菜单，再清工具，再关截图
  drag(100, 100, 500, 360);
  const moreBtns = main.querySelectorAll('[data-icon="down"]');
  moreBtns[0].click();
  assert.ok(main.querySelector(".choices:not([hidden])"), "dropdown should open");
  assert.equal(app.handleShotEscape(), true);
  assert.equal(main.querySelector(".choices:not([hidden])"), null);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);

  // 3. 激活箭头工具后，先清工具再关截图
  clickIcon("↗");
  assert.equal(app.handleShotEscape(), true);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);

  // 4. 翻译浮层打开时优先关闭翻译浮层
  const trans = app.document.createElement("div");
  trans.className = "translation";
  main.append(trans);
  assert.equal(app.handleShotEscape(), true);
  assert.equal(app.document.querySelector(".translation"), null);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);

  // 5. 全部清空后再次 Esc 才关闭截图
  assert.equal(app.handleShotEscape(), true);
  assert.equal(calls.filter(([op]) => op === "close").length, 1);
});

test("存在标注时 Esc 弹出确认框，保存锁定或文本输入中不误取消截图", async () => {
  let releaseSave;
  const { app, calls, dialog, drag, clickIcon } = await openEditor({
    onSave: () =>
      new Promise((resolve) => {
        releaseSave = resolve;
      }),
  });

  drag(100, 100, 500, 360);
  clickIcon("↗");
  drag(150, 150, 300, 220);

  // 第一次 Esc 退出工具，第二次因存在标注打开确认框
  assert.equal(app.handleShotEscape(), true);
  assert.equal(dialog.open, false);
  assert.equal(app.handleShotEscape(), true);
  assert.equal(dialog.open, true);
  // 对话框打开时再次调用 handleShotEscape 返回 false，不绕过确认框
  assert.equal(app.handleShotEscape(), false);
  // 点击“取消”保留截图
  dialog.children[1].children[0].click();
  assert.equal(dialog.open, false);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);

  // 保存进行中（locked=true）调用 handleShotEscape 返回 false，不误关
  clickIcon("save");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(app.handleShotEscape(), false);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);
  releaseSave("cancel");
  await new Promise((r) => setTimeout(r, 10));

  // 保存结束后恢复响应 Esc：弹确认框并点“放弃”关闭
  assert.equal(app.handleShotEscape(), true);
  assert.equal(dialog.open, true);
  dialog.children[1].children[1].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.filter(([op]) => op === "close").length, 1);
});

test("文本标注输入中 handleShotEscape 不绕过 textarea 的 Esc 逻辑", async () => {
  const { app, calls, display, pt, drag, clickIcon } = await openEditor();
  drag(100, 100, 500, 360);
  clickIcon("T");
  display.onpointerdown(pt(200, 200));
  assert.equal(app.handleShotEscape(), false);
  assert.equal(calls.filter(([op]) => op === "close").length, 0);
});

const $ = (s) => document.querySelector(s),
  main = $("main"),
  dialog = $("dialog");
const invoke = window.__TAURI__.core.invoke,
  label = window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label;
const act = (op, arg = null) => invoke("action", { op, arg });
const output = (operation, data, offset) =>
  invoke("output", data, {
    headers: offset
      ? { operation, "origin-offset": JSON.stringify(offset) }
      : { operation },
  });
const quickCopy = () => localStorage.getItem("doubleClickCopy") !== "off";
async function reveal() {
  // WebKit may suspend animation callbacks in a fully hidden window.
  await new Promise((done) => {
    const timeout = setTimeout(done, 100);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        done();
      }),
    );
  });
  await act("ready");
}
let timer, saveBeforeQuit, activeLong, onLangChanged, windowsPlatform = false;
window.applyLang = (lang) => {
  dismissTranslation();
  setLang(lang);
  onLangChanged?.();
};
function notice(s, ms = 4500) {
  clearTimeout(timer);
  $("#tip").hidden = !s;
  $("#tip").textContent = String(s);
  timer = setTimeout(() => ($("#tip").hidden = true), ms);
}
window.onunhandledrejection = (e) => notice(e.reason);
function button(parent, title, fn, cls = "") {
  const b = document.createElement("button");
  b.textContent = title;
  b.className = cls;
  b.onclick = fn;
  parent.append(b);
  return b;
}
function ask(s, options) {
  return new Promise((resolve) => {
    dialog.querySelector("p").textContent = s;
    const bar = dialog.querySelector("footer");
    bar.replaceChildren();
    dialog.returnValue = "cancel";
    dialog.onclose = () => resolve(dialog.returnValue);
    options.forEach((v) => {
      const [id, text] = Array.isArray(v) ? v : [v, v];
      button(bar, text, () => dialog.close(id));
    });
    dialog.showModal();
  });
}
let paused = false;
function screenChanged() {
  activeLong?.pause();
  window.positionPinCopy?.();
  notice(t("screenChanged"));
}
async function privacyPause() {
  if (paused) return;
  paused = true;
  window.stopAreaTranslation?.();
  window.positionPinCopy?.();
  dismissTranslation();
  activeLong?.pause();
  main.style.visibility = "hidden";
  if (dialog.open) dialog.close("cancel");
  const choice = await ask(t("privacyPausePrompt"), [
    ["discard", t("discard")],
    ["continue", t("continue")],
  ]);
  if (choice === "discard") await act("close");
  else {
    main.style.visibility = "";
    paused = false;
    window.positionPinCopy?.();
  }
}
async function quit() {
  if (dialog.open || activeLong) {
    notice(t("finishCurrentOp"));
    return;
  }
  const { pins } = await act("info");
  const result = await ask(
    t("quitTitle") +
      (pins ? " " + t("quitPins", { pins }) : "") +
      (saveBeforeQuit ? " " + t("quitCurrentShot") : ""),
    saveBeforeQuit
      ? [
          ["cancel", t("cancel")],
          ["discard", t("discard")],
          ["save", t("save")],
        ]
      : [
          ["cancel", t("cancel")],
          ["quit", t("quit")],
        ],
  );
  if (result === "cancel" || (result === "save" && !(await saveBeforeQuit())))
    return;
  await act("exit");
}
function aboutDetails(area) {
  const history = part(area, "details", "", "about-details");
  part(history, "summary", t("changelog"));
  const list = part(history, "dl");
  for (const [version, key] of [
    ["0.4.5", "changesScroll"],
    ["0.4.4", "changesShortLine"],
    ["0.4.3", "changesParagraph"],
    ["0.4.2", "changesShortcut"],
    ["0.4.1", "changesQuickCopyPosition"],
    ["0.4.0", "changesAbout"],
    ["0.3.1", "changesQuickCopy"],
    ["0.3.0", "changesArea"],
    ["0.2.3", "changesSettings"],
    ["0.2.2", "changesTranslationWindow"],
    ["0.2.1", "changesCopyWindow"],
    ["0.2.0", "changesTranslation"],
    ["0.1.8", "changesPinMenu"],
    ["0.1.4", "changesPinZoom"],
    ["0.1.2", "changesSelection"],
  ]) {
    part(list, "dt", "v" + version);
    part(list, "dd", t(key));
  }

  const licenses = part(area, "details", "", "about-details");
  part(licenses, "summary", t("licenses"));
  licenses.ontoggle = async () => {
    if (!licenses.open || licenses.querySelector("pre")) return;
    const pre = part(licenses, "pre", t("loadingLicenses"));
    pre.setAttribute("role", "status");
    try {
      pre.textContent = await act("translation_license");
    } catch {
      pre.remove();
      licenses.open = false;
      if (licenses.isConnected) notice(t("licenseError"));
    }
  };
}
async function settings(initialTab = 0) {
  $("#shortcut")?.blur();
  main.className = "settings";
  main.innerHTML =
    '<nav><strong><img src="logo.png" alt="">' +
    t("appName") +
    '</strong></nav><aside tabindex="0" role="separator" aria-label="' +
    t("resizeSidebar") +
    '"></aside><article></article>';
  const aside = $("aside"),
    area = $("article");
  function side(n) {
    n = clamp(n, 148, Math.max(148, Math.min(300, innerWidth - 376)));
    main.style.setProperty("--side", n + "px");
    localStorage.side = n;
  }
  side(+localStorage.side || 176);
  onresize = () => side(+localStorage.side);
  aside.onpointerdown = (e) => aside.setPointerCapture(e.pointerId);
  aside.onpointermove = (e) => {
    if (aside.hasPointerCapture(e.pointerId)) side(e.clientX);
  };
  aside.ondblclick = () => side(176);
  aside.onkeydown = (e) => {
    if (["ArrowRight", "ArrowLeft"].includes(e.key))
      side(+localStorage.side + (e.key === "ArrowRight" ? 8 : -8));
  };
  let current = initialTab;
  const names = [
    t("tabShortcuts"),
    t("tabGeneral"),
    t("tabPermissions"),
    t("tabTranslation"),
    t("tabAbout"),
  ];
  onLangChanged = () => settings(current);
  window.showAbout = () => tab(4);
  async function tab(i) {
    current = i;
    $("#shortcut")?.blur();
    const info = await act("info");
    if (info.lang && info.lang !== getLang()) {
      setLang(info.lang);
      return settings(i);
    }
    document
      .querySelectorAll("nav button")
      .forEach((b, j) => b.classList.toggle("active", i === j));
    area.innerHTML = "<h1>" + names[i] + "</h1>";
    if (i === 3) return translationSettings(area, info.platform);
    if (i === 4) {
      area.innerHTML +=
        '<header class="about-info"><img width="56" alt="" src="logo.png"><h2>' +
        t("appName") +
        " " +
        info.version +
        "</h2><p>" +
        info.platform +
        " · " +
        info.arch +
        "</p></header><p>" +
        t("aboutPrivacy") +
        "</p>";
      aboutDetails(area);
      return;
    }
    if (i === 1) {
      area.innerHTML +=
        '<section><span>' +
        t("languageLabel") +
        '</span><div class="seg" role="group" aria-label="' +
        t("languageLabel") +
        '"><button type="button" data-lang="zh">' +
        t("langZh") +
        '</button><button type="button" data-lang="en">' +
        t("langEn") +
        "</button></div></section>" +
        (info.platform === "macos"
          ? '<section><label for="dockIcon">' +
            t("dockIconLabel") +
            '</label><input type="checkbox" role="switch" id="dockIcon"><p class="desc">' +
            t("dockIconDesc") +
            "</p></section>"
          : "");
      area.querySelectorAll("[data-lang]").forEach((btn) => {
        const code = btn.dataset.lang;
        btn.classList.toggle("active", info.lang === code);
        btn.onclick = async () => {
          if (info.lang === code) return;
          try {
            await act("lang", code);
            setLang(code);
            await settings(1);
            notice(t("savedSettings"), 1200);
          } catch (e) {
            notice(e || t("saveSettingsFailed"));
          }
        };
      });
      const dockToggle = $("#dockIcon");
      if (dockToggle) {
        dockToggle.checked = info.dock !== false;
        dockToggle.onchange = async () => {
          try {
            await act("dock", dockToggle.checked);
            notice(t("savedSettings"), 1200);
          } catch (e) {
            dockToggle.checked = !dockToggle.checked;
            notice(e || t("saveSettingsFailed"));
          }
        };
      }
      return;
    }
    if (i === 2) {
      area.innerHTML +=
        "<p>" +
        t("permIntro") +
        "</p><section>" +
        t("screenRecording") +
        "　" +
        (info.platform === "windows"
          ? t("checkedOnCapture")
          : info.access
            ? t("available")
            : t("permDenied")) +
        "</section><p>" +
        t("localOcr") +
        " · " +
        (info.platform === "windows" ? t("winOcrHint") : t("macOcrHint")) +
        "</p>";
      button(area, t("recheck"), () => tab(2));
      return;
    }
    area.innerHTML +=
      "<p>" +
      t("shortcutIntro") +
      '</p><section><label for="shortcut">' +
      t("globalCapture") +
      '</label><input id="shortcut" readonly aria-describedby="hint"></section>' +
      '<p id="hint" role="status"></p>' +
      '<section><label for="quickCopy">' +
      t("quickCopyLabel") +
      '</label><input type="checkbox" role="switch" id="quickCopy"><p class="desc">' +
      t("quickCopyDesc") +
      " " +
      t("quickCopyNote") +
      "</p></section><footer></footer>";
    const toggle = $("#quickCopy");
    toggle.checked = quickCopy();
    toggle.onchange = () => {
      try {
        localStorage.setItem(
          "doubleClickCopy",
          toggle.checked ? "on" : "off",
        );
        notice(t("savedSettings"), 1200);
      } catch {
        toggle.checked = !toggle.checked;
        notice(t("saveSettingsFailed"));
      }
    };
    const key = $("#shortcut"),
      hint = $("#hint"),
      reset = button(area.querySelector("footer"), t("resetDefault"), () =>
        save("F3"),
      );
    function display() {
      key.value = info.key || t("unbound");
      reset.disabled = info.key === "F3";
      hint.textContent = !info.key
        ? t("registerFailed")
        : info.platform === "macos" && info.key === "F3"
          ? t("macF3Hint")
          : t("shortcutHint");
    }
    display();
    key.onfocus = () => {
      act("record", true);
      key.value = t("pressKeys");
      hint.textContent = t("escCancelRecord");
    };
    key.onblur = () => {
      act("record", false);
      display();
    };
    async function save(value) {
      key.blur();
      if (value === info.key || key.disabled) return;
      key.disabled = reset.disabled = true;
      key.value = value;
      hint.textContent = t("savingShortcut");
      try {
        await act("bind", value);
        info.key = value;
        display();
        if (key.isConnected) notice(t("shortcutSaved"), 1200);
      } catch (e) {
        display();
        hint.textContent = String(e || t("saveSettingsFailed"));
      } finally {
        key.disabled = false;
      }
    }
    key.onkeydown = (e) => {
      if (e.key === "Tab") return;
      e.preventDefault();
      if (e.repeat || e.isComposing) return;
      if (e.key === "Escape") {
        key.blur();
        return;
      }
      if (["Control", "Alt", "Meta", "Shift"].includes(e.key)) return;
      if (!/^(F([1-9]|1[0-2])|Key[A-Z]|Digit[0-9])$/.test(e.code)) {
        hint.textContent = t("shortcutHint");
        return;
      }
      const k = e.code.replace(/^Key|^Digit/, "");
      const mods = [
        e.ctrlKey && "Ctrl",
        e.altKey && "Alt",
        e.metaKey && "Super",
        e.shiftKey && "Shift",
      ].filter(Boolean);
      if (!mods.length && !/^F\d/.test(k)) {
        hint.textContent = t("needModifier");
        return;
      }
      save([...mods, k].join("+"));
    };
  }
  names.forEach((v, i) => button($("nav"), v, () => tab(i)));
  onblur = () => $("#shortcut")?.blur();
  await tab(initialTab);
}
async function bitmap(region = null) {
  const bytes = await invoke("frame", { live: !!region, region }),
    blob = new Blob([bytes], { type: "image/png" });
  const im = new Image();
  im.src = URL.createObjectURL(blob);
  await im.decode();
  URL.revokeObjectURL(im.src);
  return im;
}
function showPinMenu(x, y, items) {
  return act("pin_menu", [x, y, items]);
}
async function copyPanel() {
  main.className = "panel pin-copy";
  const copy = button(main, "", () => act("copy_selected"), "icon primary");
  const translate = icon(main, "translate", () => act("translate_selected"));
  onLangChanged = () => {
    setIcon(translate, "translate");
    setIcon(copy, "copy", t("toolTextCopy"));
    copy.removeAttribute("title");
  };
  onLangChanged();
  oncontextmenu = (e) => e.preventDefault();
  await act("copy_ready");
}
async function pinView() {
  const data = await invoke("frame", { live: false }),
    im = new Image();
  im.className = "pin-source";
  im.alt = "";
  im.src = URL.createObjectURL(new Blob([data], { type: "image/png" }));
  main.className = "pin";
  main.append(im);
  await im.decode();
  const W = im.naturalWidth,
    H = im.naturalHeight,
    canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  main.append(canvas);
  let letters = [],
    selected = [],
    drag = null,
    space = false,
    zoomW = null,
    zoomTimer = 0,
    zoomPending = null,
    zoomBusy = false,
    menuOpen = false;
  function layoutRect() {
    const b = canvas.getBoundingClientRect(),
      scale = Math.min(b.width / W, b.height / H) || 1,
      rw = W * scale,
      rh = H * scale;
    return {
      x: b.left + (b.width - rw) / 2,
      y: b.top + (b.height - rh) / 2,
      w: rw,
      h: rh,
      scale,
    };
  }
  const point = (e) => {
    const r = layoutRect();
    return {
      x: clamp(((e.clientX - r.x) * W) / r.w, 0, W),
      y: clamp(((e.clientY - r.y) * H) / r.h, 0, H),
    };
  };
  const areaView = areaTranslator(paint);
  window.stopAreaTranslation = areaView.stop;
  const hit = (p) => !areaView.active && letters.find((v) => inside(p, v));
  function paint() {
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(im, 0, 0);
    areaView.draw(ctx);
    if (selected.length) {
      ctx.save();
      ctx.fillStyle = "#2687ff60";
      selectionRects(selected).forEach((v) => ctx.fillRect(v.x, v.y, v.w, v.h));
      ctx.restore();
    }
  }
  let preparing = false,
    ready = false,
    visible = false,
    pending = Promise.resolve();
  window.pinCopyReady = () => {
    ready = true;
    positionCopy();
  };
  window.positionPinCopy = positionCopy;
  let translation = null, sequence = 0;
  const canShowCopy = () =>
    selected.length && !drag && !menuOpen && !paused && !translation;
  // Serialize child creation, sizing and disposal with toolbar visibility.
  // A pin can be dismissed while its child WebView is still starting.
  function endTranslation(destroy = true) {
    if (!translation) return;
    const { id } = translation;
    translation = null;
    if (destroy) {
      pending = pending.then(() => act("translation_position", [id, null]))
        .catch((err) => notice(err));
    }
    positionCopy();
  }
  window.dismissPinTranslation = endTranslation;
  window.pinTranslationSize = (id, height) => {
    if (translation?.id !== id) return;
    if (!height) return endTranslation(false);
    translation.height = height;
    positionCopy();
  };
  function selectionAnchor() {
    const rects = selectionRects(selected);
    if (!rects.length) return null;
    const r = layoutRect(),
      last = rects[rects.length - 1];
    return new DOMRect(
      r.x + last.x * r.scale,
      r.y + rects[0].y * r.scale,
      last.w * r.scale,
      (last.y + last.h - rects[0].y) * r.scale,
    );
  }
  // Keep both panels clear of the whole image on thin strips.
  function anchorEdges(rect) {
    return innerHeight <= 32
      ? [rect.right, 0, innerHeight]
      : [rect.right, rect.top, rect.bottom];
  }
  function positionCopy() {
    if (translation?.height && !paused && !menuOpen) {
      pending = pending.then(() => {
        const rect = translation?.height && selectionAnchor();
        if (!rect || paused || menuOpen) return;
        return act("translation_position", [
          translation.id,
          [...anchorEdges(rect), translation.height],
        ]);
      }).catch((err) => {
        endTranslation();
        notice(err);
      });
    }
    if (!ready) {
      if (canShowCopy() && !preparing) {
        preparing = true;
        act("copy_prepare").catch((err) => {
          preparing = false;
          notice(err);
        });
      }
      return;
    }
    // Serialize moves and hides so a late resize cannot reopen a dismissed panel.
    pending = pending
      .then(() => {
        const rect = canShowCopy() && selectionAnchor();
        if (!rect && !visible) return;
        visible = !!rect;
        if (!rect) return act("copy_position", null);
        return act("copy_position", [
          ...anchorEdges(rect),
          hasEnglish(textOf(selected)),
        ]);
      })
      .catch((err) => notice(err));
    return pending;
  }
  async function copyText() {
    if (paused || drag || !selected.length) return;
    await act("text", textOf(selected));
    notice(t("textCopied"));
  }
  function flushPinResize() {
    if (zoomBusy || !zoomPending) return;
    const next = zoomPending;
    zoomPending = null;
    zoomBusy = true;
    act("pin_resize", next)
      .catch(() => {})
      .finally(() => {
        zoomBusy = false;
        if (zoomPending) flushPinResize();
      });
  }
  function resizePin(w, h, ax = 0.5, ay = 0.5) {
    zoomPending = [
      Math.max(1, Math.round(w)),
      Math.max(1, Math.round(h)),
      clamp(ax, 0, 1),
      clamp(ay, 0, 1),
    ];
    flushPinResize();
  }
  async function pinOutput(op) {
    if (areaView.busy) {
      notice(t("areaWait"));
      return;
    }
    return output(op, areaView.active ? await png(canvas) : data);
  }
  const actions = {
    toolTextCopy: copyText,
    toolTranslate() {
      if (paused || drag || !selected.length) return;
      const text = textOf(selected);
      if (!hasEnglish(text) || translation) return;
      const id = ++sequence;
      translation = { id, height: 0 };
      positionCopy();
      pending = pending.then(() => {
        if (translation?.id === id) return act("pin_translation", [id, text]);
      }).catch((err) => {
        if (translation?.id === id) endTranslation(false);
        notice(err);
      });
    },
    translatePin() {
      if (paused || drag) return;
      endTranslation();
      selected = [];
      positionCopy();
      if (ocrFailed) {
        ocrFailed = false;
        recognizePin();
      }
      return areaView.toggle();
    },
    actualSize() {
      zoomW = null;
      clearTimeout(zoomTimer);
      const k = devicePixelRatio || 1;
      resizePin(W / k, H / k);
    },
    async copyImage() {
      if ((await pinOutput("copy")) === "ok") notice(t("imageCopied"));
    },
    async savePng() {
      if ((await pinOutput("save")) === "ok") notice(t("imageSaved"));
    },
    closePin: () => act("close"),
  };
  window.pinMenuAction = (key) => {
    if (Object.hasOwn(actions, key)) return actions[key]();
  };
  paint();
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || menuOpen) return;
    endTranslation();
    const p = point(e),
      letter = !space && !e.altKey ? hit(p) : null;
    if (letter) {
      drag = { letter, start: p, moved: false };
      selected = [letter];
      canvas.setPointerCapture(e.pointerId);
      paint();
      positionCopy();
      return;
    }
    if (selected.length) {
      selected = [];
      paint();
      positionCopy();
    }
    e.preventDefault();
    zoomPending = null;
    zoomW = null;
    clearTimeout(zoomTimer);
    act("drag", [e.clientX, e.clientY]);
  };
  canvas.onpointermove = (e) => {
    const p = point(e);
    if (!drag) {
      canvas.style.cursor = !space && !e.altKey && hit(p) ? "text" : "grab";
      return;
    }
    const b = nearestChar(letters, p);
    if (
      Math.hypot(p.x - drag.start.x, p.y - drag.start.y) >=
      3 / layoutRect().scale
    )
      drag.moved = true;
    if (b) {
      if (b !== drag.letter) drag.moved = true;
      selected = select(letters, drag.letter, b);
    }
    paint();
  };
  function endDrag() {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (!moved) selected = [];
    paint();
    positionCopy();
  }
  canvas.onpointerup = endDrag;
  canvas.onpointercancel = endDrag;
  oncontextmenu = async (e) => {
    e.preventDefault();
    if (menuOpen) return;
    const items = Object.keys(actions)
      .filter((key) => key !== "toolTextCopy" || selected.length)
      .filter((key) => key !== "toolTranslate" || (selected.length && hasEnglish(textOf(selected))))
      .map((key) => [
        key,
        t(key === "translatePin" && areaView.active ? areaView.key : key),
      ]);
    menuOpen = true;
    try {
      await positionCopy();
      await showPinMenu(e.clientX, e.clientY, items);
    } finally {
      menuOpen = false;
      positionCopy();
    }
  };
  addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (menuOpen) return;
      const k = devicePixelRatio || 1;
      const baseW = zoomW ?? (innerWidth || W / k);
      const next = pinZoomSize(baseW, W, H, k, e.deltaY, e.deltaMode);
      zoomW = next.w;
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(() => (zoomW = null), 250);
      const ax = innerWidth > 0 ? clamp(e.clientX / innerWidth, 0, 1) : 0.5;
      const ay = innerHeight > 0 ? clamp(e.clientY / innerHeight, 0, 1) : 0.5;
      resizePin(next.w, next.h, ax, ay);
    },
    { passive: false },
  );
  onresize = () => positionCopy();
  onkeydown = (e) => {
    if (e.key === "Escape" && areaView.stop()) return;
    if (translation && e.key === "Escape") {
      e.preventDefault();
      endTranslation();
      return;
    }
    if (translation && e.key === "Enter") return;
    if (e.code === "Space") {
      space = true;
      if (!drag) canvas.style.cursor = "grab";
    }
    if (
      selected.length &&
      (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") ||
        e.key === "Enter")
    ) {
      e.preventDefault();
      copyText();
      return;
    }
    if (e.key === "Escape") {
      if (selected.length) {
        selected = [];
        paint();
        positionCopy();
      } else act("close");
    }
  };
  onkeyup = (e) => {
    if (e.code === "Space") space = false;
  };
  // Recognize text asynchronously so the pinned image reveals without delay.
  let ocrFailed = false;
  recognizePin();
  async function recognizePin() {
    try {
      const area = { x: 0, y: 0, w: W, h: H },
        tiles = ocrTiles(area),
        widths = new Map(),
        measure = (c) => {
          if (!widths.has(c)) widths.set(c, ctx.measureText(c).width || 12);
          return widths.get(c);
        };
      let next = [];
      for (const { part, width, height } of tiles) {
        let bytes;
        if (tiles.length === 1 && width === W && height === H) {
          bytes = data;
        } else {
          const tile = document.createElement("canvas");
          tile.width = width;
          tile.height = height;
          const g = tile.getContext("2d");
          if (!g) throw Error(t("errOcrOom"));
          g.imageSmoothingQuality = "high";
          g.drawImage(
            im,
            part.x,
            part.y,
            part.w,
            part.h,
            0,
            0,
            width,
            height,
          );
          const blob = await new Promise((resolve) =>
            tile.toBlob(resolve, "image/png"),
          );
          tile.width = 0;
          if (!blob) throw Error(t("errPngTooLarge"));
          bytes = await blob.arrayBuffer();
        }
        const rows = JSON.parse(await output("ocr", bytes));
        ctx.font = "24px sans-serif";
        next = next.concat(chars(rows, part, [], measure));
      }
      letters = next;
      areaView.ready(im, letters, windowsPlatform);
    } catch (error) {
      ocrFailed = true;
      if (areaView.stop()) notice(error);
    }
  }
}
addEventListener("DOMContentLoaded", async () => {
  try {
    const info = await act("info");
    windowsPlatform = info?.platform === "windows";
    if (info?.lang) setLang(info.lang);
  } catch {}
  if (label === "main") return settings();
  if (label.startsWith("copy-pin")) return copyPanel();
  if (label.startsWith("translation-pin")) {
    main.className = "pin-translation";
    addEventListener("keydown", translationKey);
    const source = window.pinSource;
    delete window.pinSource;
    return translateSelection(source);
  }
  try {
    if (label.startsWith("pin")) await pinView();
    else await editor();
    await reveal();
  } catch (e) {
    console.error(e);
    await act("close");
  }
});

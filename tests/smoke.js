setTimeout(async () => {
  const step = (s) => act("qa", s),
    sleep = (n) => new Promise((r) => setTimeout(r, n));
  function check(v, m) {
    if (!v) throw Error(m);
  }
  try {
    const state = await act("info");
    if (state.areaQA) {
      await areaSmoke(label, check, step, sleep);
      return;
    }
    if (state.translationQA) {
      if (!label.startsWith("copy-pin")) await translationSmoke(label, state, check, step, sleep);
      return;
    }
    if (state.liveQA) {
      await step("manual " + label);
      return;
    }
    if (label.startsWith("copy-pin")) {
      const copy = $('.pin-copy [data-icon="textCopy"]');
      check(copy && !$(".pin-copy").hidden, "pin copy button");
      check(
        copy.querySelector("svg") &&
          !copy.textContent && !copy.title && copy.ariaLabel === t("toolTextCopy"),
        "pin icon-only text copy",
      );
      const bar = $(".pin-copy");
      await step("panel dimensions " + [innerWidth, innerHeight,
        bar.offsetWidth, bar.offsetHeight, copy.offsetWidth, copy.offsetHeight]);
      check(!$('[data-icon="translate"]').offsetWidth, "non-English toolbar");
      check(
        copy.offsetWidth === 26 && copy.offsetHeight === 26 &&
          bar.offsetWidth === 32 && bar.offsetHeight === 32,
        "compact pin copy button and frame",
      );
      await step("copy panel layout OK");
      copy.click();
      return;
    }
    if (label === "main") {
      await step("settings " + state.key + " lang=" + state.lang + " dock=" + state.dock + " access=" + state.access);
      check(
        document.querySelectorAll("nav button").length === 5,
        "settings render",
      );
      await act("lang", "en");
      window.applyLang("en");
      await sleep(120);
      check((await act("info")).lang === "en", "lang en");
      check(document.querySelector("nav button").textContent === "Shortcuts", "ui en");
      await window.showAbout();
      check($("nav button.active").textContent === "About", "About via menu");
      const [history, notices] = document.querySelectorAll("article details");
      check(history.querySelector("summary").textContent === "Changelog", "English changelog");
      history.querySelector("summary").click();
      const versions = [...history.querySelectorAll("dt")].map((v) => v.textContent);
      check(history.open && versions.length > 1 && versions.every((v, i) =>
        !i || versions[i - 1].localeCompare(v, "en", { numeric: true }) > 0),
        "changelog newest first");
      check(!notices.querySelector("pre"), "lazy license text");
      notices.querySelector("summary").click();
      for (let i = 0; i < 40 && !notices.textContent.includes("MIT License"); i++) await sleep(50);
      check(notices.querySelector("pre")?.textContent === await act("translation_license"),
        "full platform notices");
      await act("lang", "zh");
      window.applyLang("zh");
      await sleep(120);
      check((await act("info")).lang === "zh", "lang zh");
      check(document.querySelector("nav button").textContent === "快捷键", "ui zh");
      check($("article summary").textContent === "更新日志", "localized changelog");
      await settings(3);
      check(!$(".translation-settings details"), "licenses moved to About");
      await settings(0);
      await act("dock", false);
      check((await act("info")).dock === false, "dock hide");
      await act("dock", true);
      check((await act("info")).dock === true, "dock show");
      const field = $("#shortcut"), original = state.key || t("unbound");
      const press = (key, code, mods = {}) =>
        field.dispatchEvent(new KeyboardEvent("keydown", { key, code, ...mods }));
      async function waitForSave() {
        for (let i = 0; i < 60 && field.disabled; i++) await sleep(50);
        check(!field.disabled, "shortcut save finished");
      }
      check(field.value === original &&
        document.querySelectorAll("article footer button").length === 1, "inline shortcut");
      field.focus();
      press("a", "KeyA");
      check($("#hint").textContent === t("needModifier"), "reject bare letter");
      press("Escape", "Escape");
      check(field.value === original && document.activeElement !== field, "cancel shortcut");
      field.focus();
      press("F7", "F7", { repeat: true });
      field.blur();
      check(field.value === original && (await act("info")).key === state.key, "blur without saving");
      field.focus();
      press("F8", "F8", { ctrlKey: true, shiftKey: true });
      await waitForSave();
      check(field.value === "Ctrl+Shift+F8" && (await act("info")).key === field.value,
        "auto-save shortcut");
      field.focus();
      press("F4", "F4", { altKey: true });
      await waitForSave();
      check(field.value === "Ctrl+Shift+F8" && (await act("info")).key === field.value,
        "rejected shortcut kept previous value");
      if (state.key === "F3") {
        $("article footer button").click();
        await waitForSave();
        check(field.value === "F3" && (await act("info")).key === "F3", "reset shortcut");
      }
      await step("inline shortcut OK");
      await act("bind", state.key);
      await step(state.key + " restored");
      check((await act("info")).key === state.key, "shortcut restored");
      if (state.access && state.screenTest) {
        await act("start");
      } else await act("qa", "fixture");
    } else if (label.startsWith("shot")) {
      for (let i = 0; i < 100 && !$("canvas"); i++) await sleep(750);
      const canvas = $("canvas");
      check(canvas, "canvas");
      if (state.screenTest && state.firstDrag) {
        // Use a real mouse event on the unfocused display, never export the frame.
        await step(
          "ready " +
            label +
            " " +
            canvas.width +
            " focused=" +
            document.hasFocus(),
        );
        for (let i = 0; i < 150; i++) {
          if ($(".panel") && !$(".panel").hidden) {
            await step("first drag selected " + label);
            await act("exit");
            return;
          }
          await sleep(100);
        }
        throw Error("no selection on " + label);
      }
      if (
        state.screenTest &&
        (canvas.width !== 1280 || canvas.height !== 760)
      ) {
        await step(
          "real capture " +
            canvas.width +
            "x" +
            canvas.height +
            " viewport " +
            innerWidth +
            "x" +
            innerHeight +
            " scale " +
            devicePixelRatio,
        );
        if (label !== "shot0") return;
        await sleep(700);
        await act("qa", "fixture");
        return;
      }
      const p = (x, y) => ({
        clientX: (x * innerWidth) / canvas.width,
        clientY: (y * innerHeight) / canvas.height,
        button: 0,
        pointerId: 1,
      });
      canvas.setPointerCapture = () => {};
      const drag = (x, y, u, v) => {
        canvas.onpointerdown(p(x, y));
        canvas.onpointermove(p(u, v));
        canvas.onpointerup(p(u, v));
      };
      const click = (t) =>
        Array.from(document.querySelectorAll("button"))
          .find(
            (b) =>
              b.dataset.icon === t || b.ariaLabel === t || b.textContent === t,
          )
          .click();
      const waitFor = async (condition, desc) => {
        const start = performance.now();
        while (!condition()) {
          if (performance.now() - start > 31000)
            throw Error(desc + " " + $("#tip").textContent);
          await sleep(40);
        }
      };
      const textAt = (x, y) => {
        canvas.onpointermove(p(x, y));
        return canvas.style.cursor === "text";
      };
      if (state.bench) {
        check(
          canvas.width === 1920 && canvas.height === 1080,
          "expected 1080p fixture",
        );
        for (let i = 0; i < 30; i++) {
          if (i > 0) drag(1920, 1080, 1120, 580);
          const began = performance.now();
          if (i === 0) drag(1920, 1080, 0, 0);
          else drag(1120, 580, 1920, 1080);
          await waitFor(() => textAt(200, 247), "1080p OCR");
          check(textAt(480, 247), "Chinese hit");
          await step("1080p " + Math.round(performance.now() - began));
        }
        // Resize using bottom-right handle, then move top-left.
        drag(1920, 1080, 1050, 480);
        drag(0, 0, 130, 220);
        await waitFor(() => textAt(200, 247), "after rapid resize");
        await step("rapid resize OK");
        drag(0, 0, 1120, 580);
      }
      const start = performance.now();
      if (state.bench) {
        drag(1120, 580, 1050, 480);
        drag(0, 0, 130, 220);
      } else drag(1050, 480, 130, 220);
      check(!$(".panel").hidden, "selection");
      await step("selection");
      await waitFor(() => textAt(200, 247), "order OCR");
      await step(
        "selection to ready " + Math.round(performance.now() - start) + " ms",
      );
      check(textAt(480, 247), "Chinese missing");
      drag(197, 248, 241, 248);
      await step("selected " + $(".panel").nextElementSibling.textContent);
      await click("复制文字");
      await sleep(200);

      check($(".tools").querySelectorAll("svg").length === 15, "icon count");
      check($(".tools").querySelectorAll(".split").length === 2, "group count");
      const pixel = (x, y) =>
        Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data);
      const red = (x, y) => {
        const [r, g, b] = pixel(x, y);
        return r > 210 && g < 90 && b < 90;
      };
      click("形状");
      click("椭圆");
      drag(500, 280, 780, 390);
      check(red(640, 280), "ellipse");
      drag(780, 390, 850, 400);
      const swatch = $(".options input[type=color]");
      check(swatch, "edit shape");
      swatch.value = "#0000ff";
      swatch.dispatchEvent(new Event("change"));
      click("○");
      check(pixel(675, 280)[2] === 255 && pixel(675, 280)[0] < 45, "restyle");
      click("↶");
      check(red(675, 280), "undo style");
      click("↶");
      click("↶");
      click("T");
      const startText = new PointerEvent("pointerdown", {
        ...p(600, 300),
        cancelable: true,
      });
      canvas.dispatchEvent(startText);
      check(
        startText.defaultPrevented && document.activeElement === $("textarea"),
        "preserve text focus on mousedown",
      );
      $("textarea").value = "指影";
      $("textarea").blur();
      canvas.ondblclick(p(612, 314));
      check($("textarea")?.value === "指影", "edit text");
      $("textarea").value = "指影截图";
      $("textarea").blur();
      click("T");
      canvas.ondblclick(p(612, 314));
      check($("textarea")?.value === "指影截图", "reopen text");
      $("textarea").blur();
      click("↶");
      click("↶");
      click("↗");
      const ink = $(".options input[type=color]");
      ink.value = "#ef4035";
      ink.dispatchEvent(new Event("change"));
      drag(500, 350, 720, 350);
      check(red(680, 350) && !red(721, 350), "arrow overshoot");
      drag(720, 350, 760, 350);
      click("↗");
      check(red(740, 350), "arrow endpoint");
      click("↶");
      click("↶");
      await step("groups edit style undo text arrow PASS");
      click("↗");
      drag(350, 300, 180, 251);
      click("↗");
      click("①");
      drag(400, 350, 400, 350);
      click("①");
      click("↶");
      click("↷");
      await sleep(300);
      check(textAt(200, 247), "annotations lost OCR");
      await step("ordinary edits retained text");
      // At 1/3 scale the top left of the mask is inside the 7 CSS px resize handle.
      const radius = (Math.hypot(20, 5) * innerWidth) / canvas.width;
      canvas.onpointermove(p(150, 225));
      await step(
        "mask start distance " +
          radius.toFixed(2) +
          " CSS px, pointer " +
          canvas.style.cursor,
      );
      click("遮挡方式");
      click("实色遮盖");
      drag(290, 269, 150, 225);
      click("■");
      check(
        canvas.getContext("2d").getImageData(180, 243, 1, 1).data[0] === 21,
        "mask pixel " +
          Array.from(canvas.getContext("2d").getImageData(180, 243, 1, 1).data),
      );
      await step("mask undo redo");
      await waitFor(() => textAt(480, 247), "masked OCR never finished");
      canvas.onpointermove(p(200, 247));
      check(canvas.style.cursor !== "text", "masked OCR still available");
      click("保存");
      await waitFor(() => $("#tip").textContent === "图片已保存", "save");
      click("↶");
      await waitFor(() => textAt(200, 247), "unmask OCR");
      click("↷");
      await waitFor(() => textAt(480, 247), "remask OCR");
      check(!textAt(200, 247), "redo masking");
      await step("unmask and remask OK");
      if (state.bench) {
        for (let i = 0; i < 3; i++) click("↶");
        // Drive the real stitcher and preview with deterministic in-memory frames.
        const saved = window.bitmap,
          content = surface(920, 420),
          page = surface(920, 260);
        const g = content.getContext("2d");
        g.fillStyle = "white";
        g.fillRect(0, 0, 920, 420);
        for (let y = 0; y < 420; y++) {
          g.fillStyle =
            "rgb(" + (y % 256) + "," + Math.floor(y / 256) * 95 + ",90)";
          g.fillRect(0, y, 50, 1);
        }
        g.fillStyle = "#142030";
        g.font = "24px sans-serif";
        for (let y = 36; y < 420; y += 60)
          g.fillText("指影截图 ZY-" + y, 100, y);
        let offset = 0;
        const originalCrop = window.crop;
        window.crop = (im, r) => {
          window.crop = originalCrop;
          return originalCrop(content, { x: 0, y: 0, w: r.w, h: r.h });
        };
        window.bitmap = async (region) => {
          if (!region) return saved();
          check(region.join() === "130,220,920,260", "live region");
          page
            .getContext("2d")
            .drawImage(content, 0, offset, 920, 260, 0, 0, 920, 260);
          return page;
        };
        const height = (h) =>
          waitFor(
            () => $(".long b")?.textContent.includes(h + " px"),
            "height " + h,
          );
        click("长截图");
        await height(260);
        offset = 80;
        await height(340);
        offset = 160;
        await height(420);
        offset = 80;
        await waitFor(
          () => $(".long p")?.textContent.includes("自动继续"),
          "reverse scroll",
        );
        click("撤回");
        await height(340);
        offset = 160;
        await height(420);
        click("完成");
        await waitFor(() => !$(".long") && canvas.height === 420, "stitch end");
        window.bitmap = saved;
        await waitFor(() => {
          const b = canvas.getBoundingClientRect();
          canvas.onpointermove({
            clientX: b.left + (136 * b.width) / 920,
            clientY: b.top + (148 * b.height) / 420,
          });
          return canvas.style.cursor === "text";
        }, "stitched OCR");
        await step("stitch 260->340->420 reverse undo rebuild OCR OK");
      }
      click("贴图");
    } else {
      check($("img")?.naturalWidth >= 920, "pin image");
      const pinCanvas = $("canvas");
      check(pinCanvas && pinCanvas.width >= 920, "pin canvas");
      if (state.bench) {
        // Check the unadorned export, including rows covered by the editor's size label.
        const im = $("img");
        check(
          im.naturalWidth === 920 && im.naturalHeight === 420,
          "pin dimensions",
        );
        const g = surface(920, 420).getContext("2d");
        g.drawImage(im, 0, 0);
        const rows = g.getImageData(30, 0, 1, 420).data;
        for (let y = 0; y < 420; y++)
          check(
            rows[y * 4] === y % 256 &&
              rows[y * 4 + 1] === Math.floor(y / 256) * 95 &&
              rows[y * 4 + 2] === 90 &&
              rows[y * 4 + 3] === 255,
            "pin seam " + y,
          );
        await step("all 420 pinned rows OK");
      }
      const pinPt = (x, y) => {
        const b = pinCanvas.getBoundingClientRect();
        return {
          clientX: b.left + (x * b.width) / pinCanvas.width,
          clientY: b.top + (y * b.height) / pinCanvas.height,
          button: 0,
          pointerId: 1,
        };
      };
      pinCanvas.setPointerCapture = () => {};
      const probeX = state.bench ? 136 : 350,
        probeY = state.bench ? 148 : 27;
      for (let i = 0; i < 200; i++) {
        pinCanvas.onpointermove(pinPt(probeX, probeY));
        if (pinCanvas.style.cursor === "text") break;
        await sleep(50);
      }
      check(pinCanvas.style.cursor === "text", "pin OCR text hit");
      let copied = false;
      const runPinAction = window.pinMenuAction;
      window.pinMenuAction = async (key) => {
        const res = await runPinAction(key);
        if (key === "toolTextCopy") copied = true;
        return res;
      };
      pinCanvas.onpointerdown(pinPt(probeX, probeY));
      pinCanvas.onpointermove(pinPt(probeX + 48, probeY + 8));
      pinCanvas.onpointerup(pinPt(probeX + 48, probeY + 8));
      check(!$(".pin-copy"), "no inline copy panel");
      async function waitCopy(visible) {
        for (let i = 0; i < 100; ++i) {
          const bounds = await act("bounds", "copy");
          if (!!bounds === visible) return bounds;
          await sleep(30);
        }
        throw Error("copy panel visibility " + visible);
      }
      await waitCopy(true);
      for (let i = 0; i < 100 && !copied; i++) await sleep(30);
      window.pinMenuAction = runPinAction;
      check(
        copied && $("#tip").hidden && !$("#tip").textContent,
        "floating copy click",
      );
      await step("pin OCR select OK");
      const b0 = await act("bounds");
      check(b0.onScreen && b0.w > 0 && b0.h > 0, "pin initial bounds");
      const c0x = b0.x + b0.w / 2,
        c0y = b0.y + b0.h / 2;
      dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -80,
          clientX: innerWidth / 2,
          clientY: innerHeight / 2,
          cancelable: true,
        }),
      );
      await sleep(160);
      const b1 = await act("bounds");
      check(b1.onScreen, "pin zoom in offscreen");
      check(b1.w > b0.w && b1.h > b0.h, "pin zoom in size");
      check(
        Math.abs(b1.x + b1.w / 2 - c0x) < 12 &&
          Math.abs(b1.y + b1.h / 2 - c0y) < 12,
        "pin zoom in anchor drift",
      );
      dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: 120,
          clientX: innerWidth / 2,
          clientY: innerHeight / 2,
          cancelable: true,
        }),
      );
      await sleep(160);
      const b2 = await act("bounds");
      check(b2.onScreen, "pin zoom out offscreen");
      check(b2.w < b1.w && b2.h < b1.h, "pin zoom out size");
      // Capture the native popup request without blocking unattended runs.
      const popup = showPinMenu;
      let items;
      showPinMenu = async (x, y, entries) => {
        check(x === 10 && y === 8, "pin menu click location");
        check(!$(".pin .panel"), "no inline menu");
        await waitCopy(false);
        items = entries;
      };
      const rightClick = () =>
        oncontextmenu({ preventDefault() {}, clientX: 10, clientY: 8 });
      await act("pin_resize", [96, 27, 0.5, 0.5]);
      await sleep(160);
      const tiny = await act("bounds");
      const panel = await waitCopy(true);
      check(
        panel.onScreen && panel.h > tiny.h &&
          (panel.y >= tiny.y + tiny.h || panel.y + panel.h <= tiny.y),
        "copy panel extends outside tiny pin",
      );
      await step("tiny copy " + JSON.stringify({ tiny, panel }));
      await rightClick();
      const keys = ["toolTextCopy", "translatePin", "actualSize", "copyImage", "savePng", "closePin"];
      check(
        JSON.stringify(items) === JSON.stringify(keys.map((k) => [k, t(k)])),
        "tiny pin menu with selection",
      );
      await waitCopy(true);
      onkeydown({ key: "Escape" });
      await waitCopy(false);
      await rightClick();
      check(
        JSON.stringify(items) === JSON.stringify(keys.slice(1).map((k) => [k, t(k)])),
        "tiny pin menu without selection",
      );
      showPinMenu = popup;
      await window.pinMenuAction("actualSize");
      await sleep(160);
      const b3 = await act("bounds");
      check(
        b3.onScreen &&
          Math.abs(b3.w - pinCanvas.width) <= 1 &&
          Math.abs(b3.h - pinCanvas.height) <= 1,
        "pin actualSize bounds",
      );
      await step(
        "pin wheel zoom OK " + b0.w + "->" + b1.w + "->" + b2.w + "->" + b3.w,
      );
      await step("PASS");
      await act("exit");
    }
  } catch (e) {
    await step("FAIL " + String(e));
    await act("exit");
  }
}, 850);

async function translationSmoke(label, state, check, step, sleep) {
  async function wait(check, name) {
    for (let i = 0; i < 800; i++) {
      if (check()) return;
      await sleep(50);
    }
    throw Error(name + " " + ($("#tip").textContent || $(".translated-text")?.textContent));
  }
  const snap = async (name) => {
    await step("snap-" + name);
    await sleep(1100);
  };
  if (label === "main") {
    await settings(3);
    await wait(() => $(".translation-settings [role=status]")?.textContent === t("ready"), "Apple");
    await snap("mac");
    const area = $("article");
    area.querySelector(".translation-settings").remove();
    let downloads = 0;
    await translationSettings(area, "windows", async (op, agree) => {
      if (op === "translation_state") return {status:"modelMissing"};
      check(op === "download_model" && agree === true, "unexpected request");
      downloads++;
      if (downloads === 1) throw "downloadFailed";
      return {status:"ready"};
    });
    const accept = $(".model-controls input"), start = $(".model-controls button");
    check(downloads === 0 && start.disabled, "explicit download");
    await snap("windows-ui");
    accept.click();
    await start.onclick();
    check(downloads === 1 && !start.disabled, "retry available");
    await start.onclick();
    check(downloads === 2 && $(".model-controls").hidden, "download complete");
    await step("Windows UI mock opt-in + retry PASS");
    await act("qa", "fixture");
    return;
  }
  if (label.startsWith("translation-pin")) {
    await wait(() => $(".translation-actions button"), "translation result");
    const word = $(".source-text").textContent === "Copy";
    check($(".translated-text").textContent.includes(word ? "复制" : "登录"), "pin result");
    check(innerWidth >= 330 && !$(".pin"), "separate translation window");
    await snap(word ? "pin-word" : "pin-sentence");
    if (word) {
      const before = innerHeight;
      $(".translation summary").click();
      await wait(() => innerHeight > before, "expanded translation height");
      await step("independent word, more definitions and Escape OK");
      dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    } else {
      await $(".translation-actions button").onclick();
      check($("#tip").textContent === t("translationCopied"), "copy pin translation");
      await step("independent sentence + copy OK");
      $(".translation-heading button").click();
    }
    return;
  }
  await wait(() => $("canvas"), "canvas");
  const canvas = $("canvas"), shot = label.startsWith("shot");
  const point = (x,y) => {
    const b = canvas.getBoundingClientRect();
    return {clientX:b.left + (x - (shot ? 0 : 100)) * b.width / canvas.width,
      clientY:b.top + (y - (shot ? 0 : 90)) * b.height / canvas.height,
      button:0, pointerId:1};
  };
  canvas.setPointerCapture = () => {};
  const drag = (x,y,u,v) => {
    canvas.onpointerdown(point(x,y));
    canvas.onpointermove(point(u,v));
    canvas.onpointerup(point(u,v));
  };
  if (shot) drag(100,90,1180,660);
  await wait(() => {
    canvas.onpointermove(point(211,445));
    return canvas.style.cursor === "text";
  }, "English OCR");
  drag(201,445,278,445);
  const translate = async () => {
    if (shot) return $('[data-icon="translate"]').click();
    for (let i = 0; i < 100; i++) {
      const panel = await act("bounds", "copy");
      if (panel && panel.w > panel.h) return act("qa", "translate-pin");
      await sleep(30);
    }
    throw Error("English selection toolbar");
  };
  if (!shot) {
    const waitPanel = async (key) => {
      for (let i = 0; i < 500; i++) {
        const panel = await act("bounds", key);
        if (panel) return panel;
        await sleep(30);
      }
      throw Error("missing " + key);
    };
    await act("pin_resize", [96, 27, 0.5, 0.5]);
    await sleep(180);
    const tiny = await act("bounds");
    await translate();
    const panel = await waitPanel("translation");
    check(!$(".translation") && !(await act("bounds", "copy")), "toolbar hidden");
    check(panel.w > tiny.w && panel.h > tiny.h && panel.onScreen, "translation clipped");
    check(panel.y >= tiny.y + tiny.h || panel.y + panel.h <= tiny.y, "tiny pin overlap");
    await step("independent translation " + JSON.stringify({tiny, panel}));
    await waitPanel("copy");
    await act("pin_resize", [540, 285, 0.5, 0.5]);
    await sleep(180);
    drag(201,320,662,320);
    await window.pinMenuAction("toolTranslate");
    await waitPanel("translation");
    await waitPanel("copy");
    check(!(await act("bounds", "translation")), "dismissed panel");
    await step("translation PASS");
    await act("exit");
    return;
  }
  await translate();
  await wait(() => $(".translated-text")?.textContent.includes("复制"), "word");
  check($(".source-text").textContent === "Copy", "word OCR");
  check($(".translation details") && !$(".translation details").open, "compact word");
  await snap(shot ? "word" : "pin");
  $(".translation summary").click();
  check($(".translation details").open, "more definitions");
  onkeydown({key:"Escape",preventDefault(){}});
  check(!$(".translation"), "dismiss");
  drag(201,320,662,320);
  await translate();
  await wait(() => $(".source-text"), "sentence panel");
  await step("OCR " + $(".source-text").textContent);
  await wait(() => $(".translated-text")?.textContent.includes("登录"), "sentence");
  await step("Apple " + $(".translated-text").textContent);
  await snap(shot ? "sentence" : "pin-sentence");
  await $(".translation-actions button").onclick();
  check($("#tip").textContent === t("translationCopied"), "copy translation");
  canvas.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:2}));
  check(!$(".translation"), "selection changed");
  $('[data-icon="pin"]').click();
}

async function areaSmoke(label, check, step, sleep) {
  if (label === "main") return act("qa", "fixture");
  const wait = async (f) => {
    for (let i = 0; i < 900; i++) {
      if (f()) return;
      await sleep(50);
    }
    throw Error("area timeout " + $("#tip").textContent);
  };
  await wait(() => $("canvas"));
  const canvas = $("canvas"), g = canvas.getContext("2d");
  const shot = label.startsWith("shot");
  const read = (x,y,w,h) =>
    g.getImageData(x - (shot ? 0 : 70),y - (shot ? 0 : 40),w,h).data;
  const changed = (a,b) => a.reduce((n,v,i) => n + (v !== b[i]),0);
  const parts = () => [
    read(120,90,440,87), read(130,370,710,87), read(125,285,152,70),
    read(575,280,520,80), read(120,195,520,65), read(990,503,144,56),
    read(310,282,147,75),
  ];
  let before, pt, started;
  if (shot) {
    canvas.setPointerCapture = () => {};
    pt = (x,y) => ({clientX:x*innerWidth/1280,clientY:y*innerHeight/760,
      button:0,pointerId:1});
    canvas.onpointerdown(pt(70,40));
    canvas.onpointermove(pt(1210,630));
    canvas.onpointerup(pt(1210,630));
    before = parts();
    const btn = $('[data-icon="area"]');
    check(btn && !$(".options [data-icon=translate]"), "no selection needed");
    started = performance.now();
    btn.click();
    await wait(() => btn.title === t("showOriginal"));
    await step("area including OCR " + Math.round(performance.now() - started) + " ms");
    await step("snap-area");
    await sleep(900);
  } else {
    before = parts();
    const saved = showPinMenu;
    let entries;
    showPinMenu = async (x,y,items) => {entries=items};
    await oncontextmenu({preventDefault(){},clientX:1,clientY:1});
    check(entries.some(([id])=>id==="translatePin"),"pin menu");
    started = performance.now();
    await window.pinMenuAction("translatePin");
    await wait(() => changed(before[4],parts()[4]) > 100);
    await step("pin area " + Math.round(performance.now() - started) + " ms");
    showPinMenu = saved;
    await step("snap-pinarea");
    await sleep(900);
  }
  const diff = parts().map((a,i) => changed(a,before[i]));
  await step("area pixel changes " + JSON.stringify(diff));
  check(diff.slice(0,4).every(n=>n===0),"Chinese changed");
  check(diff.slice(4).every(n=>n>100),"missing translation");
  if (shot) await $('[data-icon="save"]').onclick();
  else await window.pinMenuAction("savePng");
  onkeydown({key:"Escape",preventDefault(){}});
  check(parts().every((a,i)=>!changed(a,before[i])),"restore original");
  if (shot) {
    const btn = $('[data-icon="area"]');
    btn.click();
    await wait(() => btn.title === t("showOriginal"));
    $('.choices [data-icon="■"]').click();
    canvas.onpointerdown(pt(125,180));
    canvas.onpointermove(pt(670,265));
    canvas.onpointerup(pt(670,265));
    check(btn.title === t("translateArea"), "mask should reset translation");
    btn.click();
    await wait(() => btn.title === t("showOriginal"));
    const hidden = read(140,195,500,60);
    check(hidden.every((v,i) => v === hidden[i % 4]) && hidden[0] === 21, "mask changed");
    check(changed(parts()[5],before[5]) > 100, "unmasked button unchanged");
    btn.click();
    $('[data-icon="↶"]').click();
    check(parts().every((a,i)=>!changed(a,before[i])), "undo mask");
    await step("area mask and undo PASS");
    $('[data-icon="pin"]').click();
  } else {
    await step("area PASS");
    await act("exit");
  }
}

function surface(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
function crop(im, r) {
  const c = surface(r.w, r.h),
    ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error(t("errCanvasTooLarge"));
  ctx.drawImage(im, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return c;
}
async function png(c) {
  const blob = await new Promise((resolve) => c.toBlob(resolve, "image/png"));
  if (!blob) throw Error(t("errPngTooLarge"));
  return blob.arrayBuffer();
}
const mask = (l) => ["▧", "■"].includes(l.kind);
function draw(ctx, l, num) {
  const { a, b, color, kind, size } = l,
    r = box(a, b);
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = size;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.beginPath();
  switch (kind) {
    case "□":
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      break;
    case "○":
      ctx.ellipse(
        r.x + r.w / 2,
        r.y + r.h / 2,
        r.w / 2,
        r.h / 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      break;
    case "↗": {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!length) break;
      const head = Math.min(size * 5, length * 0.68),
        half = Math.min(size / 2, head * 0.22);
      ctx.translate(b.x, b.y);
      ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
      ctx.moveTo(0, 0);
      for (const [x, y] of [
        [-head, -head * 0.42],
        [-head, -half],
        [-length, -half],
        [-length, half],
        [-head, half],
        [-head, head * 0.42],
      ])
        ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "①":
      ctx.arc(a.x, a.y, size * 5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = "white";
      ctx.font = "bold " + size * 6 + "px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(num, a.x, a.y);
      break;
    case "T":
      ctx.font = size + "px sans-serif";
      ctx.textBaseline = "top";
      l.text
        .split("\n")
        .forEach((s, i) => ctx.fillText(s, a.x, a.y + i * size * 1.25));
      break;
    case "■":
      ctx.fillStyle = "#151a25";
      ctx.fillRect(r.x, r.y, r.w, r.h);
      break;
    case "▧": {
      if (!r.w || !r.h) break;
      const mini = surface(Math.ceil(r.w / size), Math.ceil(r.h / size));
      mini
        .getContext("2d")
        .drawImage(
          ctx.canvas,
          r.x,
          r.y,
          r.w,
          r.h,
          0,
          0,
          mini.width,
          mini.height,
        );
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(mini, r.x, r.y, r.w, r.h);
      break;
    }
  }
  ctx.restore();
}
async function editor() {
  let im = await bitmap(),
    W = im.width,
    H = im.height,
    rect = null,
    drag,
    tool = "",
    active = -1,
    typing,
    space = false,
    locked = false,
    recognitionKey = null,
    letters = [],
    selected = [],
    transient,
    ocrTimer,
    ocrNoticeTimer,
    longImage = false,
    scale = 1;
  const hist = historyStack(),
    display = surface(W, H),
    ctx = display.getContext("2d"),
    bar = document.createElement("div"),
    tools = document.createElement("div"),
    textTools = document.createElement("div"),
    extra = document.createElement("div"),
    info = document.createElement("div"),
    ocrNotice = document.createElement("span"),
    dimensions = document.createElement("span"),
    toolbarDimensions = document.createElement("span");
  info.className = "capture-info";
  dimensions.className = toolbarDimensions.className = "capture-size";
  toolbarDimensions.hidden = true;
  info.append(ocrNotice, dimensions);
  ocrNotice.className = "ocr-notice";
  ocrNotice.setAttribute("role", "status");
  ocrNotice.hidden = true;
  main.className = "capture";
  main.append(display, bar, extra, info);
  let anchor = null;
  bar.className = "panel tools";
  tools.className = "capture-tools";
  textTools.className = "capture-text-tools";
  textTools.hidden = true;
  bar.append(tools, toolbarDimensions, textTools);
  extra.className = "panel options";
  let color = "#ef4035",
    size = 4,
    font = 32,
    grain = 16;
  function layout() {
    scale = longImage
      ? Math.min(1 / devicePixelRatio, innerWidth / W) * zoom
      : innerWidth / W;
    display.style.width = W * scale + "px";
    display.style.height = longImage ? H * scale + "px" : "100vh";
  }
  let zoom = 1;
  layout();
  const layers = () => transient || hist.layers;
  const point = (e) => {
    const b = display.getBoundingClientRect();
    return {
      x: clamp(((e.clientX - b.x) * W) / b.width, 0, W),
      y: clamp(((e.clientY - b.y) * H) / b.height, 0, H),
    };
  };
  const handles = () =>
    rect
      ? [
          [0, 0],
          [0.5, 0],
          [1, 0],
          [1, 0.5],
          [1, 1],
          [0.5, 1],
          [0, 1],
          [0, 0.5],
        ].map(([x, y]) => ({ x: rect.x + x * rect.w, y: rect.y + y * rect.h }))
      : [];
  const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 7 / scale;
  const hit = (p) => !areaView.active && letters.find((v) => inside(p, v));
  function compose() {
    ctx.drawImage(im, 0, 0);
    areaView.draw(ctx);
    let n = 0;
    for (const l of layers()) {
      if (l.kind === "①") n++;
      if (!typing || typing.layer !== l) draw(ctx, l, n);
    }
  }
  function snapshot() {
    compose();
    const c = crop(display, rect);
    paint();
    return c;
  }
  function paint() {
    compose();
    bar.hidden = extra.hidden = true;
    ctx.save();
    if (!rect) {
      info.hidden = true;
      ctx.fillStyle = "#08162a66";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      return;
    }
    const { x, y, w, h } = rect;
    ctx.fillStyle = "#08162a70";
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(x, y, w, h);
    ctx.fill("evenodd");
    ctx.fillStyle = "#2687ff60";
    selectionRects(selected).forEach((v) => ctx.fillRect(v.x, v.y, v.w, v.h));
    ctx.lineWidth = 2 / scale;
    ctx.strokeStyle = "#2978ff";
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = "white";
    const z = 4 / scale;
    for (const p of handles()) {
      ctx.fillRect(p.x - z, p.y - z, z * 2, z * 2);
      ctx.strokeRect(p.x - z, p.y - z, z * 2, z * 2);
    }
    const l = layers()[active];
    if (l) {
      const r = box(l.a, l.b);
      ctx.setLineDash([5 / scale, 4 / scale]);
      if (!["↗", "①"].includes(l.kind)) ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
      for (const p of grips(l)) {
        ctx.fillRect(p.x - z, p.y - z, z * 2, z * 2);
        ctx.strokeRect(p.x - z, p.y - z, z * 2, z * 2);
      }
    }
    ctx.restore();
    position();
  }
  function position() {
    info.hidden = !rect?.w || !rect.h || !!activeLong;
    if (info.hidden) return;
    const canvas = display.getBoundingClientRect();
    dimensions.textContent = `${rect.w} × ${rect.h} px`;
    if (!drag) {
      bar.hidden = false;
      extra.hidden = !extra.childElementCount;
      toolbarDimensions.hidden = true;
      positionTools(canvas);
    }
    if (!positionInfo(canvas) && !drag) {
      toolbarDimensions.textContent = dimensions.textContent;
      toolbarDimensions.hidden = false;
      positionTools(canvas);
    }
  }
  function positionTools(b) {
    const left = clamp(
        rect.x * scale + b.x,
        4,
        innerWidth - bar.offsetWidth - 4,
      ),
      height = bar.offsetHeight + extra.offsetHeight + 12;
    let y = (rect.y + rect.h) * scale + b.y + 10;
    if (y + height > innerHeight) y = rect.y * scale + b.y - height - 8;
    if (y < 4) y = innerHeight - height - 5;
    bar.style.left = left + "px";
    bar.style.top = y + "px";
    extra.style.left =
      Math.min(left, innerWidth - extra.offsetWidth - 4) + "px";
    extra.style.top = y + bar.offsetHeight + 4 + "px";
  }
  function positionInfo(canvas) {
    const gap = 8,
      sy = canvas.height / H,
      selection = {
        x: canvas.x + rect.x * scale,
        y: canvas.y + rect.y * sy,
        w: rect.w * scale,
        h: rect.h * sy,
      };
    const reserved = [selection];
    for (const panel of [bar, extra]) {
      if (panel.hidden) continue;
      const { x, y, width, height } = panel.getBoundingClientRect();
      reserved.push({ x, y, w: width, h: height });
    }
    info.style.width = "";
    const compact = Math.ceil(info.getBoundingClientRect().width),
      h = info.offsetHeight,
      maxWidth = innerWidth - gap * 2,
      wide = clamp(selection.w, compact, maxWidth),
      left = clamp(selection.x, gap, innerWidth - wide - gap),
      top = clamp(selection.y, gap, innerHeight - h - gap);
    const column = reserved.filter((r) => r.x < left + wide && r.x + r.w > left);
    const candidates = [
      { x: left, y: Math.min(...column.map((r) => r.y)) - h - gap, w: wide },
      { x: left, y: Math.max(...column.map((r) => r.y + r.h)) + gap, w: wide },
      { x: selection.x + selection.w + gap, y: top, w: compact },
      { x: selection.x - compact - gap, y: top, w: compact },
    ];
    const place = candidates.find(({ x, y, w }) =>
      x >= gap && y >= gap && x + w <= innerWidth - gap && y + h <= innerHeight - gap &&
      !reserved.some((r) => intersects({ x, y, w, h }, r)),
    );
    info.hidden = !place;
    if (!place) return false;
    info.style.left = place.x + "px";
    info.style.top = place.y + "px";
    info.style.width = place.w + "px";
    return true;
  }
  function clearOcrNotice() {
    clearTimeout(ocrNoticeTimer);
    if (ocrNotice.hidden) return;
    ocrNotice.hidden = true;
    position();
  }
  function sized(l) {
    if (l.kind !== "T") return l;
    ctx.font = l.size + "px sans-serif";
    const rows = l.text.split("\n");
    return {
      ...l,
      b: {
        x: l.a.x + Math.max(...rows.map((row) => ctx.measureText(row).width)),
        y: l.a.y + rows.length * l.size * 1.25,
      },
    };
  }
  function controls() {
    dismissTranslation();
    extra.replaceChildren();
    const layer = hist.layers[active],
      kind = layer?.kind || tool;
    setIcon(areaBtn, "area", t(areaView.key));
    for (const b of tools.querySelectorAll("[data-icon]")) {
      const on = b === areaBtn ? areaView.active : b.dataset.icon === kind;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-pressed", "true");
      else b.removeAttribute("aria-pressed");
    }
    textTools.hidden = !selected.length;
    translateText.hidden = !selected.length || !hasEnglish(textOf(selected));
    function style(change, done) {
      if (!layer) return;
      const next = hist.layers.slice();
      next[active] = sized({ ...layer, ...change });
      if (done) {
        hist.push(next);
        transient = null;
        controls();
      } else {
        transient = next;
        paint();
      }
    }
    if (kind && !["■", "▧"].includes(kind)) {
      const c = document.createElement("input");
      c.type = "color";
      c.value = layer?.color || color;
      c.ariaLabel = c.title = t("optColor");
      c.oninput = () => {
        color = c.value;
        style({ color }, false);
      };
      c.onchange = () => {
        color = c.value;
        style({ color }, true);
      };
      extra.append(c);
    }
    if (kind && kind !== "■") {
      const r = document.createElement("input");
      r.type = "range";
      r.min = kind === "T" ? 14 : kind === "▧" ? 6 : 2;
      r.max = kind === "T" ? 88 : kind === "▧" ? 48 : 12;
      const v =
        layer?.size ?? (kind === "T" ? font : kind === "▧" ? grain : size);
      r.value = v;
      r.ariaLabel = r.title =
        kind === "T"
          ? t("optFontSize")
          : kind === "▧"
            ? t("optMosaicSize")
            : t("optStrokeWidth");
      const readout = document.createElement("output");
      readout.textContent = v;
      const update = (done) => {
        const n = +r.value;
        if (kind === "T") font = n;
        else if (kind === "▧") grain = n;
        else size = n;
        readout.textContent = n;
        style({ size: n }, done);
      };
      r.oninput = () => update(false);
      r.onchange = () => update(true);
      extra.append(r, readout);
    }
    if (layer?.kind === "T") icon(extra, "edit", () => edit(layer.a, active));
    if (layer) icon(extra, "remove", remove);
    if (longImage)
      for (const [name, k] of [
        ["minus", 0.8],
        ["plus", 1.25],
      ])
        icon(extra, name, () => {
          zoom = clamp(zoom * k, 0.3, 4);
          layout();
          paint();
        });
    paint();
  }
  const queue = ocrQueue();
  const widths = new Map();
  function measure(c) {
    if (!widths.has(c)) widths.set(c, ctx.measureText(c).width || 12);
    return widths.get(c);
  }
  function invalidate() {
    areaView.invalidate();
    setIcon(areaBtn, "area");
    areaBtn.classList.remove("active");
    areaBtn.removeAttribute("aria-pressed");
    recognitionKey = null;
    queue.clear();
    selected = [];
    letters = [];
    widths.clear();
    clearTimeout(ocrTimer);
    clearOcrNotice();
    setIcon(retry, "OCR");
    retry.classList.remove("working");
  }
  function recognize(force = false) {
    if (!rect || activeLong) {
      invalidate();
      return;
    }
    const r = { ...rect },
      masks = hist.layers.filter(mask).map((v) => box(v.a, v.b));
    const key = ocrKey(r, masks);
    // Ordinary annotations do not change the source pixels.
    if (!force && recognitionKey === key) return;
    invalidate();
    recognitionKey = key;
    setIcon(retry, "OCR", t("ocrWorking"));
    retry.classList.add("working");
    ocrTimer = setTimeout(
      () =>
        queue.submit(
          async (current) => {
            for (const { part, width, height } of ocrTiles(r)) {
              if (!current()) return;
              const canvas = surface(width, height);
              const g = canvas.getContext("2d");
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
              // Mask before crossing IPC. Drop intersecting rows again on return.
              for (const m of masks)
                if (intersects(m, part)) {
                  const sx = width / part.w,
                    sy = height / part.h;
                  g.fillStyle = "#151a25";
                  g.fillRect(
                    Math.floor((m.x - part.x) * sx) - 1,
                    Math.floor((m.y - part.y) * sy) - 1,
                    Math.ceil(m.w * sx) + 3,
                    Math.ceil(m.h * sy) + 3,
                  );
                }
              const bytes = await png(canvas);
              canvas.width = 0;
              if (!current()) return;
              let timer, rows;
              try {
                rows = JSON.parse(
                  await Promise.race([
                    output("ocr", bytes),
                    new Promise((_, fail) => {
                      timer = setTimeout(
                        () => fail(t("errOcrTimeout")),
                        30000,
                      );
                    }),
                  ]),
                );
              } finally {
                clearTimeout(timer);
              }
              if (!current()) return;
              ctx.font = "24px sans-serif";
              letters = letters.concat(chars(rows, part, masks, measure));
            }
            setIcon(retry, "OCR");
            retry.classList.remove("working");
            areaView.ready(im, letters, windowsPlatform);
            if (!letters.length && !areaView.busy) notice(t("noSelectableText"), 1800);
          },
          (e) => {
            areaView.stop();
            recognitionKey = null;
            setIcon(retry, "OCR", `${t("retryOcr")} · ${e}`);
            retry.classList.remove("working");
            ocrNotice.textContent = String(e);
            ocrNotice.hidden = false;
            position();
            ocrNoticeTimer = setTimeout(clearOcrNotice, 4500);
          },
        ),
      55,
    );
  }
  function commit(next) {
    selected = [];
    hist.push(next);
    transient = null;
    active = -1;
    recognize();
    controls();
  }
  function undo(redo = false) {
    selected = [];
    redo ? hist.redo() : hist.undo();
    active = -1;
    recognize();
    controls();
  }
  function remove() {
    if (active >= 0) commit(hist.layers.filter((_, i) => i !== active));
  }
  function edit(p, index = -1) {
    const old = hist.layers[index],
      s = old?.size || font,
      t = document.createElement("textarea");
    typing = t;
    t.layer = old;
    paint();
    t.value = old?.text || "";
    t.style.cssText =
      "left:" +
      clamp(p.x * scale - main.scrollLeft, 0, innerWidth - 200) +
      "px;top:" +
      clamp(p.y * scale - main.scrollTop, 0, innerHeight - 100) +
      "px;font-size:" +
      s * scale +
      "px;color:" +
      (old?.color || color);
    t.onkeydown = (e) => {
      e.stopPropagation();
      if (!e.isComposing && e.key === "Escape") {
        typing = null;
        t.remove();
        controls();
      }
    };
    t.onblur = () => {
      if (!typing) return;
      typing = null;
      t.remove();
      if (!t.value.trim() || old?.text === t.value) {
        controls();
        return;
      }
      ctx.font = s + "px sans-serif";
      const lines = t.value.split("\n"),
        l = {
          kind: "T",
          a: p,
          b: {
            x: p.x + Math.max(...lines.map((x) => ctx.measureText(x).width)),
            y: p.y + lines.length * s * 1.25,
          },
          text: t.value,
          color: old?.color || color,
          size: s,
        };
      const next = hist.layers.slice();
      next[index < 0 ? next.length : index] = l;
      commit(next);
    };
    main.append(t);
    t.focus();
  }
  function grips(l) {
    if (["①", "T"].includes(l.kind)) return [];
    if (l.kind === "↗") return [l.a, l.b];
    return [l.a, { x: l.b.x, y: l.a.y }, l.b, { x: l.a.x, y: l.b.y }];
  }
  function layerAt(p) {
    return hist.layers.findLastIndex((l) => {
      if (tool && l.kind !== tool) return false;
      if (l.kind === "①")
        return Math.hypot(l.a.x - p.x, l.a.y - p.y) <= l.size * 5;
      if (grips(l).some((q) => near(p, q))) return true;
      const r = box(l.a, l.b),
        tol = 5 / scale + l.size / 2;
      if (l.kind === "↗") {
        const dx = l.b.x - l.a.x,
          dy = l.b.y - l.a.y;
        const t = clamp(
          ((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / (dx * dx + dy * dy || 1),
          0,
          1,
        );
        return Math.hypot(p.x - l.a.x - t * dx, p.y - l.a.y - t * dy) < tol;
      }
      if (l.kind === "○" || l.kind === "□") {
        const dx = Math.abs(p.x - r.x - r.w / 2),
          dy = Math.abs(p.y - r.y - r.h / 2);
        if (l.kind === "○")
          return (
            (Math.abs(
              Math.hypot(dx / (r.w / 2 || 1), dy / (r.h / 2 || 1)) - 1,
            ) *
              Math.min(r.w, r.h)) /
              2 <=
            tol
          );
        return Math.abs(Math.max(dx - r.w / 2, dy - r.h / 2)) <= tol;
      }
      return inside(p, r);
    });
  }
  display.onpointerdown = (e) => {
    if (e.button !== 0 || locked || drag || typing) return;
    const p = point(e),
      i = handles().findIndex((q) => near(p, q)),
      j = layerAt(p),
      letter = hit(p);
    if (!rect) act("select");
    const old = rect;
    active = -1;
    selected = [];
    if (i >= 0) drag = { type: "edge", i, original: handles(), p, old };
    else if (!inside(p, rect)) {
      drag = { type: "new", p, old };
      rect = null;
    } else if (space) drag = { type: "move", p, old };
    else if (j >= 0) {
      active = j;
      const l = hist.layers[j],
        points = grips(l),
        index = points.findIndex((q) => near(p, q));
      drag = {
        type: "layer",
        p,
        old,
        j,
        end:
          index < 0
            ? null
            : points[(index + points.length / 2) % points.length],
      };
    } else if (tool === "T") {
      // The synthesized mousedown would otherwise blur the new textarea.
      e.preventDefault();
      edit(p);
      return;
    } else if (tool === "①") {
      commit([...hist.layers, { kind: tool, a: p, b: p, size, color }]);
      return;
    } else if (tool) {
      drag = { type: "draw", p, old };
    } else if (letter) drag = { type: "select", p, old, letter };
    else drag = { type: "move", p, old };
    if (drag.type === "select") selected = [letter];
    else if (
      ["new", "edge"].includes(drag.type) ||
      (drag.type === "draw" && mask({ kind: tool })) ||
      (drag.type === "layer" && mask(hist.layers[j]))
    )
      invalidate();
    display.setPointerCapture(e.pointerId);
    paint();
  };
  display.onpointermove = (e) => {
    const p = point(e);
    if (!drag) {
      display.style.cursor = tool
        ? "crosshair"
        : handles().some((q) => near(p, q))
          ? "nwse-resize"
          : hit(p)
            ? "text"
            : inside(p, rect)
              ? "move"
              : "crosshair";
      return;
    }
    const { type, p: a, old, i, original, j, end, letter } = drag,
      dx = Math.round(p.x - a.x),
      dy = Math.round(p.y - a.y);
    if (type === "new") rect = box(a, p);
    if (type === "edge") {
      const opp = original[(i + 4) % 8];
      rect = box(p, opp);
      if (i === 1 || i === 5) {
        rect.x = old.x;
        rect.w = old.w;
      }
      if (i === 3 || i === 7) {
        rect.y = old.y;
        rect.h = old.h;
      }
    }
    if (type === "move") {
      const x = clamp(old.x + dx, 0, W - old.w);
      const y = clamp(old.y + dy, 0, H - old.h);
      if (x !== rect.x || y !== rect.y) {
        // A click while OCR is running leaves the current request in place.
        if (!drag.moved) invalidate();
        drag.moved = true;
        rect = { ...old, x, y };
      }
    }
    if (type === "select") {
      const b = nearestChar(letters, p);
      if (b) selected = select(letters, letter, b);
    }
    if (type === "draw")
      transient = [
        ...hist.layers,
        { kind: tool, a, b: p, color, size: tool === "▧" ? grain : size },
      ];
    if (type === "layer") {
      const l = hist.layers[j],
        move = (q) => ({ x: q.x + dx, y: q.y + dy });
      transient = hist.layers.slice();
      transient[j] = end
        ? l.kind === "↗" && end === l.a
          ? { ...l, b: p }
          : { ...l, a: p, b: end }
        : { ...l, a: move(l.a), b: move(l.b) };
    }
    paint();
  };
  display.onpointerup = (e) => {
    if (!drag) return;
    const { type, old, j } = drag;
    drag = null;
    if (!rect?.w || !rect.h) rect = old;
    if (transient) {
      if (type === "layer") {
        const before = hist.layers[j],
          after = transient[j];
        if (JSON.stringify(before) !== JSON.stringify(after))
          hist.push(transient);
        transient = null;
        recognize();
        controls();
        return;
      }
      commit(transient);
      return;
    }
    if (type !== "select") recognize();
    controls();
  };
  display.ondblclick = (e) => {
    const j = layerAt(point(e)),
      l = hist.layers[j];
    if (
      e.button !== 0 ||
      typing ||
      !inside(point(e), rect) ||
      activeLong ||
      locked
    )
      return;
    if (l?.kind === "T") edit(l.a, j);
    else if (
      !tool &&
      j < 0 &&
      !handles().some((q) => near(point(e), q)) &&
      quickCopy()
    )
      exportImage("copy");
  };
  display.onpointercancel = () => {
    if (drag) abortDrag();
  };
  function abortDrag() {
    rect = drag.old;
    drag = null;
    transient = null;
    recognize();
    controls();
  }
  async function copyText() {
    if (!selected.length) return;
    await act("text", textOf(selected));
  }
  async function exportImage(op) {
    if (!rect || locked || drag || activeLong || paused) return false;
    if (areaView.busy) {
      notice(t("areaWait"));
      return false;
    }
    typing?.blur();
    locked = true;
    try {
      const bytes = await png(snapshot());
      if (paused) return false;
      const origin = longImage ? anchor : rect;
      const result = await output(
        op,
        bytes,
        op === "pin" ? [origin.x, origin.y] : null,
      );
      if (result === "cancel") return false;
      if (op === "save") notice(t("imageSaved"));
      else await act("close");
      return true;
    } catch (e) {
      notice(e);
      return false;
    } finally {
      locked = false;
    }
  }
  saveBeforeQuit = () => exportImage("save");
  window.cancelShot = async () => {
    if (locked) return;
    if (hist.layers.length || longImage) {
      const a = await ask(t("closeShotPrompt"), [
        ["cancel", t("cancel")],
        ["discard", t("discard")],
        ["save", t("save")],
      ]);
      if (a === "cancel" || (a === "save" && !(await exportImage("save"))))
        return;
    }
    await act("close");
  };
  function choose(k, force = false) {
    tool = !force && tool === k ? "" : k;
    selected = [];
    active = -1;
    controls();
    if (tool === "▧") notice(t("mosaicWarn"));
  }
  const divider = () => tools.append(document.createElement("i"));
  toolGroup(tools, ["□", "○"], t("groupShapes"), choose);
  for (const k of ["↗", "①", "T"]) icon(tools, k, () => choose(k));
  toolGroup(tools, ["▧", "■"], t("groupMask"), choose);
  divider();
  icon(tools, "↶", () => undo());
  icon(tools, "↷", () => undo(true));
  divider();
  const retry = icon(tools, "OCR", () => {
    recognize(true);
    controls();
  });
  const areaView = areaTranslator(controls);
  window.stopAreaTranslation = areaView.stop;
  const areaBtn = icon(tools, "area", () => {
    if (!rect || locked || drag || activeLong || paused) return;
    tool = "";
    active = -1;
    selected = [];
    if (!recognitionKey) recognize();
    return areaView.toggle();
  });
  const scrollBtn = icon(tools, "scroll", scrollShot);
  icon(tools, "pin", () => exportImage("pin"));
  divider();
  icon(tools, "save", () => exportImage("save"));
  icon(tools, "copy", () => exportImage("copy"), "primary");
  const translateText = icon(textTools, "translate", (e) =>
    translateSelection(textOf(selected), e.currentTarget),
  );
  icon(textTools, "textCopy", copyText, "primary");
  oncontextmenu = (e) => e.preventDefault();
  onkeyup = (e) => {
    if (e.code === "Space") space = false;
  };
  function handleShotEscape() {
    if (main.querySelector?.(".choices:not([hidden])")) {
      document.dispatchEvent(new Event("dismissTools"));
      return true;
    }
    if (document.querySelector?.(".translation")) {
      dismissTranslation();
      return true;
    }
    if (typing || dialog.open || locked) return false;
    if (activeLong) {
      activeLong.cancel();
      return true;
    }
    if (drag) abortDrag();
    else if (areaView.stop()) return true;
    else if (selected.length || tool || active >= 0) {
      selected = [];
      active = -1;
      tool = "";
      controls();
    } else cancelShot();
    return true;
  }
  window.handleShotEscape = handleShotEscape;
  onkeydown = (e) => {
    if (translationKey(e)) return;
    if (typing || e.isComposing || dialog.open || locked || e.repeat) return;
    if (activeLong) {
      if (e.key === "Escape") handleShotEscape();
      if (e.key === "Enter") activeLong.finish();
      return;
    }
    const cmd = e.ctrlKey || e.metaKey,
      k = e.key.toLowerCase();
    if (k === "escape") {
      handleShotEscape();
      return;
    }
    if (!rect || drag) return;
    if (cmd && k === "c") {
      e.preventDefault();
      selected.length ? copyText() : exportImage("copy");
    } else if (cmd && k === "s") {
      e.preventDefault();
      exportImage("save");
    } else if (cmd && k === "t") {
      e.preventDefault();
      exportImage("pin");
    } else if (cmd && k === "z") {
      e.preventDefault();
      undo(e.shiftKey);
    } else if (k === "enter" && e.target === document.body) exportImage("copy");
    else if (k === "l" && !cmd) scrollShot();
    else if (k === "delete" || k === "backspace") remove();
    else if (k === " ") {
      space = true;
      e.preventDefault();
    }
  };
  onblur = () => {
    space = false;
  };
  onresize = () => {
    if (!activeLong) {
      layout();
      paint();
    }
  };
  main.onscroll = () => {
    if (!drag && !activeLong) position();
  };
  paint();
  notice(t("dragToSelect"), 1600);
  async function scrollShot() {
    if (!rect || longImage || locked || activeLong) return;
    if (hist.layers.length) {
      notice(t("saveBeforeScroll"));
      return;
    }
    const r = { ...rect }, ratio = devicePixelRatio;
    let panel = scrollPanel(r, W, H, ratio, r.h);
    if (!panel) {
      notice(t("scrollSpaceNeeded"));
      return;
    }
    if (r.h < 48 || r.w < 16) {
      notice(t("selectionTooSmall"));
      return;
    }
    const rows = (part) => {
      const { data } = part.getContext("2d").getImageData(0, 0, r.w, r.h);
      return scrollRows(data, r.w, r.h);
    };
    // Seed from the original bitmap, before any fast first scroll.
    let current = crop(im, r), prev = rows(current);
    invalidate();
    notice("");
    tool = "";
    active = -1;
    const pane = document.createElement("div");
    pane.className = "long";
    pane.innerHTML =
      "<b>" +
      t("scrollTitle") +
      "</b><p>" +
      t("scrollHint") +
      "</p><canvas></canvas><footer></footer>";
    const preview = pane.querySelector("canvas"),
      status = pane.querySelector("p"),
      actions = pane.querySelector("footer");
    const session = {
      pause: () => {
        revision++;
        clearInterval(interval);
        show(t("scrollPaused"));
      },
      cancel: () => stop(false),
      finish: () => stop(true),
    };
    activeLong = session;
    let running = false, interval, revision = 0, misses = 0, closing = false;
    let resizing = Promise.resolve();
    const stack = [];
    const undo = button(actions, t("scrollUndo"), () => {
      if (!stack.length || closing) return;
      revision++;
      const step = stack.pop();
      const before = crop(current, { x: 0, y: 0, w: r.w, h: step.height });
      if (step.cut < step.height)
        before.getContext("2d").drawImage(step.prior, 0, step.cut);
      current.width = 0;
      current = before;
      prev = step.prev;
      misses = 0;
      show(t("scrollBack"));
    });
    button(actions, t("cancel"), session.cancel);
    button(actions, t("scrollDone"), session.finish, "primary");
    const menus = [...main.querySelectorAll(".choices")];
    main.replaceChildren(pane);
    async function stop(done) {
      if (closing || dialog.open) return;
      if (
        !done &&
        stack.length &&
        (await ask(t("discardScrollPrompt"), [
          ["cancel", t("cancel")],
          ["discard", t("discard")],
        ])) !== "discard"
      )
        return;
      closing = true;
      clearInterval(interval);
      revision++;
      try {
        await resizing;
        await act("resize", [0, 0, 0, 0]);
      } catch (e) {
        closing = false;
        notice(e);
        return;
      }
      main.replaceChildren(display, bar, extra, info, ...menus);
      if (done) {
        anchor = { x: r.x, y: r.y };
        im = current;
        W = im.width;
        H = im.height;
        display.width = W;
        display.height = H;
        rect = { x: 0, y: 0, w: W, h: H };
        longImage = true;
        scrollBtn.hidden = true;
        main.style.cssText = "height:100vh;overflow:auto";
      }
      activeLong = null;
      layout();
      controls();
      recognize();
    }
    function show(msg) {
      status.textContent = msg;
      undo.disabled = !stack.length;
      pane.querySelector("b").textContent = t("scrollHeight", { h: current.height });
      const next = scrollPanel(r, W, H, ratio, current.height);
      if (next[3] !== panel[3]) {
        panel = next;
        resizing = resizing
          .then(() => !closing && act("resize", next))
          .catch((error) => notice(error));
      }
      const view = scrollPreview(panel, ratio, r.w, current.height);
      preview.width = view.w;
      preview.height = view.h;
      preview.getContext("2d").drawImage(
        current, 0, view.y, r.w, view.visible, 0, 0, view.w, view.h,
      );
    }
    async function tick() {
      if (paused || running || dialog.open || activeLong !== session) return;
      const rev = revision;
      running = true;
      try {
        const frame = await bitmap([r.x, r.y, r.w, r.h]);
        if (rev !== revision || activeLong !== session || dialog.open) return;
        if (frame.width !== r.w || frame.height !== r.h) {
          clearInterval(interval);
          show(t("scrollScreenChanged"));
          return;
        }
        const part = crop(frame, { x: 0, y: 0, w: r.w, h: r.h });
        const next = rows(part);
        part.width = 0;
        const match = scrollMatch(prev, next);
        if (match === 0) {
          if (misses) show(t("scrollHint"));
          misses = 0;
          return;
        }
        if (!match) {
          // Always retry against the last confirmed frame. Never concatenate
          // unaligned frames or discard content when the page jumps.
          misses++;
          if (misses === 1) show(t("scrollRetry"));
          if (misses === 3) show(t("scrollPausedOverlap"));
          return;
        }
        misses = 0;
        const { d, end } = match,
          h = current.height + d;
        if (
          h > 30000 ||
          h * r.w > 42000000 ||
          stack.length >= 240 ||
          stack.reduce((sum, step) => sum + step.prior.height, r.h - end) * r.w > 16000000
        ) {
          clearInterval(interval);
          show(t("scrollMemLimit"));
          return;
        }
        const result = surface(r.w, h),
          g = result.getContext("2d");
        if (!g) throw Error(t("scrollOom"));
        const cut = current.height - (r.h - end);
        g.drawImage(current, 0, 0);
        g.drawImage(
          frame,
          0,
          end - d,
          r.w,
          r.h - end + d,
          0,
          cut,
          r.w,
          r.h - end + d,
        );
        const prior = crop(current, {
          x: 0,
          y: cut,
          w: r.w,
          h: current.height - cut || 1,
        });
        stack.push({ height: current.height, prev, prior, cut });
        current.width = 0;
        current = result;
        prev = next;
        show(t("scrollStitched"));
      } catch (e) {
        if (rev === revision && activeLong === session) {
          misses++;
          show(String(e));
        }
      } finally {
        running = false;
      }
    }
    try {
      show(t("scrollHint"));
      resizing = act("resize", panel);
      await resizing;
      if (!paused && !closing && activeLong === session) {
        interval = setInterval(tick, 120);
        tick();
      }
    } catch (e) {
      resizing = Promise.resolve();
      notice(e);
      await stop(false);
    }
  }
}

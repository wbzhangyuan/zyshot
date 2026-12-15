const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
function box(a, b) {
  const x = Math.floor(Math.min(a.x, b.x)),
    y = Math.floor(Math.min(a.y, b.y));
  return {
    x,
    y,
    w: a.x === b.x ? 0 : Math.ceil(Math.max(a.x, b.x)) - x,
    h: a.y === b.y ? 0 : Math.ceil(Math.max(a.y, b.y)) - y,
  };
}
function inside(p, b) {
  return b && p.x >= b.x && p.y >= b.y && p.x < b.x + b.w && p.y < b.y + b.h;
}
function intersects(a, b) {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );
}
function chars(rows, area, masks, measure) {
  let out = [];
  for (const row of rows) {
    const [s, x, y, w, h, glyphs] = row;
    const r = {
      x: area.x + x * area.w,
      y: area.y + y * area.h,
      w: w * area.w,
      h: h * area.h,
    };
    if (!s || masks.some((m) => intersects(r, m))) continue;
    const letters = Array.from(s);
    if (Array.isArray(glyphs) && glyphs.length === letters.length) {
      const boxes = glyphs.map((g) =>
        Array.isArray(g) && g.length >= 4 && g[2] > 0 && g[3] > 0
          ? {
              x: area.x + g[0] * area.w,
              y: area.y + g[1] * area.h,
              w: g[2] * area.w,
              h: g[3] * area.h,
            }
          : null,
      );
      if (boxes.some(Boolean)) {
        for (let i = 0; i < boxes.length; ) {
          if (boxes[i]) {
            i++;
            continue;
          }
          let end = i;
          while (end + 1 < boxes.length && !boxes[end + 1]) end++;
          const prev = i > 0 ? boxes[i - 1] : null,
            next = end + 1 < boxes.length ? boxes[end + 1] : null,
            left = prev ? prev.x + prev.w : r.x,
            right = next ? next.x : r.x + r.w,
            gap = Math.max(0, right - left),
            ref = prev || next || r;
          const weights = [];
          let total = 0;
          for (let k = i; k <= end; k++) {
            const wt = Math.max(1, measure(letters[k]));
            weights.push(wt);
            total += wt;
          }
          let offset = 0;
          for (let k = i; k <= end; k++) {
            const cw = gap ? (gap * weights[k - i]) / total : 0;
            boxes[k] = { x: left + offset, y: ref.y, w: cw, h: ref.h };
            offset += cw;
          }
          i = end + 1;
        }
        for (let i = 0; i + 1 < boxes.length; i++) {
          const a = boxes[i],
            b = boxes[i + 1];
          if (a.w <= 0 || b.w <= 0) continue;
          const aEnd = a.x + a.w;
          if (aEnd > b.x && a.x < b.x) {
            const mid = clamp((aEnd + b.x) / 2, a.x, b.x + b.w);
            a.w = mid - a.x;
            b.w = b.x + b.w - mid;
            b.x = mid;
          } else if (b.x > aEnd && b.x - aEnd < r.h * 0.25) {
            a.w = b.x - a.x;
          }
        }
        letters.forEach((c, i) => out.push({ ...boxes[i], c, row: r }));
        continue;
      }
    }
    let sum = 0;
    const widths = letters.map((c) => measure(c)),
      scale = r.w / widths.reduce((a, b) => a + b, 0);
    letters.forEach((c, i) => {
      const width = widths[i] * scale;
      out.push({ ...r, x: r.x + sum, w: width, c, row: r });
      sum += width;
    });
  }
  return out;
}
function nearestChar(all, p) {
  if (!all.length) return null;
  const exact = all.find((v) => inside(p, v));
  if (exact) return exact;
  let minDy = Infinity;
  for (const v of all) {
    if (v.w <= 0 || v.h <= 0) continue;
    const dy =
      p.y < v.y ? v.y - p.y : p.y > v.y + v.h ? p.y - (v.y + v.h) : 0;
    if (dy < minDy) minDy = dy;
  }
  if (!Number.isFinite(minDy)) return null;
  let best = null,
    bestDx = Infinity,
    bestCenter = Infinity;
  for (const v of all) {
    if (v.w <= 0 || v.h <= 0) continue;
    const dy =
      p.y < v.y ? v.y - p.y : p.y > v.y + v.h ? p.y - (v.y + v.h) : 0;
    const tol = minDy === 0 ? Math.max(2, v.h * 0.25) : 2;
    if (dy > minDy + tol) continue;
    const dx =
      p.x < v.x ? v.x - p.x : p.x > v.x + v.w ? p.x - (v.x + v.w) : 0;
    const center = Math.hypot(
      p.x - (v.x + v.w / 2),
      p.y - (v.y + v.h / 2),
    );
    if (
      dx < bestDx - 0.5 ||
      (Math.abs(dx - bestDx) <= 0.5 && center < bestCenter)
    ) {
      best = v;
      bestDx = dx;
      bestCenter = center;
    }
  }
  return best;
}
function selectionRects(sel) {
  const out = [];
  for (const v of sel) {
    if (v.w <= 0 || v.h <= 0) continue;
    const last = out[out.length - 1];
    if (
      last &&
      last.row === v.row &&
      v.x <= last.x + last.w + 2 &&
      v.x + v.w >= last.x - 2
    ) {
      const x = Math.min(last.x, v.x),
        y = Math.min(last.y, v.y),
        right = Math.max(last.x + last.w, v.x + v.w),
        bottom = Math.max(last.y + last.h, v.y + v.h);
      last.x = x;
      last.y = y;
      last.w = right - x;
      last.h = bottom - y;
    } else {
      out.push({ x: v.x, y: v.y, w: v.w, h: v.h, row: v.row });
    }
  }
  return out;
}
function select(all, a, b) {
  const first = all.indexOf(a),
    last = all.indexOf(b);
  if (first < 0 || last < 0) return [];
  const start = first < last ? a : b,
    end = first < last ? b : a;
  const line = Math.abs(start.y - end.y) < start.h * 0.55;
  return all
    .slice(Math.min(first, last), Math.max(first, last) + 1)
    .filter(
      (v) =>
        v.row === start.row ||
        (line && Math.abs(v.y - start.y) < start.h * 0.55 && v.x <= end.x) ||
        (v.row.x < start.row.x + start.row.w &&
          v.row.x + v.row.w > start.row.x),
    );
}
function textOf(sel) {
  return sel
    .map((v, i) => {
      const prev = sel[i - 1];
      if (!prev || prev.row === v.row) return v.c;
      return (
        (Math.abs(prev.y - v.y) > v.h * 0.55
          ? "\n"
          : v.x - prev.x - prev.w > v.h * 0.2
            ? " "
            : "") + v.c
      );
    })
    .join("");
}
function historyStack() {
  let past = [],
    now = [],
    future = [];
  return {
    get layers() {
      return now;
    },
    push(next) {
      past.push(now);
      future = [];
      now = next;
    },
    undo() {
      if (past.length) {
        future.push(now);
        now = past.pop();
      }
    },
    redo() {
      if (future.length) {
        past.push(now);
        now = future.pop();
      }
    },
  };
}
// Independent vertical strips keep a scrollbar, sticky sidebar or hover effect
// from invalidating every row. Exclude the thin outer gutters from matching only.
function scrollRows(pixels, w, h) {
  return {
    exact: rowHashes(pixels, w, h, false),
    coarse: rowHashes(pixels, w, h, true),
  };
}

function rowHashes(pixels, w, h, coarse) {
  const margin = Math.min(Math.floor(w / 12), 32),
    span = w - 2 * margin,
    bands = Math.min(6, Math.max(1, Math.floor(span / 60)));
  return Array.from({ length: bands }, (_, i) => {
    const left = margin + Math.floor((i * span) / bands),
      right = margin + Math.floor(((i + 1) * span) / bands),
      step = Math.max(1, Math.floor((right - left) / 40)),
      rows = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      let hash = 0;
      for (let x = left; x < right; x += step) {
        const k = (y * w + x) * 4;
        const value = coarse
          ? (pixels[k] + 2 * pixels[k + 1] + pixels[k + 2] + 32) >> 6
          : (pixels[k] << 16) | (pixels[k + 1] << 8) | pixels[k + 2];
        hash = Math.imul(hash ^ value, 16777619);
      }
      rows[y] = hash;
    }
    return rows;
  });
}

function scrollMatch(before, after) {
  // ScreenCaptureKit can dither identical pixels between frames. Retry using
  // rounded brightness, keeping exact RGB for fine gradients and line art.
  const exact = matchBands(before.exact, after.exact);
  return exact ?? matchBands(before.coarse, after.coarse);
}

function matchBands(before, after) {
  const h = before[0].length;
  let top = h, end = 0;
  const moving = [];
  for (let band = 0; band < before.length; band++) {
    const a = before[band], b = after[band];
    let first = 0, last = h;
    while (first < h && a[first] === b[first]) first++;
    if (first === h) continue;
    while (last > first && a[last - 1] === b[last - 1]) last--;
    if (last - first < 6) continue;
    moving.push({ a, b });
    top = Math.min(top, first);
    end = Math.max(end, last);
  }
  if (!moving.length) return 0;
  // Vote using distinctive rows only. Blank backgrounds and repeated
  // separators must never suffice to infer the distance or direction.
  const minOverlap = Math.max(12, Math.ceil((end - top) * 0.10));
  const votes = new Map();
  for (const { a, b } of moving) {
    const positions = new Map();
    for (let i = top; i < end; i++) {
      positions.set(a[i], positions.has(a[i]) ? -1 : i);
    }
    for (let i = top; i < end; i++) {
      const j = positions.get(b[i]);
      if (j == null || j < 0 || j === i) continue;
      const d = j - i;
      votes.set(d, (votes.get(d) || 0) + 1);
    }
  }
  const [[d, support] = [], runner] = [...votes].sort((a, b) => b[1] - a[1]);
  if (!(d > 0) || support < 6 || (runner && runner[1] * 2 >= support)) return null;
  const overlap = end - top - d;
  if (overlap < minOverlap) return null;
  let evidence = 0;
  for (const { a, b } of moving) {
    let matched = 0;
    const distinct = new Set();
    for (let i = top; i < end - d; i++) {
      if (a[i + d] !== b[i]) continue;
      matched++;
      if (a[i] !== b[i]) distinct.add(b[i]);
    }
    if (matched >= overlap * 0.85 && distinct.size >= 3) {
      evidence += distinct.size;
    }
  }
  return evidence >= 6 ? { d, end } : null;
}

function shift(prev, next, w, h) {
  return scrollMatch(scrollRows(prev, w, h), scrollRows(next, w, h));
}

// All rectangles are in display pixels. Keep the preview next to the
// selection and clamp the growing preview to the available space.
function scrollPanel(r, W, H, scale, imageHeight) {
  const px = (v) => Math.ceil(v * scale);
  const gap = px(8), minWidth = px(180), width = px(232);
  const right = W - r.x - r.w - gap, left = r.x - gap;
  const bottom = H - r.y - r.h - gap, above = r.y - gap;
  const side = Math.max(right, left) >= minWidth;
  let x, y, w, maxH = H - 2 * gap;
  if (side) {
    const useRight = right >= minWidth;
    w = Math.min(width, useRight ? right : left);
    x = useRight ? r.x + r.w + gap : left - w;
  } else {
    w = Math.min(width, W - 2 * gap);
    x = clamp(r.x, gap, W - w - gap);
    maxH = Math.max(bottom, above);
  }
  if (w < minWidth || maxH < px(164)) return null;
  maxH = Math.min(maxH, px(600));
  const h = clamp(
    px(108) + Math.round(((w - px(20)) * imageHeight) / r.w),
    px(164),
    maxH,
  );
  if (side) {
    y = clamp(r.y, gap, H - gap - h);
  } else {
    y = bottom >= above ? r.y + r.h + gap : above - h;
  }
  return [x, y, w, h];
}
// Exactly one running task and one replaceable pending task per editor.
// A stale task can finish its native call but cannot publish or start another tile.
function ocrQueue() {
  let generation = 0,
    pending = null,
    running = false;
  function clear() {
    generation++;
    pending = null;
  }
  async function pump() {
    if (running) return;
    running = true;
    try {
      while (pending) {
        const job = pending,
          token = generation;
        pending = null;
        const current = () => token === generation;
        try {
          await job.run(current);
        } catch (error) {
          if (current()) job.fail(error);
        }
      }
    } finally {
      running = false;
    }
  }
  function submit(run, fail) {
    clear();
    pending = { run, fail };
    return pump();
  }
  return { submit, clear };
}
function ocrKey(rect, masks) {
  return JSON.stringify([
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    masks.map((r) => [r.x, r.y, r.w, r.h]),
  ]);
}
function ocrTiles(area) {
  const tiles = [];
  for (let y = 0; y < area.h; y += 2200) {
    const part = { ...area, y: area.y + y, h: Math.min(2200, area.h - y) };
    const ratio = Math.min(
      1,
      2560 / part.w,
      Math.sqrt(3600000 / (part.w * part.h)),
    );
    tiles.push({
      part,
      width: Math.max(1, Math.floor(part.w * ratio)),
      height: Math.max(1, Math.floor(part.h * ratio)),
    });
  }
  return tiles;
}
function pinZoomSize(
  currentW,
  naturalW,
  naturalH,
  dpr,
  deltaY,
  deltaMode = 0,
) {
  const k = dpr > 0 ? dpr : 1;
  const actualW = naturalW / k;
  const minW = Math.max(1, Math.min(actualW, 70));
  const maxW = Math.max(minW, actualW * 5);
  const unit = deltaMode === 1 ? 24 : deltaMode === 2 ? 120 : 1;
  const dy = clamp(deltaY * unit, -120, 120);
  const baseW = currentW > 0 ? currentW : actualW;
  const w = clamp(baseW * Math.exp(-dy * 0.0025), minW, maxW);
  const h = Math.max(1, (w * naturalH) / naturalW);
  return { w, h };
}
if (typeof module !== "undefined")
  module.exports = {
    box,
    inside,
    intersects,
    chars,
    nearestChar,
    selectionRects,
    select,
    textOf,
    ocrQueue,
    ocrKey,
    ocrTiles,
    historyStack,
    shift,
    scrollPanel,
    pinZoomSize,
  };

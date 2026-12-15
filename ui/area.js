// Keep the coordinates of each OCR glyph. Windows reports words individually,
// so join close neighbours on a baseline, but never bridge a column or a mask.
function englishRegions(letters) {
  const regions = [];
  const standalone = new Set();
  const mixed = new Set(letters.filter((v) => /\p{Script=Han}/u.test(v.c)).map((v) => v.row));
  let line = [];
  function finish() {
    if (!line.length) return;
    const text = line.map((v) => v.c).join("");
    const protectedText = /https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w.-]+\.[a-z]+|\b[\w-]+(?:\.[\w-]+)+\b/gi;
    function emit(start, end) {
      while (start < end && !/[a-z]/i.test(text[start])) start++;
      while (end > start && !/[a-z]/i.test(text[end - 1])) end--;
      if (start === end) return;
      // Include the sentence terminator so it moves with the translation.
      while (end < text.length && /[.!?,;:]/.test(text[end])) end++;
      if (text[end] === ")" && text.slice(start, end).includes("(")) {
        end++;
        while (end < text.length && /[.!?,;:]/.test(text[end])) end++;
      }
      const span = line.slice(start, end).filter((v) => v.w && v.h);
      if (!span.length) return;
      const x = Math.min(...span.map((v) => v.x)),
        y = Math.min(...span.map((v) => v.y)),
        w = Math.max(...span.map((v) => v.x + v.w)) - x,
        h = Math.max(...span.map((v) => v.y + v.h)) - y;
      const region = { text: text.slice(start, end).replace(/\s+/g, " "), x, y, w, h };
      regions.push(region);
      if (!text.slice(0, start).trim() && !text.slice(end).trim() &&
          !span.some((v) => mixed.has(v.row)))
        standalone.add(region);
    }
    let start = 0;
    for (const m of text.matchAll(protectedText)) {
      emit(start, m.index);
      start = m.index + m[0].length;
    }
    emit(start, text.length);
    line = [];
  }
  for (const glyph of letters) {
    // Vision can use full-width punctuation even on entirely English lines.
    const v = !mixed.has(glyph.row) && /[（），：；！？]/.test(glyph.c)
      ? { ...glyph, c: glyph.c.normalize("NFKC") } : glyph;
    if (!/^[\x20-\x7e’‘“”–—]$/.test(v.c)) {
      finish();
      continue;
    }
    const prev = line.at(-1);
    if (prev) {
      const gap = v.x - prev.x - prev.w,
        height = Math.max(v.h, prev.h),
        anotherRow = prev.row !== v.row;
      if (gap > height || (anotherRow &&
          (gap < -height * 0.2 || Math.abs(v.y + v.h - prev.y - prev.h) > height * 0.35))) {
        finish();
      } else if (anotherRow && !/\s/.test(prev.c + v.c)) {
        line.push({ c: " " });
      }
    }
    line.push(v);
  }
  finish();
  return groupParagraphs(regions, standalone);
}

// Only flow continuous prose. Retain each original line box for erasing,
// so the space between lines and the rest of a short final line stay intact.
function groupParagraphs(regions, standalone) {
  const blocks = [];
  const middle = (r) => r.y + r.h / 2;
  for (const row of regions) {
    const block = blocks.at(-1);
    const prev = block?.rows?.at(-1) || block;
    const first = block?.rows?.[0] || block;
    if (prev && standalone.has(prev) && standalone.has(row)) {
      const pitch = middle(row) - middle(prev);
      const scale = (prev.h + row.h) / 2;
      const similarSize = pitch > scale * .95 && pitch < scale * 2.25 &&
        Math.min(prev.h, row.h) > Math.max(prev.h, row.h) * .58;
      // A short last word can lack ascenders and descenders, giving it a
      // much shallower OCR box. Check the established line spacing instead.
      const short = row.w < .45 * first.w;
      const expectedPitch = block.rows &&
        (middle(prev) - middle(first)) / (block.rows.length - 1);
      const shortLabel = short && /^[A-Z]/.test(row.text) && !/[.!?]$/.test(row.text);
      const finalLine = short && row.h < prev.h && row.h >= prev.h * .35 &&
        (expectedPitch
          ? Math.abs(pitch - expectedPitch) <= expectedPitch * .22
          : pitch >= prev.h * .95 && pitch <= prev.h * 2);
      const aligned = Math.abs(row.x - first.x) < first.h * .55 && (similarSize || finalLine);
      if (aligned && !shortLabel && prev.w > 10 * prev.h && prev.w > .72 * first.w &&
          prev.text.split(" ").length >= 4 && !/[.!?:]$/.test(prev.text) &&
          block.text.length + row.text.length < 1200) {
        const rows = block.rows || [prev];
        rows.push(row);
        blocks[blocks.length - 1] = { rows, text: block.text + " " + row.text };
        continue;
      }
    }
    blocks.push(row);
  }
  return blocks;
}

function translationFont(size) {
  return "400 " + size + "px -apple-system, 'PingFang SC', 'Microsoft Yahei', sans-serif";
}

// Measure once when the result arrives. Keep Latin words together and attach
// opening and closing punctuation to the glyph on the appropriate side.
function paragraphLayout(ctx, text, rows) {
  const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const x = median(rows.map((r) => r.x));
  const first = rows[0], last = rows.at(-1);
  const top = first.y + first.h / 2;
  const pitch = (last.y + last.h / 2 - top) / (rows.length - 1);
  const size = Math.min(median(rows.map((r) => r.h)) * .91, pitch * .68);
  const tokens = text.replace(/([。！？])\s+(?=\p{Script=Han})/gu, "$1")
    .match(/[（“‘《【(]*(?:[a-zA-Z0-9]+(?:[.'-][a-zA-Z0-9]+)*|.)[，。！？；：、）”’》】,.!?:;)]*/gu) || [];
  for (let step = 0; step <= 10; step++) {
    const font = translationFont(size * (1 - step * .05));
    ctx.font = font;
    const lines = [];
    let i = 0;
    for (const row of rows) {
      let line = "", boundary;
      const width = row.x + row.w - x;
      while (i < tokens.length) {
        const next = line + tokens[i];
        if (ctx.measureText(next).width > width) break;
        line = next;
        i++;
        if (/[，。！？；：）]/.test(tokens[i - 1])) boundary = { line, i };
      }
      // Prefer a nearby clause boundary over leaving a word or two dangling.
      if (boundary && i < tokens.length && ctx.measureText(line).width - ctx.measureText(boundary.line).width < size * 3.5) {
        line = boundary.line;
        i = boundary.i;
      }
      if (!line) break;
      lines.push({ text: line.trim(), x, y: top + lines.length * pitch, font });
      if (i === tokens.length) return lines;
    }
  }
  return null;
}

function areaText(item) {
  if (!item?.text) return "";
  if (!item.dictionary) return item.text.trim();
  // The dictionary can return multiple senses, phonetics and part-of-speech labels.
  return item.text.match(/[\p{Script=Han}]+/u)?.[0] || "";
}

function prepareTranslations(image, regions, results) {
  if (!results.size) return [];
  const sample = surface(48, 20).getContext("2d", { willReadFrequently: true });
  const patches = [];
  for (const region of regions) {
    const text = areaText(results.get(region.text));
    if (!text || text === region.text) continue;
    const { x, y, w, h } = region.rows?.[0] || region;
    sample.clearRect(0, 0, 48, 20);
    sample.drawImage(image, x, y, w, h, 0, 0, 48, 20);
    const pixels = sample.getImageData(0, 0, 48, 20).data;
    // Pick the dominant colour in the text box and a contrasting ink colour.
    const colors = new Map();
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const key = r * 65536 + g * 256 + b;
      if (!colors.has(key)) colors.set(key, {
        count: 0, value: 'rgb(' + [r,g,b] + ')', light: .299*r + .587*g + .114*b,
      });
      colors.get(key).count++;
    }
    const palette = [...colors.values()].sort((a,b) => b.count - a.count);
    const bg = palette[0];
    const ink = palette.find((v) => Math.abs(v.light - bg.light) > 120 && v.count > 3);
    const fg = ink?.value || (bg.light < 145 ? "#fff" : "#151922");
    if (region.rows) {
      const lines = paragraphLayout(sample, text.replace(/\s+/g, " "), region.rows);
      if (lines) patches.push({ rows: region.rows, lines, bg: bg.value, fg });
      continue;
    }
    const center = !/\s/.test(region.text) && w < 5 * h;
    patches.push({ x, y, w, h, text, center, bg: bg.value, fg });
  }
  return patches;
}

function paintTranslations(ctx, patches) {
  for (const { x, y, w, h, text, center, bg, fg, rows, lines } of patches) {
    ctx.save();
    if (rows) {
      ctx.fillStyle = bg;
      for (const r of rows) {
        const pad = Math.ceil(r.h * .07);
        ctx.fillRect(Math.floor(r.x) - pad, Math.floor(r.y) - pad,
          Math.ceil(r.w) + 2 * pad + 1, Math.ceil(r.h) + 2 * pad + 1);
      }
      ctx.fillStyle = fg;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      for (const line of lines) {
        ctx.font = line.font;
        ctx.fillText(line.text, line.x, line.y);
      }
      ctx.restore();
      continue;
    }
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = fg;
    ctx.textBaseline = "middle";
    ctx.textAlign = center ? "center" : "left";
    ctx.font = translationFont(h * .82);
    ctx.fillText(text, center ? x + w / 2 : x, y + h * .45, w);
    ctx.restore();
  }
}

function areaTranslator(refresh, request = act, message = notice) {
  let source, patches = [], busy = false, generation = 0;
  function reset() {
    generation++;
    patches = [];
    busy = false;
  }
  function stop() {
    if (!busy && !patches.length) return false;
    reset();
    message("");
    refresh();
    return true;
  }
  async function run() {
    const id = generation;
    const { image, letters } = source;
    const regions = englishRegions(letters);
    const unique = [...new Set(regions.map((r) => r.text))];
    const results = new Map();
    let problem;
    try {
      const size = source.windows ? 1 : 12;
      for (let i = 0; i < unique.length; i += size) {
        if (id !== generation) return;
        const part = unique.slice(i, i + size);
        const items = await request("translate_area", part);
        if (id !== generation) return;
        items.forEach((item, j) => {
          if (item?.error) problem = item.error;
          else results.set(part[j], item);
        });
        if (problem && ["macMissing","macOld","modelMissing","modelCorrupt","modelRuntime"].includes(problem) && size === 1) break;
      }
      patches = prepareTranslations(image, regions, results);
      if (!problem && patches.length < regions.length) problem = "areaPartial";
    } catch (error) {
      if (id !== generation) return;
      problem = error;
    }
    if (id !== generation) return;
    busy = false;
    refresh();
    if (!unique.length) message(t("noEnglish"));
    else if (problem) message((patches.length && problem !== "areaPartial" ? t("areaPartial") + " " : "") + t(problem));
    else message(patches.length ? "" : t("noEnglish"));
  }
  return {
    get active() { return busy || !!patches.length; },
    get busy() { return busy; },
    get key() { return busy ? "cancelArea" : patches.length ? "showOriginal" : "translateArea"; },
    draw(ctx) { paintTranslations(ctx, patches); },
    invalidate() {
      if (busy) message("");
      reset();
      source = null;
    },
    ready(image, letters, windows) {
      source = { image, letters, windows };
      if (busy) run();
    },
    toggle() {
      if (stop()) return;
      busy = true;
      refresh();
      message(t(source ? "translating" : "ocrWorking"), 30000);
      if (source) return run();
    },
    stop,
  };
}

if (typeof module !== "undefined") module.exports = { englishRegions, areaText, areaTranslator, paragraphLayout };

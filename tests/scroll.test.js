const test = require("node:test");
const assert = require("node:assert/strict");
const { shift, scrollPanel, scrollPreview } = require("../ui/core.js");

const width = 720, height = 360;
// Fixed top and bottom bars, sidebar, scrolling body and a moving thumb.
// Reproduce the small colour variations observed across macOS captures.
function page(offset, noise = 0, hover = false) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fixed = y < 16 || y >= 346 || x < 154;
      const row = fixed ? y : y + offset;
      const seed = Math.imul(row * 997 + x, 0x9e3779b1);
      let value = 16 + ((seed >>> 24) % 14) * 16;
      if (x >= width - 12) value = y < 90 + offset / 3 ? 80 : 250;
      if (hover && x > 480 && x < 565 && y < 110) value = 90;
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = value + ((x + y) % 3 - 1) * noise;
      data[i + 3] = 255;
    }
  }
  return data;
}

test("固定侧栏、滚动条、局部悬停和颜色抖动不干扰拼接", () => {
  assert.deepEqual(shift(page(0), page(111, 2, true), width, height), {
    d: 111, end: 346,
  });
  assert.equal(shift(page(0), page(0, 2), width, height), 0);
});

test("快速滚动只剩少量有效重叠时仍可拼接，无重叠时保留上次位置", () => {
  const last = page(100);
  assert.equal(shift(last, page(500), width, height), null);
  assert.equal(shift(last, page(70), width, height), null);
  assert.deepEqual(shift(last, page(389, 1), width, height), {
    d: 289, end: 346,
  });
});

// Simulate antialiased strokes moving between whole and half physical rows.
function lines(offset, half = false, repeat = false) {
  const data = new Uint8ClampedArray(width * height * 4);
  function tone(x, y) {
    const line = repeat ? 0 : Math.floor(y / 24);
    const glyph = Math.floor(x / 12);
    const seed = Math.imul(37 * glyph ^ Math.imul(137, line), 0x9e3779b1) >>> 24;
    const edge = Math.min(y % 24 - (seed % 6), 18 - (seed >> 5) - y % 24);
    if (seed < 45) return 248;
    return x % 12 < 9 && edge >= 0 ? (edge ? 24 : 110) : 248;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const k = 4 * (y * width + x);
      const v = tone(x, y + offset);
      data[k] = data[k + 1] = data[k + 2] =
        half ? (v + tone(x, y + offset + 1)) / 2 : v;
      data[k + 3] = 255;
    }
  }
  return data;
}

test("聊天计时数字局部刷新不触发重试，滚动仍按上次确认的位置拼接", () => {
  const before = lines(120);
  const tick = (offset, x, y) => {
    const data = lines(offset);
    for (let row = y; row < y + 20; row++) {
      const start = (row * width + x) * 4;
      data.fill(110, start, start + 24 * 4);
    }
    return data;
  };
  // The counter may straddle two sampling bands or touch the viewport edge.
  for (const [x, y] of [[94, 90], [350, 160], [98, 340]]) {
    const idle = tick(120, x, y);
    assert.equal(shift(before, idle, width, height), 0);
    assert.equal(shift(before, tick(90, x, y), width, height), null);
    assert.equal(shift(before, tick(165, x, y), width, height)?.d, 45);
  }
});

test("整行状态刷新需要上下文保持不动，大范围改变仍需重试", () => {
  const before = lines(120);
  for (const [x, y, w, h, expected] of [
    [80, 150, width - 160, 18, 0],
    [80, 0, width - 160, 18, null],
    [80, 342, width - 160, 18, null],
    [80, 50, 20, 90, null],
  ]) {
    const changed = before.slice();
    for (let row = y; row < y + h; row++) {
      const start = (row * width + x) * 4;
      changed.fill(110, start, start + w * 4);
    }
    assert.equal(shift(before, changed, width, height), expected);
  }
});

test("平滑滚动交替出现半像素偏差时，累计高度正确且停住不追加", () => {
  let prev = lines(0), total = 0;
  for (let i = 1; i <= 8; i++) {
    const next = lines(15 * i, i % 2);
    const match = shift(prev, next, width, height);
    assert.ok(match && Math.abs(match.d - 15) <= 1);
    total += match.d;
    prev = next;
  }
  assert.equal(total, 120);
  assert.equal(shift(prev, prev, width, height), 0);
});

test("模糊匹配拒绝反向、无重叠和重复内容，回到重叠区后能继续", () => {
  const prev = lines(120);
  assert.equal(shift(prev, lines(75, true), width, height), null);
  assert.equal(shift(prev, lines(640, true), width, height), null);
  assert.equal(shift(lines(0, false, true), lines(7, true, true), width, height), null);
  assert.equal(shift(prev, lines(150, true), width, height)?.d, 30);
});

for (const scale of [1, 1.25, 1.5, 2]) {
  test("达到高度上限后预览跟随底部，撤回时恢复原视野 " + scale, () => {
    const panel = [0, 0, 232 * scale, 600 * scale];
    const view = (h) => scrollPreview(panel, scale, 848, h);
    assert.equal(view(600).y, 0);
    const a = view(3000), b = view(3120);
    assert.equal(a.y + a.visible, 3000);
    assert.equal(b.y - a.y, 120);
    assert.equal(a.h, b.h);
    assert.equal(b.visible, a.visible);
    assert.equal(view(3000).y, a.y);
  });
  test("预览紧贴选区、随内容增高且始终在屏幕内 " + scale, () => {
    const W = 1440 * scale, H = 900 * scale, gap = 8 * scale;
    const r = { x: 120 * scale, y: 100 * scale, w: 800 * scale, h: 520 * scale };
    const first = scrollPanel(r, W, H, scale, r.h);
    assert.equal(first[0], r.x + r.w + gap);
    assert.equal(first[1], r.y);
    const next = scrollPanel(r, W, H, scale, 2 * r.h);
    assert.ok(next[3] > first[3]);
    assert.equal(next[0], first[0]);
    r.x = W - r.w;
    r.y = H - r.h;
    const [x, y, w, h] = scrollPanel(r, W, H, scale, 30000);
    assert.equal(x + w + gap, r.x);
    assert.ok(y >= 0 && y + h <= H);
    r.x = 0;
    r.w = W;
    const top = scrollPanel(r, W, H, scale, r.h);
    assert.equal(top[1] + top[3] + gap, r.y);
    r.y = 0;
    assert.equal(scrollPanel(r, W, H, scale, r.h)[1], r.h + gap);
    r.h = H;
    assert.equal(scrollPanel(r, W, H, scale, r.h), null);
  });
}

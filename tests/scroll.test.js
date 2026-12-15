const test = require("node:test");
const assert = require("node:assert/strict");
const { shift, scrollPanel } = require("../ui/core.js");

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

for (const scale of [1, 1.25, 1.5, 2]) {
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

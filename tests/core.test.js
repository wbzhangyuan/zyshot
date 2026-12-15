const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  box,
  inside,
  intersects,
  chars,
  nearestChar,
  selectionRects,
  select,
  textOf,
  historyStack,
  shift,
  pinZoomSize,
} = require("../ui/core.js");
for (const k of [1, 1.25, 1.5, 2]) {
  test("反向框选 " + k, () =>
    assert.deepEqual(box({ x: 100 * k, y: 60 * k }, { x: 0, y: 0 }), {
      x: 0,
      y: 0,
      w: 100 * k,
      h: 60 * k,
    }),
  );
}
test("半开像素边界", () => {
  const r = box({ x: 1.9, y: 1.1 }, { x: 10.9, y: 9 });
  assert.equal(r.w, 10);
  assert(!inside({ x: 11, y: 7 }, r));
  assert(!intersects(r, { ...r, x: 11 }));
});
const rows = [
  ["ZY-20481", 0, 0, 0.5, 0.4],
  ["旁栏", 0.7, 0, 0.2, 0.4],
  ["完成", 0, 0.5, 0.5, 0.4],
];
const area = { x: 0, y: 0, w: 200, h: 60 };
const all = chars(rows, area, [], () => 1);
test("双向选择四位", () => {
  for (const [a, b] of [
    [3, 6],
    [6, 3],
  ])
    assert.equal(textOf(select(all, all[a], all[b])), "2048");
});
test("保留标点与换行，跳过旁栏", () =>
  assert.equal(textOf(select(all, all[0], all.at(-1))), "ZY-20481\n完成"));
test("遮挡边界禁选", () =>
  assert.equal(
    textOf(chars(rows, area, [{ x: 39, y: 0, w: 5, h: 5 }], () => 1)).includes(
      "2048",
    ),
    false,
  ));
test("撤销后新增清除重做", () => {
  const h = historyStack();
  h.push([1]);
  h.push([1, 2]);
  h.undo();
  h.push([1, 3]);
  h.redo();
  assert.deepEqual(h.layers, [1, 3]);
});
function page(offset, n = 251) {
  return Uint8Array.from({ length: 400 }, (_, i) => {
    let y = i >> 2;
    return y < 8 || y >= 95 ? 0 : 1 + ((y + offset) % n);
  });
}
test("滚动去重和固定首尾", () =>
  assert.deepEqual(shift(page(0), page(24), 1, 100), { d: 24, end: 95 }));
test("重复帧", () => assert.equal(shift(page(1), page(1), 1, 100), 0));
test("反向滚动", () => assert.equal(shift(page(21), page(0), 1, 100), null));
test("不唯一拼接拒绝追加", () =>
  assert.equal(shift(page(0, 9), page(12, 9), 1, 100), null));
test("无重叠拒绝追加", () =>
  assert.equal(shift(page(0), page(100), 1, 100), null));
test("跨栏逆向选择不会夹带旁栏", () =>
  assert.equal(textOf(select(all, all.at(-1), all[0])), "ZY-20481\n完成"));
test("零面积不生成截图", () =>
  assert.equal(box({ x: 1.1, y: 4 }, { x: 1.1, y: 6 }).w, 0));
test("分段追加时无静默尾部截断", () => {
  let original = page(0),
    result = Array.from(original);
  for (const offset of [14, 31, 50]) {
    const next = page(offset),
      { d, end } = shift(original, next, 1, 100);
    result.splice(
      result.length - (100 - end) * 4,
      (100 - end) * 4,
      ...next.slice((end - d) * 4),
    );
    original = next;
  }
  assert.equal(result.length / 4, 150);
  assert.deepEqual(result.slice(-40), Array.from(page(50).slice(-40)));
});
test("逐字符真实坐标支持长路径局部选择与空格插值", () => {
  const line = "cd /Users/developer01/Desktop";
  const glyphs = Array.from(line).map((c, i) =>
    c === " " ? null : [0.05 + i * 0.03, 0.2, 0.028, 0.1],
  );
  const pathChars = chars(
    [[line, 0.05, 0.2, 0.87, 0.1, glyphs]],
    { x: 0, y: 0, w: 1000, h: 200 },
    [],
    () => 10,
  );
  assert.equal(pathChars.length, line.length);
  // Space between "cd" and "/Users" interpolated between index 1 and index 3.
  assert(pathChars[2].w > 0);
  const uIdx = line.indexOf("developer01");
  const nIdx = uIdx + "developer01".length - 1;
  const sel = select(pathChars, pathChars[uIdx], pathChars[nIdx]);
  assert.equal(textOf(sel), "developer01");
  // Contiguous chars on one row merge into a single highlight rect.
  const rects = selectionRects(sel);
  assert.equal(rects.length, 1);
  assert(rects[0].w > 200);
});
test("拖选终点偏出行高或移出右侧时就近吸附且不误跳他行", () => {
  const twoLines = chars(
    [
      ["abcde", 0.1, 0.1, 0.5, 0.15],
      ["1234567890", 0.1, 0.45, 0.8, 0.15],
    ],
    { x: 0, y: 0, w: 200, h: 200 },
    [],
    () => 10,
  );
  // Line 1: y=20..50, x=20..120; Line 2: y=90..120, x=20..180
  // Drifting 10px below line 1 and past its right edge stays on line 1 ('e').
  const end1 = nearestChar(twoLines, { x: 160, y: 60 });
  assert.equal(end1.c, "e");
  // Drifting 10px above line 2 snaps to line 2 ('9' or '0' near x=160).
  const end2 = nearestChar(twoLines, { x: 160, y: 80 });
  assert(end2.c === "9" || end2.c === "0");
  // Dragging from 'b' with slight downward drift still selects "bcde".
  const sel = select(twoLines, twoLines[1], end1);
  assert.equal(textOf(sel), "bcde");
});
test("贴图滚轮缩放支持方向、deltaMode 归一化、连续累积与上下限保护", () => {
  // 800x600 physical image on 2x Retina display -> actual logical 400x300
  const up = pinZoomSize(400, 800, 600, 2, -40, 0);
  assert(up.w > 400 && up.w < 460);
  assert(Math.abs(up.h / up.w - 0.75) < 0.001);
  const down = pinZoomSize(400, 800, 600, 2, 40, 0);
  assert(down.w < 400 && down.w > 340);
  // Line mode (deltaMode=1) scales cleanly like pixel mode
  const lineUp = pinZoomSize(400, 800, 600, 2, -2, 1);
  assert(lineUp.w > 440 && lineUp.w < 470);
  // Huge delta spike is clamped per event instead of jumping immediately to bounds
  const spike = pinZoomSize(400, 800, 600, 2, -5000, 0);
  assert(spike.w < 600);
  // Rapid tiny deltas accumulate without deadzone
  let w = 400;
  for (let i = 0; i < 10; i++) w = pinZoomSize(w, 800, 600, 2, -4, 0).w;
  assert(w > 435);
  // Bounds clamp to [min(actualW, 70), actualW * 5]
  let tiny = 400;
  for (let i = 0; i < 40; i++) tiny = pinZoomSize(tiny, 800, 600, 2, 120, 0).w;
  assert.equal(Math.round(tiny), 70);
  let huge = 400;
  for (let i = 0; i < 40; i++) huge = pinZoomSize(huge, 800, 600, 2, -120, 0).w;
  assert.equal(Math.round(huge), 2000);
});

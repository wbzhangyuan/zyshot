const test = require("node:test"),
  assert = require("node:assert/strict");
const { ocrQueue, ocrKey, ocrTiles, chars } = require("../ui/core.js");
test("识别排队时只保留最后一次改框，旧结果不提交", async () => {
  const q = ocrQueue(),
    calls = [],
    out = [];
  let unblock;
  const pending = q.submit(async (current) => {
    calls.push("old");
    await new Promise((resolve) => (unblock = resolve));
    if (current()) out.push("old");
  }, assert.fail);
  for (let n = 0; n < 50; n++)
    q.submit(async (current) => {
      calls.push(n);
      if (current()) out.push(n);
    }, assert.fail);
  unblock();
  await pending;
  assert.deepEqual(calls, ["old", 49]);
  assert.deepEqual(out, [49]);
});
test("遮挡中止在途请求，过期错误静默，允许重试", async () => {
  const q = ocrQueue(),
    errors = [];
  const p = q.submit(
    async () => {
      throw Error("expired");
    },
    (e) => errors.push(e.message),
  );
  q.clear();
  await p;
  await q.submit(
    async () => {
      throw Error("timeout");
    },
    (e) => errors.push(e.message),
  );
  await q.submit(async (current) => assert(current()), assert.fail);
  assert.deepEqual(errors, ["timeout"]);
});
test("选区与遮挡位置均参与识别结果失效判断", () => {
  const rect = { x: 12, y: 35, w: 240, h: 50 },
    m = { x: 40, y: 60, w: 20, h: 15 };
  assert.equal(ocrKey(rect, []), ocrKey({ ...rect }, []));
  assert.notEqual(ocrKey(rect, []), ocrKey({ ...rect, x: 9 }, []));
  assert.notEqual(ocrKey(rect, []), ocrKey(rect, [m]));
  assert.notEqual(ocrKey(rect, [m]), ocrKey(rect, [{ ...m, y: 61 }]));
});
test("4K 长图预览降采样但字符仍按原始坐标映射，尾段完整", () => {
  const r = { x: 13, y: 27, w: 3840, h: 20000 },
    parts = ocrTiles(r);
  let next = 27;
  for (const { part, width, height } of parts) {
    assert.equal(part.y, next);
    next += part.h;
    assert(width <= 2560 && height * width <= 3600000);
    const letters = chars([["测试", 0.5, 0, 0.25, 0.1]], part, [], () => 1);
    assert.equal(letters[0].x, 1933);
    assert.equal(letters[0].y, part.y);
    assert.equal(letters[1].w, 480);
  }
  assert.equal(next, 20027);
});
test("普通选区维持原分辨率", () => {
  const r = { x: 0, y: 0, w: 1920, h: 1080 };
  assert.deepEqual(ocrTiles(r), [{ part: r, width: 1920, height: 1080 }]);
});

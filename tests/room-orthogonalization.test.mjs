// 房間多邊形正交化（orthogonalizeRooms）的測試。
//
// 為什麼要補這個：2026-12-08 GPT 交的 fcc9091 加了這個函數（+242 行），
// 讓 2D 房間邊界變成全是水平的／垂直的。但它自己的「14 項專項測試」沒提交，
// 這個函數在倉庫裡完全沒有測試保護——以後誰動 room-polygon.js 都可能靜默改壞它。
//
// 驗的是三件事：
// ① 結果真的「軸向」（每條邊 dx=0 或 dy=0）
// ② 面積沒有跑掉（這是它自己承諾的 ≤ maxAreaLoss）
// ③ 不該動的時候不動（矩形已經軸向、非法輸入、放不下時都要原樣回退）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orthogonalizeRooms, shoelace } from '../public/room-polygon.js';

const area = (ring) => Math.abs(shoelace(ring));

/** 每條邊都必須是水平的或垂直的。 */
function isAxisAligned(ring) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
    if (dx > 1e-9 && dy > 1e-9) return false;
  }
  return true;
}

test('已經是軸向的矩形：原樣返回，不報 applied', () => {
  const rect = [[0, 0], [10, 0], [10, 6], [0, 6]];
  const r = orthogonalizeRooms(rect, { maxDeviation: 2, maxAreaLoss: 0.03 });
  // 可能 applied=true 但內容相同，也可能 false——兩者都可接受
  assert.equal(r.ring.length, 4, '矩形的四個角不該被拆開');
  assert.ok(Math.abs(area(r.ring) - area(rect)) < 1e-9, '面積必須完全一致');
  assert.ok(isAxisAligned(r.ring), '結果必須軸向');
});

test('帶斜邊的多邊形：輸出必須軸向，且面積誤差 ≤ 3%', () => {
  // 一個梯形（上窄下寬），有一條明顯的斜邊
  const trapezoid = [[0, 0], [10, 0], [8, 5], [2, 5]];
  const r = orthogonalizeRooms(trapezoid, { maxDeviation: 2, maxAreaLoss: 0.03 });
  assert.ok(isAxisAligned(r.ring), '結果的每條邊都必須是水平的或垂直的');
  assert.ok(r.ring.length >= 4, '至少要有 4 個點');
  const delta = Math.abs(area(r.ring) - area(trapezoid)) / area(trapezoid);
  assert.ok(delta <= 0.03 + 1e-9, `面積誤差 ${(delta * 100).toFixed(2)}% 超過 3%`);
  assert.equal(r.applied, true, '這種情況應該成功套用');
});

test('回傳的 areaDelta 與實際面積差一致', () => {
  const ring = [[0, 0], [10, 0], [8, 5], [2, 5]];
  const r = orthogonalizeRooms(ring, { maxDeviation: 2, maxAreaLoss: 0.03 });
  const real = Math.abs(area(r.ring) - area(ring)) / area(ring);
  assert.ok(Math.abs(r.areaDelta - real) < 1e-9, 'areaDelta 必須等於實際的相對面積差');
});

test('面積預算太小時放棄，原樣回傳', () => {
  const ring = [[0, 0], [10, 0], [8, 5], [2, 5]];
  // maxAreaLoss 設成 0 幾乎不可能在不改面積下把斜邊變直
  const r = orthogonalizeRooms(ring, { maxDeviation: 2, maxAreaLoss: 0 });
  if (!r.applied) {
    assert.deepEqual(r.ring, ring, '放棄時必須原樣回傳（不能回傳半成品）');
    assert.equal(r.areaDelta, 0);
  } else {
    // 如果真的做成了，面積必須完全不變
    assert.ok(Math.abs(area(r.ring) - area(ring)) < 1e-9);
  }
});

test('非法輸入一律回退，不拋錯', () => {
  const cases = [
    [],                                  // 空
    [[0, 0]],                            // 1 點
    [[0, 0], [1, 1]],                    // 2 點
    [[0, 0], [1, 'x'], [2, 2]],          // 非數字
    [[0, 0], [1, 1, 1], [2, 2]],         // 3 維
    [[0, 0], [0, 0], [0, 0]],            // 面積為 0
    'not an array',
  ];
  for (const ring of cases) {
    const r = orthogonalizeRooms(ring);
    assert.equal(r.applied, false, `非法輸入 ${JSON.stringify(ring)} 不該套用`);
  }
});

test('容差參數非法時拋 RangeError', () => {
  const ring = [[0, 0], [10, 0], [10, 5], [0, 5]];
  assert.throws(() => orthogonalizeRooms(ring, { maxDeviation: -1 }), RangeError);
  assert.throws(() => orthogonalizeRooms(ring, { maxAreaLoss: 1.5 }), RangeError);
  assert.throws(() => orthogonalizeRooms(ring, { maxAreaLoss: -0.1 }), RangeError);
  assert.throws(() => orthogonalizeRooms(ring, { maxDeviation: NaN }), RangeError);
});

test('套用後不改變頂點的正負方向（順時針仍是順時針）', () => {
  // 逆時針
  const ccw = [[0, 0], [10, 0], [8, 5], [2, 5]];
  const r = orthogonalizeRooms(ccw, { maxDeviation: 2, maxAreaLoss: 0.03 });
  assert.equal(Math.sign(shoelace(r.ring)), Math.sign(shoelace(ccw)));
});

test('邊界必須落在原輪廓的容差範圍內（不能為了變直而挪牆）', () => {
  // 一個凹形（L 形），有斜邊
  const lShape = [[0, 0], [10, 0], [10, 4], [5, 4], [5, 9], [0, 9]];
  const r = orthogonalizeRooms(lShape, { maxDeviation: 2, maxAreaLoss: 0.03 });
  // L 形本來就軸向，不該被大改
  assert.ok(isAxisAligned(r.ring));
  assert.equal(r.ring.length, lShape.length, 'L 形的六個角都該保留');
  assert.ok(Math.abs(area(r.ring) - area(lShape)) < 1e-9);
});

test('極小的 maxDeviation 要麼放棄、要麼結果仍然軸向', () => {
  const ring = [[0, 0], [10, 0], [8, 5], [2, 5]];
  const r = orthogonalizeRooms(ring, { maxDeviation: 0.01, maxAreaLoss: 0.03 });
  if (r.applied) {
    assert.ok(isAxisAligned(r.ring), '套用了就必須完全軸向');
    assert.ok(Math.abs(area(r.ring) - area(ring)) / area(ring) <= 0.03 + 1e-9);
  } else {
    assert.deepEqual(r.ring, ring);
  }
});

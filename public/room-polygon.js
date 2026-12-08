// 從分割 mask 抽出房間多邊形。
//
// 為什麼要這個：Domira 現在用 AI 回的 4 點矩形畫房間，形狀失真、面積虛增 13–14%
// （2026-11-10 實測：客廳 L 形連通域多邊形 90,970 px、外接矩形 103,085 px）。
// 而 home-scene 的 ShapeGeometry 本來就能畫任意多邊形，缺的只是「從 mask 拿輪廓」這一步。
//
// 演算法：
//   1. 連通域標記（BFS，迭代不用遞歸，2000×2000 也不會爆棧）
//   2. 每個連通域取邊界像素，用 Moore 鄰域追外輪廓
//   3. 受边界偏移与面积约束的轴向合并，避免 DP 把像素阶梯连成穿墙的长斜边
//   4. 鞋帶公式算面積，再按 Pick's theorem 補回周長的一半
//
// 座標是「mask 像素座標」，轉成公尺由呼叫方按比例尺處理。

const FLOOR_CLASS = 0;

export function roomsFromMask(mask, width, height, options = {}) {
  const minAreaRatio = options.minAreaRatio ?? 0.01;

  const n = width * height;
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const eroded = new Uint8Array(n);
  // 3×3 腐蝕：邊界以外視為非地板，切斷 1–2px 的地板細橋。
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      let floor = true;
      for (let dy = -1; dy <= 1 && floor; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (mask[p + dy * width + dx] !== FLOOR_CLASS) { floor = false; break; }
        }
      }
      if (floor) eroded[p] = 1;
    }
  }

  // 檢查每個原始連通域；完全消失的那一塊改用原始地板作種子。
  const labelFloor = (seedsOnly) => {
    label.fill(-1);
    const sizes = [];
    const surviving = [];
    for (let start = 0; start < n; start++) {
      if (label[start] !== -1 || mask[start] !== FLOOR_CLASS || (seedsOnly && !eroded[start])) continue;
      const id = sizes.length;
      let sp = 0, count = 0, survives = false;
      stack[sp++] = start;
      label[start] = id;
      while (sp > 0) {
        const p = stack[--sp];
        count++;
        if (eroded[p]) survives = true;
        const x = p % width;
        const take = (q) => {
          if (label[q] !== -1 || mask[q] !== FLOOR_CLASS || (seedsOnly && !eroded[q])) return;
          label[q] = id;
          stack[sp++] = q;
        };
        if (x > 0) take(p - 1);
        if (x < width - 1) take(p + 1);
        if (p >= width) take(p - width);
        if (p + width < n) take(p + width);
      }
      sizes.push(count);
      surviving.push(survives);
    }
    return { sizes, surviving };
  };
  const original = labelFloor(false);
  const totalFloor = original.sizes.reduce((a, b) => a + b, 0);
  if (totalFloor === 0) return [];
  // 沒有任何種子時也會還原所有原始連通域，不讓狹窄小房間消失。
  for (let p = 0; p < n; p++) {
    if (label[p] >= 0 && !original.surviving[label[p]]) eroded[p] = 1;
  }
  const sizes = labelFloor(true).sizes;
  const minArea = totalFloor * minAreaRatio;

  // 從所有種子同時逐層擴散，還原地板並吸收牆／門到中線。
  // sizes 只累計地板，窗（3）與屋外（4）不分配；保留 absorbWalls:false。
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let p = 0; p < n; p++) {
    if (label[p] >= 0) queue[tail++] = p;
  }
  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const take = (q) => {
      if (label[q] !== -1) return;
      const c = mask[q];
      if (c !== FLOOR_CLASS && (options.absorbWalls === false || (c !== 1 && c !== 2))) return;
      label[q] = label[p];
      if (c === FLOOR_CLASS) sizes[label[q]]++;
      queue[tail++] = q;
    };
    if (x > 0) take(p - 1);
    if (x < width - 1) take(p + 1);
    if (p >= width) take(p - width);
    if (p + width < n) take(p + width);
  }

  const rooms = [];
  for (let id = 0; id < sizes.length; id++) {
    if (sizes[id] < minArea) continue;
    const contour = traceContour(label, width, height, id);
    if (contour.length < 4) continue;
    const simplified = orthogonalizeRooms(contour, {
      maxDeviation: options.maxDeviation ?? 2,
      maxAreaLoss: options.maxAreaLoss ?? 0.03,
    }).ring;
    if (simplified.length < 3) continue;
    // 像素輪廓的頂點落在像素中心，直接算面積會少掉周長的一半（30×30 的方框
    // 只追出 29×29，誤差 6.6%）。按 Pick's theorem 補回 B/2。
    let perimeter = 0;
    for (let i = 0; i < simplified.length; i++) {
      const a = simplified[i], b = simplified[(i + 1) % simplified.length];
      perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const area = Math.abs(shoelace(simplified)) + perimeter / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let sx = 0, sy = 0;
    for (const [x, y] of simplified) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      sx += x;
      sy += y;
    }
    rooms.push({
      polygon: simplified,
      area,
      pixels: sizes[id],
      bbox: [x0, y0, x1, y1],
      center: [sx / simplified.length, sy / simplified.length],
    });
  }

  rooms.sort((a, b) => b.area - a.area);
  return rooms;
}

/**
 * 多源 BFS：每個牆／門像素歸給離它最近的地板連通域。
 *
 * 難點是「距離」：不能用歐氏距離逐點算（262k 像素 × 30 間會爆），
 * 用 4 鄰域 BFS 分層擴散即可——牆通常只有幾個像素厚，BFS 的層數就是到最近房間的步數，
 * 兩間房在同一條中線上相遇，正好各分一半。
 *
 * 只吸收牆（1）與門（2）。窗（3）不吸收：它在外牆上，吃掉會讓房間朝外鼓出去。
 */
function absorbWalls(mask, width, height, label) {
  const n = width * height;
  const dist = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] >= 0) { dist[i] = 0; queue[tail++] = i; }
  }
  while (head < tail) {
    const p = queue[head++];
    const d = dist[p] + 1;
    const x = p % width, y = (p - x) / width;
    const take = (q) => {
      if (dist[q] !== -1) return;
      const c = mask[q];
      if (c !== 1 && c !== 2) return;
      dist[q] = d;
      label[q] = label[p];
      queue[tail++] = q;
    };
    if (x > 0) take(p - 1);
    if (x < width - 1) take(p + 1);
    if (y > 0) take(p - width);
    if (y < height - 1) take(p + width);
  }
}

/**
 * 從 mask 抽出門的位置（類別 2 的連通域）。
 *
 * 為什麼要單獨抽：門洞在 mask 裡既不是地板也不是牆，`roomsFromMask` 會把它按最近的
 * 房間吸收掉（讓地板連續、不留洞），代價是門本身在幾何上消失了。所以要在吸收之前
 * 先記下門在哪，之後在 2D／3D 上單獨畫出來。
 *
 * 回傳像素座標的 {cx, cy, x, y, w, h, area, horizontal}；轉公尺由呼叫方按比例尺處理。
 */
export function doorsFromMask(mask, width, height, options = {}) {
  // Explicit opt-in; remove this option to return to the learned door class.
  if (options.wallGaps === true) return doorsFromWallGaps(mask, width, height, options);
  return openingsFromMask(mask, width, height, 2, options);
}

export function windowsFromMask(mask, width, height, options = {}) {
  return openingsFromMask(mask, width, height, 3, options);
}

function openingsFromMask(mask, width, height, DOOR_CLASS, options) {
  const minAreaRatio = options.minAreaRatio ?? 0.0008;
  const n = width * height;
  const label = new Int32Array(n).fill(-1);
  const sizes = [];
  const stack = new Int32Array(n);
  let next = 0;

  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || mask[start] !== DOOR_CLASS) continue;
    let sp = 0;
    stack[sp++] = start;
    label[start] = next;
    let count = 0;
    while (sp > 0) {
      const p = stack[--sp];
      count++;
      const x = p % width, y = (p - x) / width;
      if (x > 0) { const q = p - 1; if (label[q] === -1 && mask[q] === DOOR_CLASS) { label[q] = next; stack[sp++] = q; } }
      if (x < width - 1) { const q = p + 1; if (label[q] === -1 && mask[q] === DOOR_CLASS) { label[q] = next; stack[sp++] = q; } }
      if (y > 0) { const q = p - width; if (label[q] === -1 && mask[q] === DOOR_CLASS) { label[q] = next; stack[sp++] = q; } }
      if (y < height - 1) { const q = p + width; if (label[q] === -1 && mask[q] === DOOR_CLASS) { label[q] = next; stack[sp++] = q; } }
    }
    sizes.push(count);
    next++;
  }

  const total = sizes.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const minArea = Math.max(4, total * minAreaRatio);
  const out = [];
  for (let id = 0; id < sizes.length; id++) {
    if (sizes[id] < minArea) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0;
    for (let i = 0; i < n; i++) {
      if (label[i] !== id) continue;
      const x = i % width, y = (i - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      sx += x; sy += y;
    }
    out.push({
      cx: sx / sizes[id], cy: sy / sizes[id],
      x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      area: sizes[id],
      horizontal: (x1 - x0) >= (y1 - y0),
    });
  }
  return out;
}

/** Infer openings from wall geometry only. Coordinates and fields match doorsFromMask.
 * Defaults are in mask pixels. Opt in via doorsFromMask(..., {wallGaps:true}).
 */
export function doorsFromWallGaps(mask, width, height, options = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || mask.length !== width * height) {
    throw new RangeError('Invalid wall mask dimensions');
  }
  const minGap = options.minGap ?? 40, maxGap = options.maxGap ?? 120;
  const n = width * height;
  const wall = Uint8Array.from(mask, c => c === 1 ? 1 : 0);
  const dirs = [[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]];
  const at = (a, x, y) => x >= 0 && y >= 0 && x < width && y < height ? a[y * width + x] : 0;
  const neighbors = (a, p) => {
    const x = p % width, y = Math.floor(p / width);
    return dirs.map(([dx,dy]) => at(a,x+dx,y+dy) ? (y+dy)*width+x+dx : -1).filter(q => q >= 0);
  };
  // Zhang-Suen: simultaneous deletion in each of the two subiterations.
  const thin = input => {
    const a = input.slice();
    let changed;
    do {
      changed = false;
      for (let phase = 0; phase < 2; phase++) {
        const remove = [];
        for (let p = 0; p < n; p++) {
          if (!a[p]) continue;
          const x = p % width, y = Math.floor(p / width);
          const b = dirs.map(([dx,dy]) => at(a,x+dx,y+dy));
          const count = b.reduce((s,v) => s+v,0);
          if (count < 2 || count > 6) continue;
          let transitions = 0;
          for (let k=0;k<8;k++) if (!b[k] && b[(k+1)%8]) transitions++;
          if (transitions !== 1) continue;
          if (phase === 0 ? b[0]*b[2]*b[4] || b[2]*b[4]*b[6] : b[0]*b[2]*b[6] || b[0]*b[4]*b[6]) continue;
          remove.push(p);
        }
        for (const p of remove) a[p] = 0;
        if (remove.length) changed = true;
      }
    } while (changed);
    return a;
  };
  let skeleton = thin(wall);
  const endpoints = () => Array.from(skeleton.keys()).filter(p => skeleton[p] && neighbors(skeleton,p).length === 1);
  let ends = endpoints();
  if (ends.length > 50) {
    // One 3x3 opening removes edge spurs; never close gaps.
    const eroded = new Uint8Array(n), opened = new Uint8Array(n);
    for (let p=0;p<n;p++) {
      const x=p%width,y=Math.floor(p/width);
      eroded[p] = wall[p] && dirs.every(([dx,dy]) => at(wall,x+dx,y+dy)) ? 1 : 0;
    }
    for (let p=0;p<n;p++) {
      const x=p%width,y=Math.floor(p/width);
      opened[p] = eroded[p] || dirs.some(([dx,dy]) => at(eroded,x+dx,y+dy)) ? 1 : 0;
    }
    skeleton = thin(opened); ends = endpoints();
  }
  const point = p => ({x:p%width,y:Math.floor(p/width)});
  const outward = start => {
    let prev=-1,p=start;
    for (let i=0;i<12;i++) {
      const next=neighbors(skeleton,p).filter(q=>q!==prev);
      if (next.length!==1) break;
      prev=p;p=next[0];
    }
    const a=point(start),b=point(p),len=Math.hypot(a.x-b.x,a.y-b.y)||1;
    return {x:(a.x-b.x)/len,y:(a.y-b.y)/len};
  };
  const tangents=ends.map(outward);
  // Bounded Dijkstra, with Euclidean weights for diagonal skeleton edges.
  const shortPath = (start,target,limit) => {
    const best=new Map([[start,0]]), queue=[[0,start]];
    while(queue.length) {
      queue.sort((a,b)=>b[0]-a[0]);
      const [d,p]=queue.pop();
      if(d!==best.get(p)) continue;
      if(p===target) return true;
      for(const q of neighbors(skeleton,p)) {
        const a=point(p),b=point(q),nd=d+Math.hypot(a.x-b.x,a.y-b.y);
        if(nd<=limit && nd<(best.get(q)??Infinity)) { best.set(q,nd);queue.push([nd,q]); }
      }
    }
    return false;
  };
  const candidates=[];
  for(let i=0;i<ends.length;i++) for(let j=i+1;j<ends.length;j++) {
    const a=point(ends[i]),b=point(ends[j]),dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
    if(d<minGap || d>maxGap) continue;
    const ux=dx/d,uy=dy/d;
    // Both wall tips must face the opening, excluding cross-wall pairs.
    if(tangents[i].x*ux+tangents[i].y*uy<0.9 || tangents[j].x*-ux+tangents[j].y*-uy<0.9) continue;
    if(shortPath(ends[i],ends[j],d*1.3)) continue;
    // Thinning pulls tips inside thick walls. Trim only the contiguous wall
    // caps at either end, then check every pixel of the actual opening.
    const samples=Math.max(60,Math.ceil(d*2)), values=[];
    for(let k=0;k<=samples;k++) values.push(at(wall,Math.round(a.x+dx*k/samples),Math.round(a.y+dy*k/samples)));
    let first=0,last=samples;
    while(first<=last && values[first]) first++;
    while(last>=first && values[last]) last--;
    if(first>last || values.slice(first,last+1).some(Boolean)) continue;
    const gap=(last-first+1)*d/samples;
    if(gap<minGap || gap>maxGap) continue;
    const thickness = p => {
      let t=1;
      for(const sign of [-1,1]) for(let k=1;k<=maxGap;k++) {
        if(!at(wall,Math.round(p.x-sign*uy*k),Math.round(p.y+sign*ux*k))) break;
        t++;
      }
      return t;
    };
    const thick=(thickness(a)+thickness(b))/2;
    const cx=a.x+dx*(first+last)/(2*samples),cy=a.y+dy*(first+last)/(2*samples);
    const w=Math.abs(ux)*gap+Math.abs(uy)*thick,h=Math.abs(uy)*gap+Math.abs(ux)*thick;
    candidates.push({cx,cy,x:cx-w/2,y:cy-h/2,w,h,area:gap*thick,horizontal:Math.abs(dx)>Math.abs(dy)});
  }
  const out=[];
  for(const door of candidates) {
    let merged={...door},again=true;
    while(again) {
      again=false;
      for(let i=0;i<out.length;i++) {
        const other=out[i];
        if(other.horizontal!==merged.horizontal) continue;
        const overlap=Math.max(0,Math.min(other.x+other.w,merged.x+merged.w)-Math.max(other.x,merged.x))*
          Math.max(0,Math.min(other.y+other.h,merged.y+merged.h)-Math.max(other.y,merged.y));
        if(overlap/Math.min(other.w*other.h,merged.w*merged.h)<=0.6) continue;
        const x=Math.min(other.x,merged.x),y=Math.min(other.y,merged.y);
        const w=Math.max(other.x+other.w,merged.x+merged.w)-x,h=Math.max(other.y+other.h,merged.y+merged.h)-y;
        merged={x,y,w,h,cx:x+w/2,cy:y+h/2,area:w*h,horizontal:merged.horizontal};
        out.splice(i,1);again=true;break;
      }
    }
    out.push(merged);
  }
  return out;
}

/** 追蹤連通域的外輪廓（Moore 鄰域，順時針繞一圈）。 */
function traceContour(label, width, height, id) {
  let startX = -1, startY = -1;
  for (let y = 0; y < height && startY < 0; y++) {
    for (let x = 0; x < width; x++) {
      if (label[y * width + x] === id) { startX = x; startY = y; break; }
    }
  }
  if (startY < 0) return [];

  const inside = (x, y) => x >= 0 && y >= 0 && x < width && y < height && label[y * width + x] === id;
  const dirs = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
  const contour = [];
  let cx = startX, cy = startY;
  let dir = 7;
  const maxSteps = width * height * 4;
  let steps = 0;
  do {
    contour.push([cx, cy]);
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 1 + k) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (inside(nx, ny)) {
        cx = nx; cy = ny;
        dir = (d + 4) % 8;
        found = true;
        break;
      }
    }
    if (!found) break;
    steps++;
  } while ((cx !== startX || cy !== startY) && steps < maxSteps);

  return contour;
}


// 容差同时约束两个方向，避免只检原顶点、却让新墙边跨过凹角。
// 面积预算以原始轮廓的相对变化计算（0.03 表示 3%），不能沿用 DP 已经改变的形状。
export function orthogonalizeRooms(ring, {maxDeviation = 2, maxAreaLoss = 0.03} = {}) {
  if (!Number.isFinite(maxDeviation) || maxDeviation < 0 ||
      !Number.isFinite(maxAreaLoss) || maxAreaLoss < 0 || maxAreaLoss > 1) {
    throw new RangeError('房间正交化容差无效');
  }
  const original = Array.isArray(ring) ? ring.map(p => Array.isArray(p) ? p.slice() : p) : [];
  const fallback = () => ({ring: original, applied: false, areaDelta: 0});
  if (original.length < 3 || original.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))) {
    return fallback();
  }
  const area = Math.abs(shoelace(original));
  if (area < 1e-9) return fallback();
  const source = cleanRoomRing(original, false);
  const basis = [];
  const step = Math.min(1, maxDeviation * 2);
  let generated = 0;
  for (let i = 0; i < source.length; i++) {
    const a = source[i], b = source[(i + 1) % source.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    basis.push(a.slice());
    if (dx === 0 || dy === 0) continue;
    if (step === 0) return fallback();
    const count = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / step);
    // 极小容差不能靠无限细分换取假成功，无法安全处理时保留原始轮廓。
    generated += count;
    if (generated > 100000) return fallback();
    for (let k = 0; k < count; k++) {
      const x0 = a[0] + dx * k / count;
      const y0 = a[1] + dy * k / count;
      const x1 = k + 1 === count ? b[0] : a[0] + dx * (k + 1) / count;
      const y1 = k + 1 === count ? b[1] : a[1] + dy * (k + 1) / count;
      // 半步交错让新增、删去的三角形相互抵消，不把整条斜边挪向一侧。
      basis.push([(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], [x1, y1]);
    }
  }
  const exact = separateRoomTouches(cleanRoomRing(basis), Math.min(0.25, maxDeviation / 4));
  const acceptable = candidate => {
    if (candidate.length < 4 || Math.sign(shoelace(candidate)) !== Math.sign(shoelace(original))) return false;
    const delta = Math.abs(Math.abs(shoelace(candidate)) - area) / area;
    if (delta > maxAreaLoss + 1e-12 || !simpleRoomRing(candidate)) return false;
    return roomBoundaryWithin(candidate, source, maxDeviation) && roomBoundaryWithin(source, candidate, maxDeviation);
  };
  // 窄房间或密集凹角不能为了少几个点而塌缩；依次收紧合并带宽。
  for (const tolerance of [maxDeviation, maxDeviation / 2, 0]) {
    const candidate = mergeRoomAxisRuns(exact, tolerance);
    if (acceptable(candidate)) {
      return {ring: candidate, applied: true, areaDelta: Math.abs(Math.abs(shoelace(candidate)) - area) / area};
    }
  }
  return fallback();
}

function cleanRoomRing(ring, collinear = true) {
  const points = [];
  for (const p of ring) {
    const last = points.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push(p.slice());
  }
  if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
  if (!collinear) return points;
  let changed = true;
  while (changed && points.length > 2) {
    changed = false;
    for (let i = points.length - 1; i >= 0; i--) {
      const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
      const forward = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) >= 0;
      if (forward && ((a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]))) {
        points.splice(i, 1);
        changed = true;
      }
    }
    if (!changed) {
      for (let i = points.length - 1; i >= 0; i--) {
        const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
        const collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
        if (collinear && Math.min(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])) <= 1) {
          points.splice(i, 1);
          changed = true;
        }
      }
    }
  }
  return points;
}

function separateRoomTouches(ring, distance) {
  const affected = new Set();
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], c = ring[(i + 2) % ring.length];
    if ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0) {
      affected.add(i);
      affected.add((i + 1) % ring.length);
    }
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const p = ring[j], q = ring[(j + 1) % ring.length];
      if (Math.max(Math.min(a[0], b[0]), Math.min(p[0], q[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(p[0], q[0])) &&
          Math.max(Math.min(a[1], b[1]), Math.min(p[1], q[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(p[1], q[1]))) {
        affected.add(i);
        affected.add(j);
      }
    }
  }
  if (affected.size === 0 || distance === 0) return ring;
  const direction = Math.sign(shoelace(ring));
  const normals = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.hypot(dx, dy), amount = affected.has(i) ? direction * distance : 0;
    return [dy / length * amount, -dx / length * amount];
  });
  const result = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], previous = (i + ring.length - 1) % ring.length;
    const p = ring[previous], q = ring[(i + 1) % ring.length];
    const before = normals[previous], after = normals[i];
    if ((p[0] === a[0]) !== (a[0] === q[0])) {
      result.push([a[0] + (p[0] === a[0] ? before[0] : after[0]), a[1] + (p[1] === a[1] ? before[1] : after[1])]);
    } else {
      // 像素中心轮廓会沿单像素细枝原路返回；只分开重合边，不能整段删掉细枝来冒充贴墙。
      result.push([a[0] + before[0], a[1] + before[1]], [a[0] + after[0], a[1] + after[1]]);
    }
  }
  return cleanRoomRing(result);
}

function mergeRoomAxisRuns(ring, tolerance) {
  if (ring.length < 4) return ring.map(p => p.slice());
  const nodes = ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return {p: p.slice(), bounds: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]};
  });
  nodes.forEach((n, i) => {
    n.next = nodes[(i + 1) % nodes.length];
    n.prev = nodes[(i + nodes.length - 1) % nodes.length];
  });
  let head = nodes[0], node = head, count = nodes.length, unchanged = 0;
  while (count > 4 && unchanged < count) {
    const a = node, b = a.next, c = b.next, d = c.next;
    const horizontal = a.p[1] === b.p[1];
    const axis = horizontal ? 0 : 1, cross = 1 - axis;
    const sameAxis = c.p[cross] === d.p[cross];
    const sameDirection = (b.p[axis] - a.p[axis]) * (d.p[axis] - c.p[axis]) > 0;
    const bounds = [Math.min(a.bounds[0], b.bounds[0], c.bounds[0]), Math.min(a.bounds[1], b.bounds[1], c.bounds[1]),
      Math.max(a.bounds[2], b.bounds[2], c.bounds[2]), Math.max(a.bounds[3], b.bounds[3], c.bounds[3])];
    const low = bounds[cross + 2] - tolerance, high = bounds[cross] + tolerance;
    if (sameAxis && sameDirection && low <= high) {
      const lenA = Math.abs(b.p[axis] - a.p[axis]), lenC = Math.abs(d.p[axis] - c.p[axis]);
      // 优先保留较长的实际墙线，只让端点沿相邻垂线滑动，不向全局网格吸附。
      const preferred = lenA >= lenC ? a.p[cross] : c.p[cross];
      const value = Math.max(low, Math.min(high, preferred));
      const prev = a.prev.p[cross], next = d.next.p[cross];
      const turnsBack = (a.p[cross] - prev) * (value - prev) < 0 || (next - d.p[cross]) * (next - value) < 0;
      if (!turnsBack) {
        a.p[cross] = value;
        d.p[cross] = value;
        a.bounds = bounds;
        a.next = d;
        d.prev = a;
        if (head === b || head === c) head = a;
        count -= 2;
        unchanged = 0;
        node = a.prev;
        continue;
      }
    }
    unchanged++;
    node = node.next;
  }
  const result = [];
  node = head;
  do {
    result.push(node.p);
    node = node.next;
  } while (node !== head);
  return cleanRoomRing(result);
}

// 线段与胶囊（原边加容差圆盘）的交集是参数区间；覆盖整段才算贴墙，不能只抽查几个点。
function roomBoundaryWithin(ring, target, tolerance) {
  const slack = 1e-9;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
    if (length2 === 0) continue;
    const intervals = [];
    for (let j = 0; j < target.length; j++) {
      const c = target[j], d = target[(j + 1) % target.length];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - tolerance || Math.min(a[0], b[0]) > Math.max(c[0], d[0]) + tolerance ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - tolerance || Math.min(a[1], b[1]) > Math.max(c[1], d[1]) + tolerance) continue;
      for (const p of [c, d]) {
        const ox = a[0] - p[0], oy = a[1] - p[1];
        const dot = ox * dx + oy * dy;
        const disc = dot * dot - length2 * (ox * ox + oy * oy - tolerance * tolerance);
        if (disc >= -slack) {
          const root = Math.sqrt(Math.max(0, disc));
          intervals.push([Math.max(0, (-dot - root) / length2), Math.min(1, (-dot + root) / length2)]);
        }
      }
      const ux = d[0] - c[0], uy = d[1] - c[1], span2 = ux * ux + uy * uy;
      if (span2 === 0) continue;
      let lo = 0, hi = 1;
      const clip = (origin, slope, min, max) => {
        if (Math.abs(slope) < 1e-12) return origin >= min - slack && origin <= max + slack;
        const t0 = (min - origin) / slope, t1 = (max - origin) / slope;
        lo = Math.max(lo, Math.min(t0, t1));
        hi = Math.min(hi, Math.max(t0, t1));
        return lo <= hi + slack;
      };
      const ox = a[0] - c[0], oy = a[1] - c[1], limit = tolerance * Math.sqrt(span2);
      if (clip(ox * ux + oy * uy, dx * ux + dy * uy, 0, span2) &&
          clip(ox * uy - oy * ux, dx * uy - dy * ux, -limit, limit)) intervals.push([lo, hi]);
    }
    intervals.sort((p, q) => p[0] - q[0]);
    let covered = 0;
    for (const [lo, hi] of intervals) {
      if (hi < lo - slack || hi < covered) continue;
      if (lo > covered + slack) break;
      covered = Math.max(covered, hi);
    }
    if (covered < 1 - slack) return false;
  }
  return true;
}

function simpleRoomRing(ring) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (a[0] !== b[0] && a[1] !== b[1]) return false;
    const next = ring[(i + 2) % ring.length];
    if ((b[0] - a[0]) * (next[0] - b[0]) + (b[1] - a[1]) * (next[1] - b[1]) < 0) return false;
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const c = ring[j], d = ring[(j + 1) % ring.length];
      if (Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) &&
          Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]))) return false;
    }
  }
  return true;
}


/** 鞋帶公式（像素座標，回傳有符號面積）。 */
export function shoelace(points) {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

// Layout search optimizer: heuristic candidate generation + transparent scoring.
//
// Relationship to the existing pieces (see docs/layout-search-optimizer.md):
// - public/circulation-domain.js planCirculation stays the raw route
//   checker (full corridor width to the furniture front).
// - public/layout-optimization.js validateCandidate stays the hard gate
//   and chooseOptimization stays the final arbiter. This module is a
//   local candidate *generator* whose output shape matches
//   chooseOptimization, feeding the same /api/layout/optimize flow.
//
// Access口径 (calibrated on the real 東湖/南沙 layouts, plan-test-v2):
// scoring asks whether a person can reach and use each destination piece
// — beside a bed, behind a dining chair to pull it out, close in front
// of storage, or to a sofa seat with its coffee table in reach band —
// via a full-width corridor plus a short final approach. The raw
// planCirculation result is still reported in metrics; nothing here
// redefines what the circulation checker itself says. The口径 itself
// lives in layout-optimization.js so search and arbitration share it.
//
// Invalid starts: imported layouts are often slightly illegal (chairs
// tucked past the footprint model, a corner outside the room polygon).
// Scoring therefore penalises violations by graded amount (overlap
// depth / out-of-room distance) instead of a flat veto, a deterministic
// repair pass seeds the search near the feasible region, and annealing
// may travel through invalid layouts. The returned layout must still
// pass validateCandidate exactly.

import {CATALOG, itemBounds, furnitureFront, clearanceMetrics, rotationToward} from './domain.js';
import {MOBILITY_PROFILES, roomPolygon, polygonBounds, pointInPolygon, polygonDistance, itemInPolygon, itemCorners, itemPolygonDistance, rayPolygonDistance, pointClearance, isCircle, circleRadius, isTvScreen} from './circulation-domain.js';
import {FIXED_TYPES, routeTargets, validateCandidate, assessLayout, assessRoutes, layoutViolations, layoutViolationsDetailed, layoutDiagnostics, improvementReason, noImprovementMessage, seatAccessRoute, seatFocus, companionsOf, accessPointsFor, doorZonesFor, edgeGap} from './layout-optimization.js';

// Access口径 lives in layout-optimization.js so search scoring and
// chooseOptimization arbitration share it; re-exported for existing callers.
export {seatAccessRoute, companionsOf};

// Every weight carries its basis: 法規 (cited rule), 經驗 (design convention
// already used elsewhere in the repo), or 校準 (checked against the real
// 東湖御苑/南沙碧桂园 layouts in dataset v1.1; see the benchmark doc).
// Weights are plain numbers so callers can override any subset.
export const SCORE_WEIGHTS = {
  // Per effectively-reachable furniture front. 經驗: reachability dominates
  // every soft term below, mirroring chooseOptimization's gained*1000.
  reachable: 100,
  // Extra for the user-selected target. 經驗.
  targetReachable: 60,
  // Partial credit when a piece is reachable only through a corridor at
  // 75% / 50% of the profile width: a slope toward opening the corridor,
  // never counted as reachable. 經驗.
  accessNear: 35,
  accessFar: 15,
  // Per metre / per turn of the target route. 經驗.
  routeLength: -6,
  routeTurn: -4,
  // Shortfall of the widest clear band below the profile width, per metre.
  // 法規 for wheelchair (1.05 m, 《設計手冊》 via MOBILITY_PROFILES);
  // 經驗 for standard/senior widths.
  walkwayShortfall: -60,
  // Shortfall of the largest clear square below the turning target, per m.
  // 法規 1.5 m turning circle for wheelchair; soft target otherwise.
  turningShortfall: -25,
  // Furniture intruding into / crowding the door clear zone, per metre of
  // missing margin beyond the hard zone validateCandidate enforces. 經驗.
  doorMargin: -20,
  // Seat facing its focus (table/desk), per unit of facing cosine. 經驗.
  facing: 8,
  // Sofa facing a tv_screen and the screen facing back, per unit of the
  // mean facing cosine (only when a tv_screen is present). 經驗.
  tvFacing: 6,
  // Wall-adjacency bonus for pieces that belong against a wall, decaying
  // with distance. 校準: high-confidence real rooms put sofa/bed/wardrobe/
  // cabinet backs on walls almost without exception.
  wallAdjacency: 6,
  // Sofa-table edge gap outside the 0.30-0.45 m reach band, per metre.
  // 經驗 (repo CLEARANCE_RULES sofaToTable 0.3-0.4, widened to 0.45 for
  // deeper seats) + 校準 against the two real living rooms.
  sofaTableGap: -30,
  // Desk-chair / dining chair gap outside its band, per m. The band runs
  // from tucked under the table (-0.30 m, the footprint tuck model in
  // layout-optimization) to pulled out (+0.45 m). 經驗 + 真實數據校準.
  chairGap: -12,
  // Bed side clearance below 0.6 m, per metre short. 經驗
  // (CLEARANCE_RULES bedSide).
  bedSide: -25,
  // Storage front clearance below 0.6 m, per metre short. 經驗.
  storageFront: -15,
  // Movement from the original layout, per metre (plus rotation below).
  // 經驗: prefer the least disruptive good layout, as chooseOptimization.
  movement: -3,
  // Trust region: per-item movement beyond the soft cap (default 1.2 m,
  // see scoreLayout options.trustRegion) is penalised quadratically, so
  // winning one more reachable front (+100) can still justify a ~2-3 m
  // move, but rearranging the whole room to farm soft points cannot.
  // 經驗 (plan-test: -3/m alone let the search move pieces 15 m in total).
  // In searchLayout this term only ranks the final best layout; annealing
  // acceptance uses the unpenalised score so exploration is not blocked.
  movementExcess: -20, // per m^2 beyond the soft cap
  // Total-movement trust region: per-item caps alone let a search move
  // every piece ~1 m (12 m total in a real room). Beyond a soft total
  // budget (scaled by movable count, see scoreLayout) the excess is
  // penalised quadratically. Ranking-only, like movementExcess.
  totalMovementExcess: -8, // per m^2 beyond the soft total budget
  rotationChange: -0.04, // per degree
  // Hard-invalid layout: a flat base (any invalid layout ranks below any
  // valid one) plus graded terms per violation and per metre of violation
  // amount (overlap depth / out-of-room distance), so search has a slope
  // out of an illegal imported start instead of a flat veto. The final
  // returned layout must still pass validateCandidate exactly.
  invalid: -1000,
  invalidPerViolation: -40,
  invalidPerMeter: -500,
};

export const SCORE_BASIS = {
  reachable: '經驗：可達性優先於所有軟性項，與 chooseOptimization 的 gained 權重一致',
  targetReachable: '經驗：使用者選定的目的家具額外加權',
  accessNear: '經驗：75% 通道寬可達的部分分，給開通走道梯度（不計可達）',
  accessFar: '經驗：50% 通道寬可達的部分分（不計可達）',
  routeLength: '經驗：路線越短越好',
  routeTurn: '經驗：轉向越少越好（適老/輪椅尤其）',
  walkwayShortfall: '法規（輪椅 1.05m《設計手冊》）/ 經驗（日常 0.7m、適老 0.9m）',
  turningShortfall: '法規（輪椅迴旋 1.5m《設計手冊》）；非輪椅檔為軟性目標',
  doorMargin: '經驗：門前淨空在硬性區之外再留餘量',
  facing: '經驗：座位朝向使用焦點（桌/書桌）',
  tvFacing: '經驗：沙發朝向電視屏且屏面朝向沙發（僅在有 tv_screen 時計分）',
  wallAdjacency: '真實數據校準：東湖/南沙高置信房間中沙發/床/衣櫃/櫃體幾乎都靠牆',
  sofaTableGap: '經驗（CLEARANCE_RULES 0.3–0.4m，放寬至 0.45m）+ 真實數據校準',
  chairGap: '經驗+校準：椅子塞入桌下（-0.30m）至拉出（+0.45m）為正常帶，帶外扣分',
  bedSide: '經驗（CLEARANCE_RULES bedSide 0.6m）',
  storageFront: '經驗：櫃門開啟與取物淨空 0.6m',
  movement: '經驗：同等品質下少搬動',
  movementExcess: '經驗：單件搬動信任域，超出軟上限（預設 1.2m）平方懲罰，避免為刷分大搬',
  totalMovementExcess: '經驗：總搬動信任域，超出軟總量（按可動件數縮放）平方懲罰，避免整房重擺',
  rotationChange: '經驗：同等品質下少轉向',
  invalid: '硬約束：不合法布局整體低於合法布局（最終輸出仍須通過 validateCandidate）',
  invalidPerViolation: '經驗：每處違規的固定罰分，鼓勵逐處修復',
  invalidPerMeter: '經驗：按重疊深度/出界距離連續罰分，給不合法起點修復梯度',
};

const SEAT_TYPES = new Set(['sofa', 'chair']);
const COMPANION_TYPES = new Set(['table', 'dining']);
const WALL_TYPES = new Set(['sofa', 'bed', 'wardrobe', 'cabinet', 'bookshelf', 'desk', 'fridge']);
const STORAGE_TYPES = new Set(['wardrobe', 'cabinet', 'bookshelf']);

const clamp01 = v => Math.max(0, Math.min(1, v));

// Distance from footprint to the nearest wall. Polygon rooms measure to the
// nearest polygon edge (including re-entrant notch walls); rectangle rooms
// keep the exact previous formula.
function wallDistance(item, room, poly) {
  if (poly) return itemPolygonDistance(item, poly);
  const b = isCircle(item)
    ? {w: circleRadius(item) * 2, d: circleRadius(item) * 2}
    : itemBounds(item);
  return Math.min(
    item.x - b.w / 2 + room.width / 2,
    room.width / 2 - (item.x + b.w / 2),
    item.z - b.d / 2 + room.depth / 2,
    room.depth / 2 - (item.z + b.d / 2),
  );
}

// Door clear zones depend only on the room and profile; cache them so
// scoring thousands of neighbours does not rebuild them per evaluation.
const doorZoneCache = new WeakMap();
function doorZones(project, config) {
  let byProfile = doorZoneCache.get(project.room);
  if (!byProfile) { byProfile = new Map(); doorZoneCache.set(project.room, byProfile); }
  const key = config.profile || 'senior';
  if (!byProfile.has(key)) byProfile.set(key, doorZonesFor(project, config));
  return byProfile.get(key);
}

// Polygon clearance sample points (inside points + wall distance) depend
// only on the room; cache them likewise. Per evaluation only the
// furniture clearance at those points is recomputed, bbox-rejected and
// capped at the turning target, since larger clearances change nothing.
const sampleCache = new WeakMap();
function polygonSamples(poly) {
  let samples = sampleCache.get(poly);
  if (samples) return samples;
  const bounds = polygonBounds(poly);
  samples = [];
  for (let x = bounds.minX + .125; x < bounds.maxX; x += .25)
    for (let z = bounds.minZ + .125; z < bounds.maxZ; z += .25) {
      const p = [x, z];
      if (pointInPolygon(p, poly)) samples.push({p, wall: polygonDistance(p, poly)});
    }
  // Widest-clearance samples first so maxClear saturates early and the
  // remaining samples skip on their wall distance alone.
  samples.sort((a, b) => b.wall - a.wall);
  sampleCache.set(poly, samples);
  return samples;
}

// Score a layout. Higher is better. `reference` (original items) enables the
// movement penalty; without it movement terms are zero, which is how real
// layouts are scored for calibration.
export function scoreLayout(project, config, {weights = {}, reference = null, trustRegion = {}} = {}) {
  const softCap = trustRegion.softCap ?? 1.2;
  const w = {...SCORE_WEIGHTS, ...weights};
  const items = project.items;
  const components = {};
  const add = (key, value) => { components[key] = (components[key] || 0) + value; };

  // Reachability with access口径, assessed for every target on one shared
  // planner (one grid/BFS per layout, not one planCirculation per piece);
  // raw results kept in metrics.
  const targets = routeTargets(items, config.targetId);
  const routes = assessRoutes(project, config, targets);
  const reachable = routes.filter(r => r.effective.ok).map(r => r.id);
  const rawReachable = routes.filter(r => r.raw.ok).map(r => r.id);
  add('reachable', reachable.length * w.reachable);
  for (const route of routes) {
    if (route.effective.ok) continue;
    if (route.bottleneck >= .75) add('accessNear', w.accessNear);
    else if (route.bottleneck >= .5) add('accessFar', w.accessFar);
  }
  const targetRoute = routes.find(r => r.id === config.targetId);
  if (targetRoute?.effective.ok) {
    add('targetReachable', w.targetReachable);
    add('routeLength', targetRoute.effective.length * w.routeLength);
    add('routeTurn', (targetRoute.effective.turns || 0) * w.routeTurn);
  }

  // Clearance bands. clearanceMetrics is rectangle-based; for polygon
  // rooms cap it by a coarse sampled estimate inside the polygon so a
  // notch is not counted as walkable/turning space (approximation: grid
  // step 0.25 m, clearance = min(wall distance, furniture clearance)).
  const profile = MOBILITY_PROFILES[config.profile] || MOBILITY_PROFILES.senior;
  const poly = roomPolygon(project.room);
  let {run, square} = clearanceMetrics(items, project.room);
  if (poly) {
    const obstacles = items.filter(i => i.type !== 'rug')
      .map(i => { const b = isCircle(i)
        ? {w: circleRadius(i) * 2, d: circleRadius(i) * 2} : itemBounds(i); return {i,
        minX: i.x - b.w / 2, maxX: i.x + b.w / 2,
        minZ: i.z - b.d / 2, maxZ: i.z + b.d / 2}; });
    let maxClear = 0;
    for (const {p, wall} of polygonSamples(poly)) {
      if (wall <= maxClear) continue;
      let clear = wall;
      for (const o of obstacles) {
        if (p[0] < o.minX - clear || p[0] > o.maxX + clear
          || p[1] < o.minZ - clear || p[1] > o.maxZ + clear) continue;
        clear = Math.min(clear, pointClearance(p, o.i));
        if (clear <= maxClear) break;
      }
      if (clear > maxClear) {
        maxClear = clear;
        if (maxClear >= .76) break; // turning target met; more changes nothing
      }
    }
    run = Math.min(run, Math.round(2 * maxClear * 100) / 100);
    square = Math.min(square, Math.round(2 * maxClear / Math.SQRT2 * 100) / 100);
  }
  add('walkwayShortfall', Math.max(0, profile.width - run) * w.walkwayShortfall);
  const turningTarget = config.profile === 'wheelchair' ? 1.5 : 1.2;
  add('turningShortfall', Math.max(0, turningTarget - square) * w.turningShortfall);

  // Door margin beyond the hard zone.
  for (const zone of doorZones(project, config)) {
    const nearest = Math.min(...items.filter(i => i.type !== 'rug').map(i => edgeGap(i, zone)), Infinity);
    if (Number.isFinite(nearest)) add('doorMargin', Math.max(0, 0.3 - nearest) * w.doorMargin);
  }

  // Facing, wall adjacency, spacing bands.
  for (const item of items) {
    // A tv_screen belongs against a wall whatever carrier type it has.
    if (WALL_TYPES.has(item.type) || isTvScreen(item)) {
      add('wallAdjacency', w.wallAdjacency * clamp01(1 - Math.max(0, wallDistance(item, project.room, poly)) / 0.6));
    }
    if (SEAT_TYPES.has(item.type)) {
      // Sofas only score facing/gap against a table actually in front of
      // them; an open-plan dining table metres away is not its companion.
      const focus = item.type === 'sofa'
        ? companionsOf(item, items)[0]
        : seatFocus(item, items);
      if (focus) {
        const f = furnitureFront(item.rotation || 0);
        const dx = focus.x - item.x, dz = focus.z - item.z;
        const dist = Math.hypot(dx, dz) || 1;
        add('facing', ((f.x * dx + f.z * dz) / dist) * w.facing);
        if (item.type === 'sofa' && COMPANION_TYPES.has(focus.type)) {
          const gap = edgeGap(item, focus);
          const outside = gap < 0.3 ? 0.3 - gap : gap > 0.45 ? gap - 0.45 : 0;
          add('sofaTableGap', outside * w.sofaTableGap);
        }
        if (item.type === 'chair') {
          const gap = edgeGap(item, focus);
          const outside = gap < -0.3 ? -0.3 - gap : gap > 0.45 ? gap - 0.45 : 0;
          add('chairGap', outside * w.chairGap);
        }
      }
    }
    if (item.type === 'sofa') {
      // Screen orientation: sofa facing the tv_screen and the screen
      // face turned toward the sofa. Half weight each so a screen
      // rotated to the wall scores badly even if the sofa faces its
      // position. No tv_screen in the layout: term absent, old scores
      // unchanged.
      const tv = items.filter(i => isTvScreen(i))
        .sort((a, b) => Math.hypot(a.x - item.x, a.z - item.z)
          - Math.hypot(b.x - item.x, b.z - item.z))[0];
      if (tv && Math.hypot(tv.x - item.x, tv.z - item.z) < 6) {
        const f = furnitureFront(item.rotation || 0);
        const tf = furnitureFront(tv.rotation || 0);
        const dx = tv.x - item.x, dz = tv.z - item.z;
        const dist = Math.hypot(dx, dz) || 1;
        const cosSeat = (f.x * dx + f.z * dz) / dist;
        const cosScreen = -(tf.x * dx + tf.z * dz) / dist;
        add('tvFacing', w.tvFacing * (cosSeat + cosScreen) / 2);
      }
    }
    if (item.type === 'bed') {
      let side;
      if (poly) {
        // Ray from each bed-side midpoint outward to the nearest wall.
        const f = furnitureFront(item.rotation || 0);
        const right = {x: f.z, z: -f.x};
        side = Math.max(...[1, -1].map(sign => {
          const p = [item.x + sign * right.x * item.w / 2, item.z + sign * right.z * item.w / 2];
          const dist = rayPolygonDistance(p, [sign * right.x, sign * right.z], poly);
          return Number.isFinite(dist) ? dist : 0;
        }));
      } else {
        const b = itemBounds(item);
        side = Math.max(
          item.x - b.w / 2 + project.room.width / 2,
          project.room.width / 2 - (item.x + b.w / 2),
        );
      }
      add('bedSide', Math.max(0, 0.6 - side) * w.bedSide);
    }
    if (STORAGE_TYPES.has(item.type)) {
      const f = furnitureFront(item.rotation || 0);
      const front = {x: item.x + f.x * (item.d / 2 + 0.3), z: item.z + f.z * (item.d / 2 + 0.3)};
      const blocked = items.some(i => i.id !== item.id && i.type !== 'rug'
        && (isCircle(i)
          ? Math.hypot(front.x - i.x, front.z - i.z) < circleRadius(i)
          : Math.abs(front.x - i.x) < itemBounds(i).w / 2 && Math.abs(front.z - i.z) < itemBounds(i).d / 2));
      const toWall = poly
        ? Math.min(0.3, (() => { const dist = rayPolygonDistance([front.x, front.z], [f.x, f.z], poly); return Number.isFinite(dist) ? dist : 0; })())
        : Math.min(
          project.room.width / 2 - Math.abs(front.x),
          project.room.depth / 2 - Math.abs(front.z),
        );
      add('storageFront', Math.max(0, 0.3 - toWall) * w.storageFront + (blocked ? w.storageFront * 0.3 : 0));
    }
  }

  // Movement from the reference layout.
  if (reference) {
    const byId = new Map(reference.map(i => [i.id, i]));
    let totalMoved = 0, movableCount = 0;
    for (const item of items) {
      const old = byId.get(item.id);
      if (!old) continue;
      if (!old.locked && !FIXED_TYPES.has(old.type) && old.type !== 'rug') movableCount++;
      const moved = Math.hypot(item.x - old.x, item.z - old.z);
      totalMoved += moved;
      add('movement', moved * w.movement);
      const excess = Math.max(0, moved - softCap);
      if (excess) add('movementExcess', excess * excess * w.movementExcess);
      let rot = Math.abs(((item.rotation - old.rotation) % 360 + 360) % 360);
      if (rot > 180) rot = 360 - rot;
      add('rotationChange', rot * w.rotationChange);
    }
    const totalBudget = trustRegion.totalSoftCap ?? Math.max(1.5, 0.35 * movableCount);
    const totalExcess = Math.max(0, totalMoved - totalBudget);
    if (totalExcess) add('totalMovementExcess', totalExcess * totalExcess * w.totalMovementExcess);
  }

  // Hard validity as a graded scoring term: flat base plus per-violation
  // and per-metre amounts, so an illegal imported layout has a repair
  // slope. layoutViolations is the same definition validateCandidate
  // enforces as a hard gate on final output. It compares against the
  // *original* layout (locked pieces, seat-facing history), so pass the
  // reference when we have it.
  const {violations, tolerated} = layoutViolationsDetailed(project, items, config, reference || items);
  const valid = violations.length === 0;
  const invalidReason = valid ? null : violations[0].message;
  if (!valid) {
    add('invalid', w.invalid
      + violations.length * w.invalidPerViolation
      + violations.reduce((sum, v) => sum + v.amount, 0) * w.invalidPerMeter);
  }

  const score = Object.values(components).reduce((a, b) => a + b, 0);
  return {
    score,
    components,
    valid,
    invalidReason,
    // Added fields: graded violations + tolerated import offsets behind
    // `valid`, so callers can tell a broken import from a good layout.
    violationDetails: violations.map(v => ({kind: v.kind, ids: v.ids,
      amount: Math.round(v.amount * 1000) / 1000,
      ...(v.depth != null ? {depth: Math.round(v.depth * 1000) / 1000} : {}),
      message: v.message})),
    tolerated,
    metrics: {
      reachable: reachable.length,
      rawReachable: rawReachable.length,
      total: targets.length,
      reachableIds: reachable,
      target: targetRoute ? {
        ok: targetRoute.effective.ok,
        rawOk: targetRoute.raw.ok,
        adjusted: targetRoute.adjusted,
        length: targetRoute.effective.length || 0,
        turns: targetRoute.effective.turns || 0,
      } : null,
      run,
      square,
      violations: violations.length,
    },
  };
}

// Deterministic RNG so a seed fully reproduces a search (when the iteration
// cap, not the wall clock, is what stops it).
export function seededRng(seed = 1) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const movable = item => !item.locked && !FIXED_TYPES.has(item.type) && item.type !== 'rug';

function placementsOf(items) {
  return items.map(({id, x, z, rotation}) => ({id, x, z, rotation}));
}

function clampToRoom(item, room, poly, anchor) {
  const b = isCircle(item)
    ? {w: circleRadius(item) * 2, d: circleRadius(item) * 2}
    : itemBounds(item);
  const clampAxis = (v, lo, hi) => lo > hi ? 0 : Math.max(lo, Math.min(hi, v));
  const clamped = {
    ...item,
    x: clampAxis(item.x, -room.width / 2 + b.w / 2, room.width / 2 - b.w / 2),
    z: clampAxis(item.z, -room.depth / 2 + b.d / 2, room.depth / 2 - b.d / 2),
  };
  if (!poly || itemInPolygon(clamped, poly)) return clamped;
  // Polygon room: pull back toward the pre-move position (anchor) until
  // the footprint fits inside. If the anchor itself was outside (invalid
  // original), keep the bbox-clamped position and let validation reject.
  const anchorItem = {...clamped, x: anchor.x, z: anchor.z};
  if (!itemInPolygon(anchorItem, poly)) return clamped;
  let lo = 0, hi = 1;
  for (let n = 0; n < 24; n++) {
    const mid = (lo + hi) / 2;
    const trial = {...clamped,
      x: anchor.x + (clamped.x - anchor.x) * mid,
      z: anchor.z + (clamped.z - anchor.z) * mid};
    if (itemInPolygon(trial, poly)) lo = mid; else hi = mid;
  }
  return {...clamped,
    x: anchor.x + (clamped.x - anchor.x) * lo,
    z: anchor.z + (clamped.z - anchor.z) * lo};
}

// One neighbour move. Scale shrinks with temperature so late moves polish.
function neighbour(items, room, rng, temperature, poly) {
  const candidates = items.map((item, index) => movable(item) ? index : -1).filter(i => i >= 0);
  if (!candidates.length) return items;
  // Decor pieces move rarely: shifting a plant across the room to win a
  // route point is not a design improvement a user would accept.
  const weightOf = i => ['plant', 'lamp', 'stool'].includes(items[i].type) || isTvScreen(items[i]) ? 0.35 : 1;
  let pick = rng() * candidates.reduce((sum, i) => sum + weightOf(i), 0);
  let index = candidates[candidates.length - 1];
  for (const i of candidates) { pick -= weightOf(i); if (pick <= 0) { index = i; break; } }
  const anchor = items[index];
  const item = {...anchor};
  const roll = rng();
  const scale = 0.08 + temperature * 0.9;
  if (roll < 0.55) {
    // Gaussian-ish shift (sum of uniforms).
    item.x += (rng() + rng() + rng() - 1.5) * scale;
    item.z += (rng() + rng() + rng() - 1.5) * scale;
  } else if (roll < 0.72) {
    if (poly) {
      // Snap toward a random polygon edge (notch walls included): centre
      // on a random point of the edge, offset inward by the footprint's
      // support radius along the edge normal.
      const edge = Math.floor(rng() * poly.length);
      const a = poly[edge], b = poly[(edge + 1) % poly.length];
      const ex = b[0] - a[0], ez = b[1] - a[1], len = Math.hypot(ex, ez) || 1;
      let nx = -ez / len, nz = ex / len;
      const t = rng();
      const px = a[0] + ex * t, pz = a[1] + ez * t;
      if (!pointInPolygon([px + nx * .05, pz + nz * .05], poly)) { nx = -nx; nz = -nz; }
      const support = isCircle(item) ? circleRadius(item)
        : Math.abs(nx) * itemBounds(item).w / 2 + Math.abs(nz) * itemBounds(item).d / 2;
      item.x = px + nx * support + (rng() - 0.5) * scale;
      item.z = pz + nz * support + (rng() - 0.5) * scale;
    } else {
      // Snap toward a random wall, keeping the along-wall coordinate.
      const b = isCircle(item)
        ? {w: circleRadius(item) * 2, d: circleRadius(item) * 2}
        : itemBounds(item);
      const wall = Math.floor(rng() * 4);
      if (wall === 0) item.z = -room.depth / 2 + b.d / 2;
      else if (wall === 1) item.z = room.depth / 2 - b.d / 2;
      else if (wall === 2) item.x = -room.width / 2 + b.w / 2;
      else item.x = room.width / 2 - b.w / 2;
      item.x += (rng() - 0.5) * scale;
      item.z += (rng() - 0.5) * scale;
    }
  } else if (roll < 0.9) {
    const steps = [-90, -45, -15, 15, 45, 90];
    item.rotation = ((item.rotation + steps[Math.floor(rng() * steps.length)]) % 360 + 360) % 360;
  } else {
    // Align to the nearest right angle (most real layouts are orthogonal).
    item.rotation = Math.round(item.rotation / 90) * 90 % 360;
    item.x += (rng() - 0.5) * scale * 0.5;
    item.z += (rng() - 0.5) * scale * 0.5;
  }
  const next = items.slice();
  next[index] = clampToRoom(item, room, poly, anchor);
  return next;
}

// Targeted corridor-clearing move: pick an unreachable destination, look
// at the straight line from the entry to its access point, and shift the
// movable piece blocking that line sideways. Random neighbours rarely
// coordinate the one move that opens a corridor (plan-test-v2 donghu:
// moving the corner cabinet ~1 m opens the west living area, most seeds
// never tried it); scoring still decides whether the move helps.
function corridorMove(project, items, config, unreachableIds, rng, poly) {
  const target = items.find(i => i.id === unreachableIds[Math.floor(rng() * unreachableIds.length)]);
  if (!target) return null;
  const access = accessPointsFor(target, config.profile)[0];
  if (!access) return null;
  const {width: w, depth: d} = project.room;
  const entry = config.entry || 'bottom', offset = config.offset ?? .5;
  const start = entry === 'bottom' ? [(offset - .5) * w, d / 2]
    : entry === 'top' ? [(offset - .5) * w, -d / 2]
    : entry === 'left' ? [-w / 2, (offset - .5) * d]
    : [w / 2, (offset - .5) * d];
  const goal = access.point;
  const dx = goal[0] - start[0], dz = goal[1] - start[1];
  const len2 = dx * dx + dz * dz || 1;
  let blocker = null, blockerDist = Infinity, blockerSide = 1;
  for (const item of items) {
    if (item.id === target.id || !movable(item)) continue;
    const t = Math.max(0, Math.min(1, ((item.x - start[0]) * dx + (item.z - start[1]) * dz) / len2));
    const px = start[0] + dx * t, pz = start[1] + dz * t;
    const dist = Math.hypot(item.x - px, item.z - pz);
    const reach = (isCircle(item) ? circleRadius(item) : Math.hypot(item.w, item.d) / 2) + .45;
    if (dist < reach && dist < blockerDist) {
      blocker = item;
      blockerDist = dist;
      blockerSide = (item.x - px) * -dz + (item.z - pz) * dx >= 0 ? 1 : -1;
    }
  }
  if (!blocker) return null;
  const len = Math.sqrt(len2);
  const shift = .25 + rng() * .5;
  const moved = clampToRoom({...blocker,
    x: blocker.x + (-dz / len) * blockerSide * shift,
    z: blocker.z + (dx / len) * blockerSide * shift},
    project.room, poly, blocker);
  return items.map(i => i.id === blocker.id ? moved : i);
}

// --- Deterministic repair of an invalid start -------------------------------
// Minimal, directed fixes for each violation kind (pull a chair out along
// the overlap axis, move an out-of-room piece back inside, rotate a
// wall-facing cabinet). Each step tries the candidate fixes for the worst
// violations and applies the one that most reduces graded violation
// penalty plus a small movement cost from the original layout, so repair
// stays as close to the designer's layout as possible. It is a seed for
// the search, not a result by itself: the repaired layout is scored and
// ranked like any other candidate, movement penalty included.
function violationObjective(project, items, config, reference) {
  const violations = layoutViolations(project, items, config, reference);
  const penalty = violations.reduce((sum, v) => sum + 40 + 500 * v.amount, 0);
  const byId = new Map(reference.map(i => [i.id, i]));
  let movement = 0;
  for (const item of items) {
    const old = byId.get(item.id);
    if (!old) continue;
    movement += Math.hypot(item.x - old.x, item.z - old.z);
    let rot = Math.abs(((item.rotation - old.rotation) % 360 + 360) % 360);
    if (rot > 180) rot = 360 - rot;
    movement += rot * 0.002;
  }
  return {violations, objective: penalty + movement * 8};
}

function repairCandidates(project, items, violation, poly) {
  const byId = new Map(items.map(i => [i.id, i]));
  const out = [];
  const replace = (item, patch) => {
    const moved = clampToRoom({...item, ...patch}, project.room, poly, item);
    out.push(items.map(i => i.id === item.id ? moved : i));
  };
  const shift = (item, dx, dz) => replace(item, {x: item.x + dx, z: item.z + dz});
  if (violation.kind === 'overlap' || violation.kind === 'door') {
    const [a, b] = violation.kind === 'door'
      ? [byId.get(violation.ids[0]), violation.zone]
      : violation.ids.map(id => byId.get(id));
    // Prefer moving a chair, then the smaller piece; never locked/fixed.
    const movers = [a, b].filter(i => i && movable(i))
      .sort((x, y) => (x.type === 'chair' ? 0 : 1) - (y.type === 'chair' ? 0 : 1)
        || x.w * x.d - y.w * y.d);
    for (const mover of movers) {
      const other = mover === a ? b : a;
      const [ax, az] = violation.axis || [1, 0];
      const sign = (mover.x - other.x) * ax + (mover.z - other.z) * az >= 0 ? 1 : -1;
      const dist = violation.amount + 0.01;
      shift(mover, ax * sign * dist, az * sign * dist);
      if (mover.type === 'chair') {
        // Pull the chair straight back from its table, the natural fix.
        const f = furnitureFront(mover.rotation || 0);
        shift(mover, -f.x * (violation.amount + 0.05), -f.z * (violation.amount + 0.05));
      }
    }
  } else if (violation.kind === 'bounds') {
    const item = byId.get(violation.ids[0]);
    if (item && movable(item)) {
      if (!poly) {
        replace(item, {}); // clampToRoom alone fixes rectangle bounds
      } else {
        // Move by the farthest-out corner's projection back to the
        // boundary, plus a step toward the polygon centroid.
        const centroid = poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
        const toCentroid = [centroid[0] - item.x, centroid[1] - item.z];
        const len = Math.hypot(...toCentroid) || 1;
        let worst = null, worstDist = -1;
        for (const corner of itemCorners(item)) {
          if (pointInPolygon(corner, poly)) continue;
          const dist = polygonDistance(corner, poly);
          if (dist > worstDist) { worstDist = dist; worst = corner; }
        }
        if (worst) {
          let proj = null, projDist = Infinity;
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length];
            const dx = b[0] - a[0], dz = b[1] - a[1];
            const t = Math.max(0, Math.min(1,
              ((worst[0] - a[0]) * dx + (worst[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
            const p = [a[0] + dx * t, a[1] + dz * t];
            const dist = Math.hypot(p[0] - worst[0], p[1] - worst[1]);
            if (dist < projDist) { projDist = dist; proj = p; }
          }
          shift(item, (proj[0] - worst[0]) * 1.02 + toCentroid[0] / len * 0.02,
            (proj[1] - worst[1]) * 1.02 + toCentroid[1] / len * 0.02);
        }
        const stepIn = Math.min(violation.amount + 0.05, 0.5);
        shift(item, toCentroid[0] / len * stepIn, toCentroid[1] / len * stepIn);
      }
    }
  } else if (violation.kind === 'front') {
    const item = byId.get(violation.ids[0]);
    if (item && movable(item)) {
      replace(item, {rotation: (item.rotation + 180) % 360});
      const f = furnitureFront(item.rotation || 0);
      shift(item, -f.x * (violation.amount + 0.05), -f.z * (violation.amount + 0.05));
      replace(item, {rotation: (item.rotation + 90) % 360});
      replace(item, {rotation: (item.rotation + 270) % 360});
    }
  } else if (violation.kind === 'facing') {
    const item = byId.get(violation.ids[0]);
    const focus = byId.get(violation.ids[1]);
    if (item && focus && movable(item))
      replace(item, {rotation: rotationToward(item, focus)});
  }
  return out;
}

// One repair step. Deterministic (best objective) without rng; with rng,
// picks randomly among the best few improving fixes so annealing does not
// retry the identical rejected move. Returns null when nothing improves.
function repairStep(project, items, config, reference, rng = null) {
  const poly = roomPolygon(project.room);
  const current = violationObjective(project, items, config, reference);
  if (!current.violations.length) return null;
  const worst = [...current.violations].sort((a, b) => b.amount - a.amount).slice(0, 6);
  const options = [];
  for (const violation of worst) {
    for (const candidate of repairCandidates(project, items, violation, poly)) {
      const {objective} = violationObjective(project, candidate, config, reference);
      if (objective < current.objective - 1e-6) options.push({candidate, objective});
    }
  }
  if (!options.length) return null;
  options.sort((a, b) => a.objective - b.objective);
  if (!rng) return options[0].candidate;
  const pool = options.slice(0, Math.min(8, options.length));
  return pool[Math.floor(rng() * pool.length)].candidate;
}

// Repair an invalid layout as far as directed fixes can take it. Exported
// for tests/diagnostics; searchLayout uses it as its seed.
export function repairLayout(project, config, {reference = project.items, maxSteps = 60, deadline = Infinity} = {}) {
  let items = project.items.map(i => ({...i}));
  let steps = 0;
  while (steps < maxSteps && Date.now() < deadline) {
    const next = repairStep(project, items, config, reference);
    if (!next) break;
    items = next;
    steps++;
  }
  const violations = layoutViolations(project, items, config, reference);
  const byId = new Map(reference.map(i => [i.id, i]));
  const moved = items.reduce((sum, i) => {
    const old = byId.get(i.id);
    return sum + (old ? Math.hypot(i.x - old.x, i.z - old.z) : 0);
  }, 0);
  return {items, steps, violations, moved,
    deadlineHit: violations.length > 0 && steps < maxSteps && Date.now() >= deadline};
}

// Per-seed summary. `score`/`reachable` keep their historical meaning
// (the returned after-metrics, i.e. the original's when not improved);
// bestValidScore/bestSeenScore are added so a threshold failure still
// shows how close the search got internally (plan-test-v4: seedResults
// carried zero diagnostic information when the gate failed).
function seedResultOf(result) {
  return {
    seed: result.seed,
    iterations: result.iterationsRequested,
    iterationsRun: result.iterationsRun,
    evaluated: result.evaluated,
    improved: result.improved,
    score: result.after.score,
    reachable: result.after.reachable,
    total: result.after.total,
    truncated: result.truncated,
    bestValidScore: result.diagnostics?.bestValidScore ?? null,
    bestSeenScore: result.diagnostics?.bestSeenScore ?? null,
    reason: result.diagnostics?.reason ?? null,
  };
}

// Search for a better layout. Options:
//   seed        deterministic RNG seed (default 1)
//   seeds       optional seed set: the iteration budget is split evenly
//               across seeds and the best-scoring result wins. Search
//               quality varies a lot by seed on real rooms (plan-test-v3:
//               donghu wheelchair sofa unreachable at seeds 7/11/3, 8/8 at
//               seeds 1/2; more iterations at one seed was worse, because
//               the temperature schedule stretches), so several shorter
//               independent runs beat one long run at the same budget.
//   iterations  THE budget: total scored annealing neighbours across all
//               seeds (default 1500). Results are a deterministic function
//               of (project, config, seed set, iterations, restarts).
//   maxMs       wall-clock SAFETY cap only (default 2500), not the budget:
//               checked before every evaluation with a reserve for the
//               final assessment. If it ever binds, the run stops early
//               and reports truncated:true / deterministic:false with the
//               actual iterationsRun, instead of silently returning a
//               machine-speed-dependent result (plan-test-v3 interface
//               variance: same layout, 4/8 one run and 6/8 the next).
//               Callers should size iterations to finish inside maxMs on
//               expected hardware (see workerSearchBudget).
//   restarts    random-restart kicks from the (repaired) original, per
//               seed (default 3)
//   weights     partial SCORE_WEIGHTS override
//   trustRegion {softCap} per-item soft movement cap in metres (default 1.2)
// Returns the chooseOptimization shape plus score diagnostics, including
// seeds/seedResults and iterationsRequested/iterationsRun/truncated/
// deterministic. When nothing valid beats the original, improved=false
// and the original is preserved. An invalid original made valid counts
// as improvement (same口径 as chooseOptimization arbitration).
export function searchLayout(project, config, options = {}) {
  const seedSet = Array.isArray(options.seeds)
    ? [...new Set(options.seeds.filter(v => Number.isFinite(v)))]
    : [];
  if (seedSet.length <= 1) {
    const result = searchOnce(project, config,
      {...options, seed: seedSet[0] ?? options.seed ?? 1});
    return {...result, seedResults: [seedResultOf(result)]};
  }
  const totalIterations = options.iterations ?? 1500;
  const totalMaxMs = options.maxMs ?? 2500;
  // Before-assessment and deterministic repair are seed-independent;
  // share them across seeds instead of re-paying per seed.
  const sharedCache = {};
  const started = Date.now();
  const results = [];
  seedSet.forEach((seed, index) => {
    // Even split; remainder goes to the earliest seeds. Each seed gets
    // the remaining wall clock as its safety cap, so the set as a whole
    // respects maxMs even on slow hardware (later seeds then report
    // truncated/skipped rather than overrunning).
    const iterations = Math.floor(totalIterations / seedSet.length)
      + (index < totalIterations % seedSet.length ? 1 : 0);
    const remainingMs = totalMaxMs - (Date.now() - started);
    if (remainingMs <= 0) { results.push(null); return; }
    results.push(searchOnce(project, config,
      {...options, seed, seeds: undefined, iterations, maxMs: remainingMs,
        _cache: options._cache || sharedCache}));
  });
  const done = results.filter(Boolean);
  const truncated = done.length < seedSet.length || done.some(r => r.truncated);
  // Best improved result wins; ties keep the earlier seed. With no
  // improvement every seed reports the same before metrics, so the first
  // seed's result stands and the aggregates carry the full cost.
  let winner = done[0];
  for (const result of done)
    if (result.improved && (!winner.improved || result.after.score > winner.after.score))
      winner = result;
  return {
    ...winner,
    evaluated: done.reduce((sum, r) => sum + r.evaluated, 0),
    elapsedMs: Date.now() - started,
    iterationsRequested: totalIterations,
    iterationsRun: done.reduce((sum, r) => sum + r.iterationsRun, 0),
    truncated,
    deterministic: !truncated,
    seeds: seedSet,
    seedResults: seedSet.map((seed, index) => results[index]
      ? seedResultOf(results[index])
      : {seed, skipped: true, truncated: true}),
  };
}

function searchOnce(project, config, options = {}) {
  const {
    seed = 1,
    iterations = 1500,
    maxMs = 2500,
    restarts = 3,
    weights = {},
    trustRegion = {},
  } = options;
  const rng = seededRng(seed);
  const started = Date.now();
  const reference = project.items;
  // Same grid step as assessRoutes arbitration口径.
  const searchConfig = {...config, step: config.step ?? 0.1};
  const poly = roomPolygon(project.room);
  let evalEmaMs = 2, evalCount = 0;
  // Internal best scores, exposed in diagnostics/seedResults even when
  // the hard gate rejects everything (bestValidScore stays null then,
  // which is itself the signal that no legal layout was ever reached).
  let bestSeenScore = -Infinity;
  const evaluate = items => {
    const t = Date.now();
    const result = scoreLayout({...project, items}, searchConfig, {weights, reference, trustRegion});
    if (result.score > bestSeenScore) bestSeenScore = result.score;
    // Skip the first evaluation: it pays one-off room cache builds
    // (polygon grid/samples) that neighbours do not repeat.
    if (++evalCount > 1) evalEmaMs = evalEmaMs * 0.6 + (Date.now() - t) * 0.4;
    return result;
  };
  // maxMs is a safety cap, not the budget (see searchLayout): if it binds
  // anywhere — repair, annealing or polish — the result is flagged
  // truncated/non-deterministic instead of silently depending on machine
  // speed. Temperature is scheduled by step count only.
  let truncated = false;
  let iterationsRun = 0;
  const timeLeft = () => {
    const reserve = Math.min(400, Math.max(25, evalEmaMs * 2 + 15), maxMs * 0.3);
    const ok = Date.now() - started < maxMs - reserve;
    if (!ok) truncated = true;
    return ok;
  };

  // Internal _cache: caller-shared before/repair results for the same
  // project+config (multi-seed wrapper, worker stages). Values are pure
  // functions of the input, so sharing cannot change results, only cost.
  const cache = options._cache || null;
  let before, evaluated = 0;
  if (cache?.before) before = cache.before;
  else {
    before = evaluate(reference);
    evaluated = 1;
    if (cache) cache.before = before;
  }
  if (before.score > bestSeenScore) bestSeenScore = before.score;
  let rejected = before.valid ? 0 : 1;
  let acceptedInvalid = 0;

  // Seed from a deterministically repaired layout when the original is
  // invalid; kicks and annealing then start near the feasible region
  // instead of hoping a random kick lands in it. Movement is still scored
  // from the original, so repair cannot smuggle in a redesign.
  let base = reference, baseResult = before, repair = null;
  if (!before.valid) {
    if (cache?.repair) {
      repair = {...cache.repair, items: cache.repair.items.map(i => ({...i}))};
    } else {
      repair = repairLayout(project, searchConfig,
        {reference, deadline: started + maxMs});
      if (repair.deadlineHit) truncated = true;
      if (cache && !repair.deadlineHit) cache.repair = repair;
    }
    if (repair.steps > 0) {
      base = repair.items;
      if (cache?.baseResult) baseResult = cache.baseResult;
      else {
        baseResult = evaluate(base);
        evaluated++;
        if (cache) cache.baseResult = baseResult;
      }
      if (!baseResult.valid) rejected++;
    }
  }
  let best = null;
  // Same no-loss rule as chooseOptimization arbitration: a returned layout
  // never loses a piece that was reachable in the original, so search
  // cannot trade reachability for validity/soft points and then be
  // vetoed downstream.
  const beforeReachable = new Set(before.metrics.reachableIds);
  const consider = (items, result) => {
    if (!result.valid) return;
    if (![...beforeReachable].every(id => result.metrics.reachableIds.includes(id))) return;
    if (!best || result.score > best.result.score) best = {items, result};
  };
  consider(reference, before);
  if (base !== reference) consider(base, baseResult);

  // Temperature cools by step count within each restart, never by wall
  // clock: a fixed seed set + iteration budget reproduces exactly.
  const restartCount = Math.max(1, restarts);
  const perRestart = Math.max(1, Math.floor(iterations / restartCount));
  // Remainder steps go to the earliest restarts so iterationsRun equals
  // the requested budget exactly when the safety cap does not bind.
  const restartRemainder = Math.max(0, iterations - perRestart * restartCount);
  outer:
  for (let restart = 0; restart < restartCount; restart++) {
    const restartSteps = perRestart + (restart < restartRemainder ? 1 : 0);
    let current = base.map(i => ({...i}));
    let currentResult = baseResult;
    // Kick: perturb a few movable pieces so restarts explore differently.
    if (restart > 0) {
      const kicks = 2 + Math.floor(rng() * 3);
      for (let k = 0; k < kicks; k++) current = neighbour(current, project.room, rng, 1, poly);
      if (!timeLeft()) break outer;
      currentResult = evaluate(current);
      evaluated++;
      if (!currentResult.valid) rejected++;
      consider(current, currentResult);
    }
    for (let step = 0; step < restartSteps; step++) {
      if (!timeLeft()) break outer;
      const temperature = 1 - step / restartSteps;
      // While invalid, directed repair moves give the slope random
      // neighbours lack; graded penalty does the rest.
      let candidate = null;
      if (!currentResult.valid && rng() < 0.35)
        candidate = repairStep(project, current, searchConfig, reference, rng);
      if (!candidate && rng() < 0.18) {
        const unreachable = routeTargets(current, config.targetId)
          .map(i => i.id)
          .filter(id => !currentResult.metrics.reachableIds.includes(id));
        if (unreachable.length)
          candidate = corridorMove(project, current, searchConfig, unreachable, rng, poly);
      }
      if (!candidate) candidate = neighbour(current, project.room, rng, temperature, poly);
      const result = evaluate(candidate);
      evaluated++;
      iterationsRun++;
      if (!result.valid) rejected++;
      consider(candidate, result);
      // Acceptance explores on the score without the trust-region term;
      // `best` above is ranked by the full (penalised) score. Invalid
      // candidates are accepted on the same graded score — travelling
      // through invalid layouts is how a multi-piece fix is reached —
      // but only valid layouts can become the returned best.
      const explore = r => r.score - (r.components.movementExcess || 0) - (r.components.totalMovementExcess || 0);
      const delta = explore(result) - explore(currentResult);
      const accept = delta >= 0 || rng() < Math.exp(delta / (2 + temperature * 18));
      if (accept) {
        current = candidate;
        currentResult = result;
        if (!result.valid) acceptedInvalid++;
      }
    }
  }

  // Polish: greedily revert/shrink each move toward the original layout
  // while validity and the winner's reachable set survive. Annealing
  // finds a good basin; this strips the incidental disruption it picked
  // up on the way, which is what "preserve the designer's layout" means
  // in practice. Bounded by the same wall-clock reserve.
  if (best) {
    const totalMoved = items => items.reduce((sum, item, n) =>
      sum + Math.hypot(item.x - reference[n].x, item.z - reference[n].z), 0);
    for (let pass = 0; pass < 3; pass++) {
      let changedAny = false;
      const order = best.items.map((item, n) => ({n,
        moved: Math.hypot(item.x - reference[n].x, item.z - reference[n].z)}))
        .filter(({moved, n}) => moved > 0.01
          || Math.abs(best.items[n].rotation - reference[n].rotation) > 0.5)
        .sort((a, b) => b.moved - a.moved);
      for (const {n} of order) {
        if (!timeLeft()) break;
        const item = best.items[n], old = reference[n];
        let rotDiff = ((item.rotation - old.rotation) % 360 + 360) % 360;
        if (rotDiff > 180) rotDiff -= 360;
        for (const t of [0, 0.5, 0.25]) {
          if (!timeLeft()) break;
          const candidate = best.items.slice();
          candidate[n] = {...item,
            x: old.x + (item.x - old.x) * t,
            z: old.z + (item.z - old.z) * t,
            rotation: ((old.rotation + rotDiff * t) % 360 + 360) % 360};
          const result = evaluate(candidate);
          evaluated++;
          if (!result.valid) { rejected++; continue; }
          const keepsReachable = best.result.metrics.reachableIds
            .every(id => result.metrics.reachableIds.includes(id));
          const scoreFloor = before.valid
            ? Math.max(before.score + 0.5, best.result.score - 2)
            : best.result.score - 2;
          if (keepsReachable && result.score >= scoreFloor
            && totalMoved(candidate) < totalMoved(best.items) - 0.01) {
            best = {items: candidate, result};
            changedAny = true;
            break;
          }
        }
      }
      if (!changedAny) break;
    }
  }

  const metricsOf = result => ({
    reachable: result.metrics.reachable,
    rawReachable: result.metrics.rawReachable,
    total: result.metrics.total,
    target: result.metrics.target,
    score: Math.round(result.score * 100) / 100,
    valid: result.valid,
    violations: result.metrics.violations,
  });
  const movedSomething = best && best.items.some((item, n) =>
    Math.hypot(item.x - reference[n].x, item.z - reference[n].z) > 0.01
    || Math.abs(item.rotation - reference[n].rotation) > 0.5);
  // Final hard gate: the winner must pass validateCandidate exactly and
  // beat the original's score. Making an invalid original valid normally
  // clears that bar by the invalid base penalty alone; a valid layout
  // that scores worse (e.g. a whole-room rearrangement) is not an
  // improvement worth returning.
  let improved = !!(best && movedSomething
    && best.result.score > before.score + 0.5);
  if (improved) {
    try {
      validateCandidate(project, placementsOf(best.items), config);
    } catch {
      improved = false;
    }
  }
  const elapsedMs = Date.now() - started;
  // Added diagnostics field: why this run stands as it does, with the
  // original layout's violations / tolerated import offsets / locked-out
  // list / fit warnings, so improved:false from broken import geometry
  // is distinguishable from already-optimal (plan-test-v4).
  const beforeDiagnostics = cache?.beforeDiagnostics
    || layoutDiagnostics(project, reference, searchConfig, reference);
  if (cache && !cache.beforeDiagnostics) cache.beforeDiagnostics = beforeDiagnostics;
  const reason = improvementReason({improved, beforeValid: before.valid,
    reachable: before.metrics.reachable, total: before.metrics.total,
    targetOk: before.metrics.target?.ok});
  const diagnostics = {
    reason,
    before: beforeDiagnostics,
    bestValidScore: best ? Math.round(best.result.score * 100) / 100 : null,
    bestValidReachable: best ? best.result.metrics.reachable : null,
    bestSeenScore: Number.isFinite(bestSeenScore)
      ? Math.round(bestSeenScore * 100) / 100 : null,
  };
  if (!improved) {
    return {
      improved: false,
      before: metricsOf(before),
      after: metricsOf(before),
      changes: [],
      rejected,
      acceptedInvalid,
      evaluated,
      elapsedMs,
      seed,
      seeds: [seed],
      iterationsRequested: iterations,
      iterationsRun,
      truncated,
      deterministic: !truncated,
      ...(repair ? {repair: {steps: repair.steps, moved: Math.round(repair.moved * 100) / 100,
        violationsAfter: repair.violations.length}} : {}),
      diagnostics,
      message: noImprovementMessage(reason, beforeDiagnostics),
    };
  }

  const afterFull = assessLayout({...project, items: best.items}, config);
  const changeReason = !before.valid
    ? '修復不合法擺位並改善可達性/動線評分。'
    : '搜尋優化：改善可達性/動線與家具間距評分。';
  const changes = best.items.flatMap((item, n) => {
    const old = reference[n];
    const distance = Math.hypot(item.x - old.x, item.z - old.z);
    return distance > 0.01 || Math.abs(item.rotation - old.rotation) > 0.5
      ? [{
          id: item.id,
          name: item.name || CATALOG[item.type]?.name || item.type,
          distance: Math.round(distance * 100) / 100,
          rotation: item.rotation,
          reason: changeReason,
        }]
      : [];
  });

  return {
    improved: true,
    improvement: !before.valid ? 'validity' : 'reachability',
    placements: placementsOf(best.items),
    before: metricsOf(before),
    after: {...metricsOf(best.result), rawAssess: {
      reachable: afterFull.reachable.length,
      rawReachable: afterFull.rawReachable.length,
      total: afterFull.total,
      target: afterFull.target,
    }},
    changes,
    rejected,
    acceptedInvalid,
    evaluated,
    elapsedMs,
    seed,
    seeds: [seed],
    iterationsRequested: iterations,
    iterationsRun,
    truncated,
    deterministic: !truncated,
    scoreComponents: best.result.components,
    diagnostics,
    ...(repair ? {repair: {steps: repair.steps, moved: Math.round(repair.moved * 100) / 100,
      violationsAfter: repair.violations.length}} : {}),
  };
}

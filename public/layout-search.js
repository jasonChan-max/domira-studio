// Layout search optimizer: heuristic candidate generation + transparent scoring.
//
// Relationship to the existing pieces (see docs/layout-search-optimizer.md):
// - public/circulation-domain.js planCirculation stays the route checker.
// - public/layout-optimization.js validateCandidate stays the hard gate and
//   chooseOptimization stays the final arbiter for AI candidates. This module
//   is a local candidate *generator* whose output shape matches
//   chooseOptimization, so it can feed the same /api/layout/optimize flow
//   later without changing API behaviour now.
//
// Seat-access口径 (the template-living-room problem): planCirculation asks
// for a full corridor-width clear zone in front of the target furniture.
// For a sofa that zone is exactly where the coffee table belongs, so a
// correct sofa+table grouping reads as "unreachable". Scoring therefore
// separates two questions instead of vetoing on one:
//   1. Can a person reach and sit on the seat?  (route to the seat front
//      with the companion table that sits in the reach band removed as an
//      obstacle for that target only)
//   2. Is the table within reach once seated?   (sofa-table edge gap scored
//      against its own ideal band, 0.30-0.45 m)
// The raw planCirculation result is still reported in metrics; nothing here
// redefines what the circulation checker itself says.

import {CATALOG, itemBounds, layoutOpenings, furnitureFront, clearanceMetrics} from './domain.js';
import {MOBILITY_PROFILES, roomPolygon, polygonBounds, pointInPolygon, polygonDistance, itemInPolygon, itemPolygonDistance, rayPolygonDistance, pointClearance} from './circulation-domain.js';
import {FIXED_TYPES, routeTargets, validateCandidate, assessLayout, seatAccessRoute, companionsOf, edgeGap} from './layout-optimization.js';

// Seat-access口径 lives in layout-optimization.js so search scoring and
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
  // Wall-adjacency bonus for pieces that belong against a wall, decaying
  // with distance. 校準: high-confidence real rooms put sofa/bed/wardrobe/
  // cabinet backs on walls almost without exception.
  wallAdjacency: 6,
  // Sofa-table edge gap outside the 0.30-0.45 m reach band, per metre.
  // 經驗 (repo CLEARANCE_RULES sofaToTable 0.3-0.4, widened to 0.45 for
  // deeper seats) + 校準 against the two real living rooms.
  sofaTableGap: -30,
  // Desk-chair / dining chair tucked-or-clear gap outside its band, per m.
  // 經驗.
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
  rotationChange: -0.04, // per degree
  // Hard-invalid layout (overlap / out of bounds / door zone / fixed moved)
  // when scoring standalone; search never accepts these as final.
  invalid: -1000,
};

export const SCORE_BASIS = {
  reachable: '經驗：可達性優先於所有軟性項，與 chooseOptimization 的 gained 權重一致',
  targetReachable: '經驗：使用者選定的目的家具額外加權',
  routeLength: '經驗：路線越短越好',
  routeTurn: '經驗：轉向越少越好（適老/輪椅尤其）',
  walkwayShortfall: '法規（輪椅 1.05m《設計手冊》）/ 經驗（日常 0.7m、適老 0.9m）',
  turningShortfall: '法規（輪椅迴旋 1.5m《設計手冊》）；非輪椅檔為軟性目標',
  doorMargin: '經驗：門前淨空在硬性區之外再留餘量',
  facing: '經驗：座位朝向使用焦點（桌/書桌）',
  wallAdjacency: '真實數據校準：東湖/南沙高置信房間中沙發/床/衣櫃/櫃體幾乎都靠牆',
  sofaTableGap: '經驗（CLEARANCE_RULES 0.3–0.4m，放寬至 0.45m）+ 真實數據校準',
  chairGap: '經驗：椅子與桌邊的推入/拉出距離',
  bedSide: '經驗（CLEARANCE_RULES bedSide 0.6m）',
  storageFront: '經驗：櫃門開啟與取物淨空 0.6m',
  movement: '經驗：同等品質下少搬動',
  movementExcess: '經驗：單件搬動信任域，超出軟上限（預設 1.2m）平方懲罰，避免為刷分大搬',
  rotationChange: '經驗：同等品質下少轉向',
  invalid: '硬約束：validateCandidate 不通過',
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
  const b = itemBounds(item);
  return Math.min(
    item.x - b.w / 2 + room.width / 2,
    room.width / 2 - (item.x + b.w / 2),
    item.z - b.d / 2 + room.depth / 2,
    room.depth / 2 - (item.z + b.d / 2),
  );
}

function doorZones(project, config) {
  const profile = MOBILITY_PROFILES[config.profile] || MOBILITY_PROFILES.senior;
  const poly = roomPolygon(project.room);
  return layoutOpenings(project.room).filter(o => o.kind === 'door').map(o => {
    const horizontal = ['top', 'bottom'].includes(o.edge);
    const length = horizontal ? project.room.width : project.room.depth;
    const reach = Math.max(0.8, profile.width);
    const along = (o.offset + o.width / 2 - 0.5) * length;
    return {
      type: 'door',
      x: horizontal ? along : (o.edge === 'left' ? -1 : 1) * (project.room.width / 2 - reach / 2),
      z: horizontal ? (o.edge === 'top' ? -1 : 1) * (project.room.depth / 2 - reach / 2) : along,
      w: horizontal ? o.width * length : reach,
      d: horizontal ? reach : o.width * length,
      rotation: 0,
    };
  // Same polygon rule as validateCandidate: a zone centred in a notch is
  // not a door opening into this room.
  }).filter(zone => !poly || pointInPolygon([zone.x, zone.z], poly));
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

  // Reachability with seat-access口径; raw results kept in metrics.
  const targets = routeTargets(items, config.targetId);
  const routes = targets.map(i => ({id: i.id, type: i.type, ...seatAccessRoute(project, config, i.id)}));
  const reachable = routes.filter(r => r.effective.ok).map(r => r.id);
  const rawReachable = routes.filter(r => r.raw.ok).map(r => r.id);
  add('reachable', reachable.length * w.reachable);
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
    const bounds = polygonBounds(poly), obstacles = items.filter(i => i.type !== 'rug');
    let maxClear = 0;
    for (let x = bounds.minX + .125; x < bounds.maxX; x += .25)
      for (let z = bounds.minZ + .125; z < bounds.maxZ; z += .25) {
        const p = [x, z];
        if (!pointInPolygon(p, poly)) continue;
        const clear = Math.min(polygonDistance(p, poly),
          ...obstacles.map(i => pointClearance(p, i)), Infinity);
        if (clear > maxClear) maxClear = clear;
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
    if (WALL_TYPES.has(item.type)) {
      add('wallAdjacency', w.wallAdjacency * clamp01(1 - Math.max(0, wallDistance(item, project.room, poly)) / 0.6));
    }
    if (SEAT_TYPES.has(item.type)) {
      // Sofas only score facing/gap against a table actually in front of
      // them; an open-plan dining table metres away is not its companion.
      const focus = item.type === 'sofa'
        ? companionsOf(item, items)[0]
        : items.find(i => i.type === 'desk' && item.type === 'chair')
          || companionsOf(item, items)[0]
          || items.find(i => COMPANION_TYPES.has(i.type));
      // A chair metres from the nearest table is a lounge chair, not a
      // badly-placed dining chair: only score chair spacing up close.
      if (focus && !(item.type === 'chair' && focus.type !== 'desk' && edgeGap(item, focus) > 1.2)) {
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
          const outside = gap < -0.05 ? -0.05 - gap : gap > 0.45 ? gap - 0.45 : 0;
          add('chairGap', outside * w.chairGap);
        }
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
        && Math.abs(front.x - i.x) < itemBounds(i).w / 2 && Math.abs(front.z - i.z) < itemBounds(i).d / 2);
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
    for (const item of items) {
      const old = byId.get(item.id);
      if (!old) continue;
      const moved = Math.hypot(item.x - old.x, item.z - old.z);
      add('movement', moved * w.movement);
      const excess = Math.max(0, moved - softCap);
      if (excess) add('movementExcess', excess * excess * w.movementExcess);
      let rot = Math.abs(((item.rotation - old.rotation) % 360 + 360) % 360);
      if (rot > 180) rot = 360 - rot;
      add('rotationChange', rot * w.rotationChange);
    }
  }

  // Hard validity as a scoring term (search also gates on it separately).
  let valid = true, invalidReason = null;
  try {
    // validateCandidate compares against the *original* layout (locked
    // pieces, seat-facing history), so pass the reference when we have it.
    validateCandidate({...project, items: reference || items},
      items.map(({id, x, z, rotation}) => ({id, x, z, rotation})), config);
  } catch (error) {
    valid = false;
    invalidReason = error.message;
    add('invalid', w.invalid);
  }

  const score = Object.values(components).reduce((a, b) => a + b, 0);
  return {
    score,
    components,
    valid,
    invalidReason,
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
  const b = itemBounds(item);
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
  const weightOf = i => ['plant', 'lamp', 'stool'].includes(items[i].type) ? 0.35 : 1;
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
      const bounds = itemBounds(item);
      const support = Math.abs(nx) * bounds.w / 2 + Math.abs(nz) * bounds.d / 2;
      item.x = px + nx * support + (rng() - 0.5) * scale;
      item.z = pz + nz * support + (rng() - 0.5) * scale;
    } else {
      // Snap toward a random wall, keeping the along-wall coordinate.
      const b = itemBounds(item);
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

// Search for a better layout. Options:
//   seed        deterministic RNG seed (default 1)
//   iterations  hard cap on scored neighbours (default 1500)
//   maxMs       wall-clock budget (default 2500); whichever hits first stops
//   restarts    random-restart kicks from the original layout (default 3)
//   weights     partial SCORE_WEIGHTS override
//   trustRegion {softCap} per-item soft movement cap in metres (default 1.2)
// Returns the chooseOptimization shape plus score diagnostics. When nothing
// valid beats the original, improved=false and the original is preserved.
export function searchLayout(project, config, options = {}) {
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
  // Coarser grid while searching; final metrics use the default step.
  const searchConfig = {...config, step: config.step ?? 0.15};
  const poly = roomPolygon(project.room);
  const evaluate = items => scoreLayout({...project, items}, searchConfig, {weights, reference, trustRegion});

  const before = evaluate(reference);
  let best = before.valid ? {items: reference, result: before} : null;
  let evaluated = 0;
  let rejected = 0;

  const perRestart = Math.max(1, Math.floor(iterations / Math.max(1, restarts)));
  outer:
  for (let restart = 0; restart < Math.max(1, restarts); restart++) {
    let current = reference.map(i => ({...i}));
    // Kick: perturb a few movable pieces so restarts explore differently.
    if (restart > 0) {
      const kicks = 2 + Math.floor(rng() * 3);
      for (let k = 0; k < kicks; k++) current = neighbour(current, project.room, rng, 1, poly);
    }
    let currentResult = evaluate(current);
    evaluated++;
    if (currentResult.valid && (!best || currentResult.score > best.result.score)) {
      best = {items: current, result: currentResult};
    }
    for (let step = 0; step < perRestart; step++) {
      if ((step & 63) === 0 && Date.now() - started > maxMs) break outer;
      const temperature = 1 - step / perRestart;
      const candidate = neighbour(current, project.room, rng, temperature, poly);
      const result = evaluate(candidate);
      evaluated++;
      if (!result.valid) { rejected++; continue; }
      // Acceptance explores on the score without the trust-region term;
      // `best` below is ranked by the full (penalised) score.
      const explore = r => r.score - (r.components.movementExcess || 0);
      const delta = explore(result) - explore(currentResult);
      const accept = delta >= 0 || rng() < Math.exp(delta / (2 + temperature * 18));
      if (accept) {
        current = candidate;
        currentResult = result;
        if (!best || result.score > best.result.score) best = {items: candidate, result};
      }
    }
  }

  const elapsedMs = Date.now() - started;
  const metricsOf = result => ({
    reachable: result.metrics.reachable,
    rawReachable: result.metrics.rawReachable,
    total: result.metrics.total,
    target: result.metrics.target,
    score: Math.round(result.score * 100) / 100,
  });

  // Final check at full fidelity: the winner must pass validateCandidate
  // (scoreLayout already gates on it) and actually beat the original.
  const improved = best && best.items !== reference && best.result.score > before.score + 0.5;
  if (!improved) {
    return {
      improved: false,
      before: metricsOf(before),
      after: metricsOf(before),
      changes: [],
      rejected,
      evaluated,
      elapsedMs,
      seed,
      message: '搜尋未找到通過幾何檢查且評分更好的擺位，已保留原設計。',
    };
  }

  const afterFull = assessLayout({...project, items: best.items}, config);
  const changes = best.items.flatMap((item, n) => {
    const old = reference[n];
    const distance = Math.hypot(item.x - old.x, item.z - old.z);
    return distance > 0.01 || Math.abs(item.rotation - old.rotation) > 0.5
      ? [{
          id: item.id,
          name: item.name || CATALOG[item.type]?.name || item.type,
          distance: Math.round(distance * 100) / 100,
          rotation: item.rotation,
          reason: '搜尋優化：改善可達性/動線與家具間距評分。',
        }]
      : [];
  });

  return {
    improved: true,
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
    evaluated,
    elapsedMs,
    seed,
    scoreComponents: best.result.components,
  };
}

// Build the anonymous guided whole-home demo from a Domira training dataset.
//
// Usage: node tools/build-demo-home.mjs <dataset.json> [projectIndex]
// Output: public/demo-home.js (committed). The dataset itself is NOT copied
// into the repo: only relative geometry, functional room names and furniture
// type/size survive. Project names, source files and absolute drawing
// coordinates are dropped (privacy: public demo is anonymous, 示範全屋).
import {readFileSync, writeFileSync} from 'node:fs';
import {CATALOG} from '../public/domain.js';

const input = process.argv[2];
if (!input) { console.error('usage: node tools/build-demo-home.mjs <dataset.json> [projectIndex]'); process.exit(1); }
const dataset = JSON.parse(readFileSync(input, 'utf8'));
const plans = dataset.projects.map(p => p.plans[0]);
const plan = plans[Number(process.argv[3] ?? plans.indexOf(plans.reduce((a, b) => b.rooms.length > a.rooms.length ? b : a)))];

const round = n => Math.round(n * 1000) / 1000;
const norm360 = n => ((n % 360) + 360) % 360;

// Functional, anonymous room names (Traditional Chinese, matching the site).
const ROOM_META = {
  'room-1': ['庭院', 'balcony'], 'room-2': ['客餐廳', 'living'],
  'room-3': ['過道／洗衣區', 'hall'], 'room-4': ['睡房二', 'bedroom'],
  'room-5': ['兒童房', 'bedroom'], 'room-6': ['主臥衣帽間及浴室', 'bathroom'],
  'room-7': ['主臥套間', 'bedroom'], 'room-8': ['客房', 'bedroom'],
  'room-9': ['廚房', 'kitchen'], 'room-10': ['儲藏／過道', 'hall'],
  'room-11': ['主入口', 'hall'], 'room-12': ['儲藏空間', 'other'],
  'room-13': ['客用浴室', 'bathroom'],
};

// Dataset furniture type -> Studio CATALOG type. Sanitary ware, curtains,
// pillows and unidentified blocks have no Studio model and are omitted from
// the editable layer (counted in the report, never invented).
const TYPE_MAP = {
  sofa: 'sofa', chair: 'chair', lounge_chair: 'chair', armchair: 'chair',
  dining_chair: 'chair', table: 'table', side_table: 'table',
  bedside_table: 'table', dining_table: 'dining', bed: 'bed', desk: 'desk',
  built_in_cabinet: 'wardrobe', plant: 'plant',
};
const ITEM_NAMES = {
  sofa: '沙發', chair: '座椅', table: '茶几／邊几', dining: '餐桌',
  bed: '睡床', desk: '書桌', wardrobe: '固定櫃', cabinet: '收納櫃', plant: '植栽',
};

// Bounds from room union; north up: X = x-cx, Z = -(y-cy).
const xs = plan.rooms.flatMap(r => [r.bbox[0], r.bbox[2]]);
const ys = plan.rooms.flatMap(r => [r.bbox[1], r.bbox[3]]);
const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
const W = round(Math.max(...xs) - Math.min(...xs) + .4);
const D = round(Math.max(...ys) - Math.min(...ys) + .4);
const toHome = ([x, y]) => [round(x - cx), round(-(y - cy))];

function simplify(points, tolerance = .06, cap = 72) {
  if (points.length <= cap) return points;
  const keep = new Set([0, points.length - 1]);
  const walk = (a, b) => {
    let far = -1, farD = tolerance;
    const [ax, ay] = points[a], [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i][0] - ax) * (by - ay) - (points[i][1] - ay) * (bx - ax)) / len;
      if (d > farD) { farD = d; far = i; }
    }
    if (far > 0) { keep.add(far); walk(a, far); walk(far, b); }
  };
  walk(0, points.length - 1);
  let out = points.filter((_, i) => keep.has(i));
  if (out.length > cap) { // deterministic thinning, keeps shape readable
    const step = out.length / cap;
    out = Array.from({length: cap}, (_, i) => out[Math.floor(i * step)]);
  }
  return out;
}

const pointInPolygon = ([x, y], poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const rooms = plan.rooms.map(r => {
  const [name, kind] = ROOM_META[r.id] || ['空間', 'other'];
  const ring = (r.wallFacePolygon?.length >= 3 ? r.wallFacePolygon : r.polygon) || [];
  const ringBBox = ring.length ? [Math.min(...ring.map(q => q[0])), Math.min(...ring.map(q => q[1])),
    Math.max(...ring.map(q => q[0])), Math.max(...ring.map(q => q[1]))] : r.bbox;
  const center = [(ringBBox[0] + ringBBox[2]) / 2, (ringBBox[1] + ringBBox[3]) / 2];
  const polygon = simplify(ring.map(([x, y]) => [round(x - center[0]), round(-(y - center[1]))]));
  return {
    id: r.id, name, kind,
    purpose: kind === 'bedroom' ? 'bedroom' : kind === 'kitchen' ? 'kitchen' : 'living',
    x: round(center[0] - cx), z: round(-(center[1] - cy)),
    width: round(Math.max(.6, ringBBox[2] - ringBBox[0])), depth: round(Math.max(.6, ringBBox[3] - ringBBox[1])),
    height: 2.7, area_sqm: round(r.wallFaceArea_m2 || r.area_m2),
    confidence: r.confidence >= .85 ? 'high' : r.confidence >= .6 ? 'medium' : 'low',
    notes: '示範全屋：輪廓與家具取自真實平面圖提取（匿名），尺寸需實測核對。',
    polygon, openings: [], items: [],
    _bbox: ringBBox, _ring: ring, _center: center,
  };
});
const roomById = new Map(rooms.map(r => [r.id, r]));
const roomByDatasetName = new Map();
for (const r of plan.rooms) {
  if (r.name) roomByDatasetName.set(r.name.replace(/\(推断\)$/, ''), roomById.get(r.id));
  if (r.guessedUse) roomByDatasetName.set(r.guessedUse, roomById.get(r.id));
}
const roomAt = ([x, y]) => rooms.find(r => r._ring.length >= 3 && pointInPolygon([x, y], r._ring))
  || rooms.find(r => x >= r._bbox[0] && x <= r._bbox[2] && y >= r._bbox[1] && y <= r._bbox[3]);

// Openings on room bbox edges (for door-width checks / circulation entry).
function addOpening(room, kind, center, widthM) {
  const [x0, y0, x1, y1] = room._bbox;
  const dists = [
    ['top', Math.abs(center[1] - y1)], ['bottom', Math.abs(center[1] - y0)],
    ['left', Math.abs(center[0] - x0)], ['right', Math.abs(center[0] - x1)],
  ].sort((a, b) => a[1] - b[1]);
  const edge = dists[0][0];
  const horizontal = edge === 'top' || edge === 'bottom';
  const len = horizontal ? room.width : room.depth;
  const along = horizontal ? center[0] - x0 : y1 - center[1]; // z grows south
  const width = Math.min(.95, Math.max(.03, widthM / len));
  const offset = Math.min(1 - width, Math.max(0, (along - widthM / 2) / len));
  if (room.openings.length < 12) room.openings.push({kind, edge, offset: round(offset), width: round(width)});
}

const doors = [], windows = [];
// Dataset angles are math convention (x east, y north); home coords are
// x east, z south, so a direction angle flips sign.
const homeDeg = deg => deg == null ? null : round(norm360(-deg));
for (const d of plan.doors) {
  const [x, z] = toHome(d.center);
  const horizontal = d.orientation === 'horizontal';
  const frame = round(d.frameThickness_m || .18);
  // Every swing leaf survives (double doors included): hinge, leaf radius
  // and closed/open directions drive the plan door symbol + swing arc.
  const leaves = (d.leaves || []).map(leaf => ({
    hinge: toHome(leaf.hinge), radius_m: round(leaf.leafRadius_m),
    closedDeg: homeDeg(leaf.closedDirDeg), openDeg: homeDeg(leaf.openDirDeg),
  }));
  doors.push({
    id: d.id, x, z,
    w: horizontal ? round(d.width_m) : frame, d: horizontal ? frame : round(d.width_m),
    horizontal, width_m: d.width_m, doorType: d.doorType,
    connectsRoomIds: d.connectsRoomIds, confidence: d.confidence,
    ...(leaves.length ? {leaves, double: leaves.length > 1} : {}),
    ...(d.doorType === 'sliding' ? {panelCount: d.panelCount || d.slidingPanelsV14 || 2} : {}),
    ...(d.hinge ? {hinge: toHome(d.hinge)} : {}),
    ...(d.intoDeg != null ? {intoDeg: homeDeg(d.intoDeg)} : {}),
  });
  for (const id of d.connectsRoomIds) if (id && roomById.has(id)) addOpening(roomById.get(id), 'door', d.center, d.width_m);
}
for (const w of plan.windows) {
  if (w.reclassifiedAsDoorIdV15) continue; // door frame in window layer; counted as door
  const [x, z] = toHome(w.center);
  const horizontal = w.orientation === 'horizontal';
  const frame = round(Math.min(w.bbox[2] - w.bbox[0], w.bbox[3] - w.bbox[1]) || .18);
  windows.push({id: w.id, x, z, w: horizontal ? round(w.width_m) : frame, d: horizontal ? frame : round(w.width_m), horizontal, width_m: w.width_m, confidence: w.confidence});
  const room = roomAt(w.center);
  if (room) addOpening(room, 'window', w.center, w.width_m);
}

// Walls: the drawing stores double-line wall faces. Merge collinear runs,
// pair parallel faces into thick wall blocks (real thickness, door/window
// openings cut by the renderer), keep unpaired/diagonal runs as segments,
// and classify exterior / interior / masonry-new. Railings stay half-height.
const rawLines = []; // {axis:'h'|'v', coord, from, to, kind}
const diagonalSegments = [];
const pushSegment = ([a, b], kind) => {
  const [ax, az] = toHome(a), [bx, bz] = toHome(b);
  if (Math.abs(az - bz) < .02 && Math.abs(ax - bx) > .03)
    rawLines.push({axis: 'h', coord: round((az + bz) / 2), from: Math.min(ax, bx), to: Math.max(ax, bx), kind});
  else if (Math.abs(ax - bx) < .02 && Math.abs(az - bz) > .03)
    rawLines.push({axis: 'v', coord: round((ax + bx) / 2), from: Math.min(az, bz), to: Math.max(az, bz), kind});
  else if (Math.hypot(bx - ax, bz - az) > .03)
    diagonalSegments.push({x1: ax, z1: az, x2: bx, z2: bz, thickness: .12, kind});
};
for (const seg of plan.walls) pushSegment(seg, 'wall');
for (const m of plan.masonryWalls || []) if (m.segment) pushSegment(m.segment, 'masonry');

// Merge collinear overlapping/adjacent runs (gap <= 3cm is drawing noise;
// real door/window gaps are wider and stay open, blocks get cut anyway).
function mergeLines(lines) {
  const groups = new Map();
  for (const l of lines) {
    const key = l.axis + ':' + l.kind + ':' + Math.round(l.coord * 100);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  const out = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.from - b.from);
    let cur = {...group[0]};
    for (const l of group.slice(1)) {
      if (l.from <= cur.to + .03) cur.to = Math.max(cur.to, l.to);
      else { out.push(cur); cur = {...l}; }
    }
    out.push(cur);
  }
  return out.filter(l => l.to - l.from > .03);
}

// Exterior test: sample both faces against room polygons (home coords).
const roomRingsHome = rooms.map(r => r.polygon.map(([px, pz]) => [r.x + px, r.z + pz]));
const inAnyRoom = ([x, z]) => roomRingsHome.some(ring => pointInPolygon([x, z], ring));
function classify(axis, coord, from, to, thickness, kind) {
  if (kind === 'masonry') return 'masonry';
  const mid = (from + to) / 2, off = thickness / 2 + .18;
  const a = axis === 'h' ? [mid, coord - off] : [coord - off, mid];
  const b = axis === 'h' ? [mid, coord + off] : [coord + off, mid];
  return inAnyRoom(a) && inAnyRoom(b) ? 'interior' : 'exterior';
}

// Pair parallel faces 8-40cm apart with substantial overlap into blocks;
// leftover tails of the longer face stay as lines for another pairing pass.
function pairFaces(lines) {
  const blocks = [];
  let pool = lines.map(l => ({...l}));
  for (let pass = 0; pass < 4 && pool.length; pass++) {
    const candidates = [];
    for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i], b = pool[j];
      if (a.axis !== b.axis) continue;
      const gap = Math.abs(a.coord - b.coord);
      if (gap < .06 || gap > .45) continue;
      const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
      const overlap = to - from;
      if (overlap < .18 || overlap < .4 * Math.min(a.to - a.from, b.to - b.from)) continue;
      candidates.push({i, j, from, to, overlap, gap});
    }
    if (!candidates.length) break;
    candidates.sort((p, q) => q.overlap - p.overlap);
    const used = new Set(), next = [];
    for (const c of candidates) {
      if (used.has(c.i) || used.has(c.j)) continue;
      used.add(c.i); used.add(c.j);
      const a = pool[c.i], b = pool[c.j];
      const kind = a.kind === 'masonry' || b.kind === 'masonry' ? 'masonry' : 'wall';
      const coord = (a.coord + b.coord) / 2;
      const wallKind = classify(a.axis, coord, c.from, c.to, c.gap, kind);
      blocks.push(a.axis === 'h'
        ? {x0: round(c.from), y0: round(Math.min(a.coord, b.coord)), x1: round(c.to), y1: round(Math.max(a.coord, b.coord)), thickness: round(c.gap), kind: wallKind}
        : {x0: round(Math.min(a.coord, b.coord)), y0: round(c.from), x1: round(Math.max(a.coord, b.coord)), y1: round(c.to), thickness: round(c.gap), kind: wallKind});
      for (const l of [a, b]) {
        if (c.from - l.from > .05) next.push({...l, to: c.from});
        if (l.to - c.to > .05) next.push({...l, from: c.to});
      }
    }
    pool = [...pool.filter((_, i) => !used.has(i)), ...next];
  }
  return {blocks, leftover: pool};
}

// Drop near-duplicate parallel faces (<=5cm apart, mostly overlapping):
// the drawing repeats some faces and pairing them would make sliver walls.
function dedupeFaces(lines) {
  const sorted = [...lines].sort((a, b) => (b.kind === 'masonry') - (a.kind === 'masonry') || (b.to - b.from) - (a.to - a.from));
  const kept = [];
  for (const l of sorted) {
    const dup = kept.some(k => k.axis === l.axis && Math.abs(k.coord - l.coord) <= .05 &&
      Math.min(k.to, l.to) - Math.max(k.from, l.from) > .7 * (l.to - l.from));
    if (!dup) kept.push(l);
  }
  return kept;
}

const mergedLines = dedupeFaces(mergeLines(rawLines));
const {blocks: wallBlocks, leftover} = pairFaces(mergedLines);
const segOut = l => {
  const kind = classify(l.axis, l.coord, l.from, l.to, .12, l.kind);
  const thickness = kind === 'exterior' ? .2 : .12;
  return l.axis === 'h'
    ? {x1: round(l.from), z1: l.coord, x2: round(l.to), z2: l.coord, thickness, kind}
    : {x1: l.coord, z1: round(l.from), x2: l.coord, z2: round(l.to), thickness, kind};
};
const wallSegmentsOut = [
  ...leftover.map(segOut),
  ...diagonalSegments.map(s => ({...s, kind: s.kind === 'masonry' ? 'masonry' : 'exterior'})),
];
// Railings: double-line outline, keep the outer ring only, half height.
const railings = [];
{
  const rings = [...(plan.railings || [])].sort((a, b) => (b.perimeter_m || 0) - (a.perimeter_m || 0));
  const kept = [];
  for (const ring of rings) {
    const segs = (ring.segments || []).map(([a, b]) => {
      const [x1, z1] = toHome(a), [x2, z2] = toHome(b);
      return {x1, z1, x2, z2, height: 1.05};
    });
    const near = kept.some(k => segs.some(s => Math.hypot(s.x1 - k.x1, s.z1 - k.z1) < .1));
    if (!near) { kept.push(...segs); railings.push(...segs); }
  }
}
const diagonalWalls = diagonalSegments.length;

// Furniture: combo parents with split children are replaced by the children.
const childParents = new Set(plan.furniture.filter(f => f.parentId).map(f => f.parentId));
const omitted = {};
let itemSeq = 0;
function addItem(room, type, center, bboxM, frontDeg, rotationDeg, confidence, fixed) {
  const catalog = CATALOG[type];
  let w, d, rotation;
  if (frontDeg != null) {
    // Dataset front: math angle (x east, y north). Domira front vector is
    // (-sin R, cos R) in (x, z=-y): R = -front - 90.
    rotation = norm360(-frontDeg - 90);
    const frontNS = Math.abs(Math.sin(frontDeg * Math.PI / 180)) >= Math.abs(Math.cos(frontDeg * Math.PI / 180));
    d = frontNS ? bboxM[1] : bboxM[0];
    w = frontNS ? bboxM[0] : bboxM[1];
  } else {
    rotation = norm360(-(rotationDeg || 0));
    const turned = Math.abs(Math.sin(rotation * Math.PI / 180)) > .7;
    w = turned ? bboxM[1] : bboxM[0];
    d = turned ? bboxM[0] : bboxM[1];
  }
  w = Math.min(6, Math.max(.15, w)); d = Math.min(6, Math.max(.15, d));
  const item = {
    id: 'demo-' + (++itemSeq), type, name: ITEM_NAMES[type] || catalog.name,
    en: catalog.en, color: catalog.color, category: catalog.category,
    x: round(center[0] - room._center[0]), z: round(-(center[1] - room._center[1])),
    w: round(w), d: round(d), h: catalog.h, rotation: round(rotation),
    confidence, ...(fixed ? {fixed: true, locked: true} : {}),
  };
  // Keep inside the room bbox (validateHome); drop if clearly outside.
  const bw = Math.abs(Math.cos(rotation * Math.PI / 180)) * w + Math.abs(Math.sin(rotation * Math.PI / 180)) * d;
  const bd = Math.abs(Math.sin(rotation * Math.PI / 180)) * w + Math.abs(Math.cos(rotation * Math.PI / 180)) * d;
  if (bw > room.width + .1 || bd > room.depth + .1) { omitted['oversize:' + type] = (omitted['oversize:' + type] || 0) + 1; return; }
  item.x = round(Math.max(-room.width / 2 + bw / 2, Math.min(room.width / 2 - bw / 2, item.x)));
  item.z = round(Math.max(-room.depth / 2 + bd / 2, Math.min(room.depth / 2 - bd / 2, item.z)));
  room.items.push(item);
}

const plantCount = {};
for (const f of plan.furniture) {
  if (Math.min(...f.bbox_m) < .2 && f.type === 'bed') { omitted['thin-part:bed'] = (omitted['thin-part:bed'] || 0) + 1; continue; }
  if (childParents.has(f.id) && f.type.endsWith('combo')) { omitted['combo-parent:' + f.type] = (omitted['combo-parent:' + f.type] || 0) + 1; continue; }
  const type = TYPE_MAP[f.type];
  if (!type) { omitted[f.type] = (omitted[f.type] || 0) + 1; continue; }
  const room = roomByDatasetName.get(f.room) || roomAt(f.center);
  if (!room) { omitted['no-room:' + f.type] = (omitted['no-room:' + f.type] || 0) + 1; continue; }
  if (type === 'plant' && (plantCount[room.id] = (plantCount[room.id] || 0) + 1) > 6) { omitted['plant-over-cap'] = (omitted['plant-over-cap'] || 0) + 1; continue; }
  addItem(room, type, f.center, f.bbox_m, f.frontDeg, f.rotationDeg, f.confidence, !!f.fixed);
}
for (const c of plan.builtInCabinets) {
  const room = roomAt(c.center);
  if (!room) { omitted['no-room:cabinet-scatter'] = (omitted['no-room:cabinet-scatter'] || 0) + 1; continue; }
  addItem(room, 'cabinet', c.center, c.size_m, null, 0, c.confidence, true);
}

for (const r of rooms) { delete r._bbox; delete r._ring; delete r._center; }

const home = {
  format: 'domira.home.v1', width: W, depth: D, height: 2.7,
  source: 'guided-demo', scaleConfirmed: true,
  summary: '示範全屋：由真實平面圖提取的多房間模型（匿名），打開即可看大平面圖、逐房規劃。',
  warnings: ['示範資料：房間輪廓、門窗與家具位置取自圖紙提取，個別低置信空間（如過道／洗衣區未分割）需核對；非施工圖。'],
  rooms, doors, windows,
  walls: {h: [], v: [], blocks: wallBlocks, segments: wallSegmentsOut, railings},
};

const report = {
  rooms: rooms.length,
  items: rooms.reduce((n, r) => n + r.items.length, 0),
  itemsByRoom: Object.fromEntries(rooms.map(r => [r.name, r.items.length])),
  doors: doors.length, windows: windows.length,
  doorLeaves: doors.reduce((n, d) => n + (d.leaves?.length || 0), 0),
  slidingPanels: doors.reduce((n, d) => n + (d.panelCount || 0), 0),
  wallBlocks: wallBlocks.length,
  wallBlocksByKind: Object.fromEntries(['exterior', 'interior', 'masonry'].map(k => [k, wallBlocks.filter(b => b.kind === k).length])),
  wallSegments: wallSegmentsOut.length, railings: railings.length, diagonalWalls,
  omitted,
};

const out = `// GENERATED by tools/build-demo-home.mjs — do not hand-edit.
// Anonymous guided whole-home demo (示範全屋): relative geometry only,
// functional room names, no project/client identifiers or source coordinates.
export const DEMO_HOME_REPORT=${JSON.stringify(report)};
export const DEMO_HOME=${JSON.stringify(home)};
export function demoHomeProject(){
 const home=structuredClone(DEMO_HOME);
 const active=home.rooms.find(r=>r.kind==='living')||home.rooms[0];
 return {schemaVersion:1,id:'guided-demo-home',name:'示範全屋',home,homeView:'whole',
  activeRoomId:active.id,
  room:{width:active.width,depth:active.depth,height:active.height,source:'floorplan-room',units:'m',
   planRoom:{name:active.name,kind:active.kind,openings:active.openings,polygon:active.polygon}},
  items:active.items,style:'warm',purpose:'living',mobility:'senior',
  preferences:['daylight','flow','green'],engine:'local-rules',
  layoutDescription:'示範全屋已載入：先看大平面圖，點房間名稱進入單房編輯，再到「適老與動線」優化擺位。',
  updatedAt:new Date().toISOString()};
}
`;
writeFileSync(new URL('../public/demo-home.js', import.meta.url), out);
console.log(JSON.stringify(report, null, 2));

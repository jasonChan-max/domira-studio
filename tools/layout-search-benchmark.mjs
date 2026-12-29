// Benchmark + calibration for public/layout-search.js.
// Usage: node tools/layout-search-benchmark.mjs [dataset-v1.1.json path]
// Prints Markdown tables: template vs search across room sizes/purposes, and
// real high-confidence rooms (dataset v1.1) vs seeded perturbations of
// themselves. The dataset lives outside the repo; without it only the
// template benchmark runs.
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {generateLayout} from '../public/domain.js';
import {scoreLayout, searchLayout, seededRng} from '../public/layout-search.js';

const fmt = n => Math.round(n * 100) / 100;

console.log('## Template generateLayout vs searchLayout (senior profile, seed 7, 900 iterations)\n');
console.log('| Room | Purpose | Score before→after | Reachable (effective) | Raw reachable | Target route m | Search ms |');
console.log('|---|---|---|---|---|---|---|');
for (const [width, depth] of [[4, 3.5], [5, 4.5], [6, 5]]) {
  for (const purpose of [undefined, 'bedroom', 'work', 'dining']) {
    const room = {width, depth, height: 2.7};
    const items = generateLayout(room, 'warm', 0, {purpose}).items;
    const target = items.find(i => ['sofa', 'bed', 'desk', 'table'].includes(i.type)) || items[0];
    const config = {profile: 'senior', entry: 'bottom', offset: .5, targetId: target.id};
    const started = Date.now();
    const result = searchLayout({room, items}, config, {seed: 7, iterations: 900, maxMs: 30000});
    const ms = Date.now() - started;
    console.log(`| ${width}×${depth} | ${purpose || 'living'} | ${result.before.score}→${result.after.score}${result.improved ? '' : ' (kept)'} | ${result.before.reachable}/${result.before.total}→${result.after.reachable}/${result.after.total} | ${result.before.rawReachable}→${result.after.rawReachable} | ${fmt(result.before.target.length)}→${fmt(result.after.target.length)} | ${ms} |`);
  }
}

// --- Real-room calibration -------------------------------------------------
// Conversion caveats (also stated in docs/layout-search-optimizer.md):
// room bbox is a rectangle approximation of a possibly L-shaped room;
// furniture bbox_m is the world-axis-aligned box, so rotation is set to 0
// and the true front direction is unknown (dataset README: do not infer
// fronts from rotationDeg); entry is assumed bottom-centre. Scores are
// therefore comparative (real vs perturbed under identical assumptions),
// not absolute quality claims.
const TYPE_MAP = {
  sofa: 'sofa', bed: 'bed', bed_combo: 'bed', dining_table_combo: 'dining',
  dining_chair: 'chair', lounge_chair: 'chair', armchair: 'chair', chair: 'chair',
  desk: 'desk', built_in_cabinet: 'wardrobe', corner_display_cabinet: 'cabinet',
  tv: 'cabinet', side_table: 'table', bedside_table: 'table',
  ottoman: 'stool', stool: 'stool', plant: 'plant',
};
const SELECTED = [
  ['东湖御苑', '客餐厅'], ['东湖御苑', '主卧'], ['东湖御苑', '儿子房'],
  ['南沙碧桂园', '客餐厅'], ['南沙碧桂园', '主卧套间'],
  ['南沙碧桂园', '儿童房'], ['南沙碧桂园', '次卧'],
];

function convertRoom(plan, room) {
  const hasCombo = plan.furniture.some(f => f.room === room.name && f.type === 'dining_table_combo');
  const raw = plan.furniture
    .filter(f => f.room === room.name && TYPE_MAP[f.type] && f.confidence >= 0.7)
    // Dining chairs sit inside the combo bbox; keeping both double-counts.
    .filter(f => !(hasCombo && f.type === 'dining_chair'))
    // Side tables inside a bed-combo bbox likewise.
    .filter(f => !(f.type === 'side_table'
      && plan.furniture.some(o => o.room === room.name && o.type === 'bed_combo'
        && Math.abs(o.center[0] - f.center[0]) < o.bbox_m[0] / 2
        && Math.abs(o.center[1] - f.center[1]) < o.bbox_m[1] / 2)));
  // The flood-fill room bbox can be smaller than the furniture extent
  // (L-shaped rooms); expand the rectangle to contain every piece + 0.1 m.
  let [x0, y0, x1, y1] = room.bbox;
  for (const f of raw) {
    x0 = Math.min(x0, f.center[0] - f.bbox_m[0] / 2 - 0.1);
    x1 = Math.max(x1, f.center[0] + f.bbox_m[0] / 2 + 0.1);
    y0 = Math.min(y0, f.center[1] - f.bbox_m[1] / 2 - 0.1);
    y1 = Math.max(y1, f.center[1] + f.bbox_m[1] / 2 + 0.1);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const items = raw.map(f => {
    const item = {
      id: f.id,
      type: TYPE_MAP[f.type],
      name: f.type,
      x: f.center[0] - cx,
      z: -(f.center[1] - cy),
      w: f.bbox_m[0],
      d: f.bbox_m[1],
      h: 1,
      rotation: 0,
      locked: !!f.fixed,
      confidence: f.confidence,
    };
    // True fronts are unknown (dataset README); assume wall pieces and
    // seats face the room centre, swapping w/d at 90/270 so the
    // axis-aligned footprint is preserved.
    if (['sofa', 'bed', 'wardrobe', 'cabinet', 'desk', 'chair'].includes(item.type)) {
      const dx = -item.x, dz = -item.z;
      item.rotation = Math.abs(dz) >= Math.abs(dx) ? (dz >= 0 ? 0 : 180) : (dx >= 0 ? 270 : 90);
      if (item.rotation === 90 || item.rotation === 270) [item.w, item.d] = [item.d, item.w];
    }
    return item;
  });
  // Entry from the plan door nearest this room's bbox perimeter.
  const nearestDoor = plan.doors
    .map(door => {
      const [dx, dy] = door.center;
      const dist = Math.hypot(
        Math.max(x0 - dx, 0, dx - x1), Math.max(y0 - dy, 0, dy - y1));
      return {door, dist};
    })
    .sort((a, b) => a.dist - b.dist)[0]?.door;
  let entry = 'bottom', offset = 0.5;
  if (nearestDoor) {
    const [dx, dy] = nearestDoor.center;
    const edges = [
      ['bottom', Math.abs(dy - y0), (dx - x0) / (x1 - x0)],
      ['top', Math.abs(dy - y1), (dx - x0) / (x1 - x0)],
      ['left', Math.abs(dx - x0), 1 - (dy - y0) / (y1 - y0)],
      ['right', Math.abs(dx - x1), 1 - (dy - y0) / (y1 - y0)],
    ].sort((a, b) => a[1] - b[1]);
    entry = edges[0][0];
    offset = Math.max(0.05, Math.min(0.95, edges[0][2]));
  }
  return {room: {width: x1 - x0, depth: y1 - y0, height: 2.7}, items, entry, offset};
}

function perturb(project, rng) {
  // Shuffle positions among movable pieces and randomise right-angle
  // rotation: destroys wall adjacency, spacing bands and facing while
  // keeping the same furniture inventory and room.
  const movable = project.items.filter(i => !i.locked);
  const spots = movable.map(i => [i.x, i.z]);
  for (let i = spots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  let k = 0;
  return {
    ...project,
    items: project.items.map(i => i.locked ? i : {
      ...i, x: spots[k][0], z: spots[k++][1],
      rotation: [0, 90, 180, 270][Math.floor(rng() * 4)],
    }),
  };
}

const datasetPath = process.argv[2]
  || `${homedir()}/workspace/domira-training-data/dataset-v1.1.json`;
let dataset = null;
try {
  dataset = JSON.parse(await readFile(datasetPath, 'utf8'));
} catch {
  console.log(`\n(dataset not found at ${datasetPath}; skipping real-room calibration)`);
}

if (dataset) {
  console.log('\n## Real rooms vs 20 seeded perturbations (senior, entry from nearest plan door)\n');
  console.log('| Project room | Items | Real score | Perturbed mean | Perturbed max | Real beats | Real reachable |');
  console.log('|---|---|---|---|---|---|---|');
  const wallDistances = [];
  for (const [projectName, roomName] of SELECTED) {
    const project = dataset.projects.find(p => p.name === projectName);
    const plan = project.plans[0];
    const room = plan.rooms.find(r => r.name === roomName);
    const converted = convertRoom(plan, room);
    const target = converted.items.find(i => i.type === 'sofa')
      || converted.items.find(i => i.type === 'bed') || converted.items[0];
    const config = {profile: 'senior', entry: converted.entry, offset: converted.offset, targetId: target.id};
    const real = scoreLayout(converted, config);
    const rng = seededRng(20261229);
    const perturbed = [];
    for (let n = 0; n < 20; n++) perturbed.push(scoreLayout(perturb(converted, rng), config).score);
    const mean = perturbed.reduce((a, b) => a + b, 0) / perturbed.length;
    const beats = perturbed.filter(s => real.score > s).length;
    console.log(`| ${projectName} ${roomName} | ${converted.items.length} | ${fmt(real.score)} | ${fmt(mean)} | ${fmt(Math.max(...perturbed))} | ${beats}/20 | ${real.metrics.reachable}/${real.metrics.total} (raw ${real.metrics.rawReachable}) |`);
    for (const item of converted.items) {
      if (!['sofa', 'bed', 'wardrobe', 'cabinet', 'desk'].includes(item.type)) continue;
      const bw = (item.rotation === 90 || item.rotation === 270) ? item.d : item.w;
      const bd = (item.rotation === 90 || item.rotation === 270) ? item.w : item.d;
      const dist = Math.min(
        item.x - bw / 2 + converted.room.width / 2,
        converted.room.width / 2 - (item.x + bw / 2),
        item.z - bd / 2 + converted.room.depth / 2,
        converted.room.depth / 2 - (item.z + bd / 2),
      );
      wallDistances.push(dist);
    }
  }
  wallDistances.sort((a, b) => a - b);
  const nearWall = wallDistances.filter(d => d <= 0.15).length;
  console.log(`\nWall adjacency in selected real rooms: ${nearWall}/${wallDistances.length} wall-type pieces within 0.15 m of a wall (median ${fmt(wallDistances[Math.floor(wallDistances.length / 2)])} m).`);
}

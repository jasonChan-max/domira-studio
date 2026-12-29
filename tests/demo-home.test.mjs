import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEMO_HOME, DEMO_HOME_REPORT, demoHomeProject} from '../public/demo-home.js';
import {validateHome, homePlanSVG, homeItems} from '../public/home-domain.js';
import {assessLayout} from '../public/layout-optimization.js';

test('guided demo home imports as a valid anonymous whole home', () => {
  const home = validateHome(structuredClone(DEMO_HOME));
  assert.equal(home.rooms.length, 13);
  assert.equal(home.source, 'guided-demo');
  assert.equal(DEMO_HOME_REPORT.items, home.rooms.reduce((n, r) => n + r.items.length, 0));
  assert.ok(DEMO_HOME_REPORT.items >= 50);
  assert.equal(home.doors.length, 11);
  assert.equal(home.windows.length, 7);
  for (const room of home.rooms) assert.ok(room.polygon.length >= 3, room.name + ' polygon');
  const living = home.rooms.find(r => r.kind === 'living');
  assert.ok(living.items.some(i => i.type === 'sofa'));
  assert.ok(home.rooms.some(r => r.name === '主入口'));
  // Privacy: no project/client identifiers or absolute drawing coordinates.
  const raw = readFileSync(new URL('../public/demo-home.js', import.meta.url), 'utf8');
  for (const banned of ['南沙', '碧桂园', '碧桂園', '东湖', '東湖', '.dwg', 'justeasy']) {
    assert.ok(!raw.includes(banned), 'demo data must not contain ' + banned);
  }
});

test('demo project opens on the whole-home plan and renders SVG', () => {
  const project = demoHomeProject();
  assert.equal(project.homeView, 'whole');
  assert.equal(project.name, '示範全屋');
  assert.ok(homeItems(project, true).length >= 50);
  const svg = homePlanSVG(project.home);
  assert.match(svg, /13 個空間/);
  assert.match(svg, /客餐廳/);
});

test('cross-room door graph reaches the main living spaces from the entry', () => {
  const byId = new Map(DEMO_HOME.rooms.map(r => [r.id, r]));
  const adj = new Map(DEMO_HOME.rooms.map(r => [r.id, []]));
  for (const d of DEMO_HOME.doors) {
    const [a, b] = d.connectsRoomIds || [];
    if (a && b && byId.has(a) && byId.has(b)) { adj.get(a).push(b); adj.get(b).push(a); }
  }
  const entry = DEMO_HOME.rooms.find(r => r.name === '主入口');
  const seen = new Set([entry.id]);
  const queue = [entry.id];
  while (queue.length) for (const next of adj.get(queue.shift())) {
    if (!seen.has(next)) { seen.add(next); queue.push(next); }
  }
  // 9 of 13 spaces connect; courtyard/master-suite/storage links were not
  // recorded in extraction and stay honestly unconnected.
  assert.equal(seen.size, 9);
  for (const name of ['客餐廳', '廚房', '兒童房', '客用浴室']) {
    assert.ok([...seen].some(id => byId.get(id).name === name), name + ' reachable');
  }
  const widths = DEMO_HOME.doors.map(d => d.width_m);
  assert.ok(Math.min(...widths) >= .75);
});

test('senior assessment runs per room on the imported geometry', () => {
  const children = DEMO_HOME.rooms.find(r => r.name === '兒童房');
  const door = children.openings.find(o => o.kind === 'door');
  const bed = children.items.find(i => i.type === 'bed');
  const result = assessLayout(
    {room: {width: children.width, depth: children.depth, height: 2.7,
      polygon: children.polygon, planRoom: {openings: children.openings}},
     items: children.items},
    {profile: 'senior', entry: door.edge, offset: door.offset + door.width / 2, targetId: bed.id});
  assert.ok(result.total >= 1);
  assert.equal(result.target.ok, true);
});

test('doors keep swing leaves, sliding panels and plan symbols', async () => {
  const swing = DEMO_HOME.doors.filter(d => d.doorType === 'swing');
  const sliding = DEMO_HOME.doors.filter(d => d.doorType === 'sliding');
  assert.equal(swing.length, 8);
  assert.equal(sliding.length, 3);
  // Every swing leaf: hinge at the opening edge, radius within net width.
  for (const d of swing) {
    assert.ok(d.leaves?.length >= 1, d.id + ' leaves');
    for (const leaf of d.leaves) {
      assert.ok(leaf.radius_m >= .55 && leaf.radius_m <= d.width_m, d.id + ' radius');
      assert.ok(Math.abs(leaf.hinge[0] - d.x) <= d.w / 2 + .15, d.id + ' hinge x');
      assert.ok(Math.abs(leaf.hinge[1] - d.z) <= d.d / 2 + .15, d.id + ' hinge z');
      assert.ok(Number.isFinite(leaf.openDeg) && Number.isFinite(leaf.closedDeg));
    }
  }
  assert.equal(DEMO_HOME.doors.find(d => d.width_m === 1.9).leaves.length, 2, 'double door keeps both leaves');
  assert.deepEqual(sliding.map(d => d.panelCount), [4, 3, 4]);
  const svg = homePlanSVG(DEMO_HOME);
  assert.equal((svg.match(/data-door-arc/g) || []).length, 9);
  assert.equal((svg.match(/data-door-leaf/g) || []).length, 9);
  assert.equal((svg.match(/data-door-panel/g) || []).length, 11);
  assert.match(svg, /推拉門 · 淨寬 3\.2/);
  assert.match(svg, /客餐廳 ↔ 兒童房|兒童房 ↔ 客餐廳/);
  const {buildHomeGeometry} = await import('../public/home-scene.js');
  const group = buildHomeGeometry(structuredClone(DEMO_HOME), false);
  const count = key => { let n = 0; group.traverse(o => { if (o.userData?.[key]) n++; }); return n; };
  assert.equal(count('doorArc'), 9);
  assert.equal(count('slidingPanel'), 11);
  assert.equal(count('railing'), 4);
});

test('walls are thick blocks and segments, classified, with openings cut', async () => {
  const {blocks, segments, railings} = DEMO_HOME.walls;
  assert.ok(blocks.length >= 60 && blocks.length < 340, 'paired blocks replace raw lines');
  assert.ok(segments.length >= 50, 'unpaired/diagonal runs kept, not dropped');
  assert.equal(railings.length, 4);
  for (const kind of ['exterior', 'interior', 'masonry']) {
    assert.ok(blocks.some(b => b.kind === kind) || segments.some(s => s.kind === kind), kind + ' present');
  }
  for (const b of blocks) {
    assert.ok(b.x1 > b.x0 && b.y1 > b.y0);
    assert.ok(b.thickness >= .06 && b.thickness <= .45, 'real wall thickness');
  }
  // No wall block solid fills a door opening centre (plan view).
  const {cutWallBlock} = await import('../public/wall-openings.js');
  for (const d of DEMO_HOME.doors) {
    for (const b of blocks) {
      const solids = cutWallBlock(b, DEMO_HOME.doors, DEMO_HOME.windows, 2.7).solids
        .filter(p => p.kind !== 'lintel');
      for (const p of solids) {
        const inside = d.x > p.x0 + .02 && d.x < p.x1 - .02 && d.z > p.y0 + .02 && d.z < p.y1 - .02;
        assert.ok(!inside, d.id + ' opening blocked by wall');
      }
    }
  }
  const svg = homePlanSVG(DEMO_HOME);
  for (const kind of ['exterior', 'interior', 'masonry', 'railing']) {
    assert.match(svg, new RegExp('data-wall="' + kind + '"'), kind + ' in SVG');
  }
});

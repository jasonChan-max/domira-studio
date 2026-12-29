// plan-test-v4汇合阻塞回归：导入容差（锁定/贴墙件轻微出界）、多边形
// 顶点上限（wallFace 164/138 点）、诊断外露（已最优 vs 坏导入）、
// 拟合自检提示（锁定件出界清单 / 大幅出界）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {roomPolygon, roomPolygonInfo, simplifyPolygon,
  MAX_POLYGON_VERTICES} from '../public/circulation-domain.js';
import {validateCandidate, validateOptimizationInput, chooseOptimization,
  layoutViolations, layoutDiagnostics, IMPORT_BOUNDS_TOLERANCE}
  from '../public/layout-optimization.js';
import {scoreLayout, searchLayout} from '../public/layout-search.js';
import {optimizeLayout} from '../worker/layout-optimizer.js';

const item = (id, type, x, z, w = .7, d = .7, extra = {}) =>
  ({id, type, name: id, x, z, w, d, h: 1, rotation: 0, ...extra});
const placements = items => items.map(({id, x, z, rotation}) => ({id, x, z, rotation}));
const RECT_POLY = [[-3, -3], [3, -3], [3, 3], [-3, 3]];
const polyRoom = () => ({width: 6, depth: 6, height: 2.7, polygon: RECT_POLY});
const config = {profile: 'senior', entry: 'bottom', offset: .5, targetId: 'goal'};

test('locked cabinet 0.08 m past the wall line is tolerated, not invalid', () => {
  // Cabinet back crosses z=-3 by 0.08 m (centre -2.88, depth .4).
  const items = [item('goal', 'chair', 0, 1.5),
    item('cab', 'cabinet', -1.5, -2.88, 1.2, .4, {locked: true})];
  const project = {room: polyRoom(), items};
  assert.deepEqual(layoutViolations(project, items, config), []);
  assert.doesNotThrow(() => validateCandidate(project, placements(items), config));
  const scored = scoreLayout(project, config);
  assert.equal(scored.valid, true);
  assert.equal(scored.tolerated.length, 1);
  assert.equal(scored.tolerated[0].kind, 'bounds');
  assert.ok(Math.abs(scored.tolerated[0].depth - .08) < 1e-9);
  const diag = layoutDiagnostics(project, items, config);
  assert.equal(diag.valid, true);
  assert.deepEqual(diag.lockedOutOfBounds,
    [{id: 'cab', depth: .08, tolerated: true}]);
  assert.equal(diag.fitWarnings[0].code, 'import-offset-tolerated');
  assert.equal(diag.fitWarnings[0].severity, 'info');
});

test('tolerance boundary: exactly 0.10 m passes, 0.101 m stays invalid', () => {
  const at = depth => {
    const items = [item('goal', 'chair', 0, 1.5),
      item('cab', 'cabinet', -1.5, -3 - depth + .2, 1.2, .4, {locked: true})];
    return {room: polyRoom(), items};
  };
  assert.equal(IMPORT_BOUNDS_TOLERANCE, .1);
  assert.equal(layoutViolations(at(.1), at(.1).items, config).length, 0);
  const over = at(.101);
  const violations = layoutViolations(over, over.items, config);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].kind, 'bounds');
  assert.ok(Math.abs(violations[0].depth - .101) < 1e-9);
});

test('locked piece beyond tolerance: invalid, fit error, search says invalid-import', () => {
  const items = [item('goal', 'chair', 0, 1.5),
    item('cab', 'cabinet', -1.5, -3.0, 1.2, .4, {locked: true})]; // 0.20 m out
  const project = {room: polyRoom(), items};
  const diag = layoutDiagnostics(project, items, config);
  assert.equal(diag.valid, false);
  assert.deepEqual(diag.lockedOutOfBounds,
    [{id: 'cab', depth: .2, tolerated: false}]);
  assert.equal(diag.fitWarnings[0].code, 'locked-out-of-bounds');
  assert.equal(diag.fitWarnings[0].severity, 'error');
  const result = searchLayout(project, config,
    {seeds: [7, 11], iterations: 200, maxMs: 20000});
  assert.equal(result.improved, false);
  assert.equal(result.diagnostics.reason, 'invalid-import');
  // No legal layout was ever reached: internal best is null, and the
  // per-seed summaries say so instead of echoing the before score alone.
  assert.equal(result.diagnostics.bestValidScore, null);
  assert.ok(result.seedResults.every(s => s.bestValidScore === null
    && s.reason === 'invalid-import' && Number.isFinite(s.bestSeenScore)));
  assert.match(result.message, /原布局不合法/);
  assert.equal(result.diagnostics.before.violations[0].kind, 'bounds');
  assert.equal(result.diagnostics.before.violations[0].locked, true);
});

test('movable furniture gets no tolerance (repair can nudge it inside)', () => {
  const items = [item('goal', 'sofa', 0, -2.68, 2.1, .8)]; // 0.08 m out, movable
  const project = {room: polyRoom(), items};
  const violations = layoutViolations(project, items, config);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].kind, 'bounds');
  assert.equal(scoreLayout(project, config).valid, false);
  assert.equal(scoreLayout(project, config).tolerated.length, 0);
});

test('tv_screen at its imported wall position: bounds + front crossing tolerated', () => {
  // Screen centre on the wall line, back 0.085 m past z=3, face toward
  // the sofa (-z): the centre->front segment crosses the boundary while
  // the front point is inside — the plan-test-v4 locked-tv pattern.
  const items = [item('goal', 'sofa', 0, 0, 2.1, .8),
    item('tv', 'tv', 0, 3.06, 1.7, .05, {subtype: 'tv_screen', rotation: 180})];
  const project = {room: polyRoom(), items};
  assert.deepEqual(layoutViolations(project, items, config), []);
  const diag = layoutDiagnostics(project, items, config);
  assert.deepEqual(diag.tolerated.map(t => t.kind).sort(), ['bounds', 'front']);
  // The tolerance is anchored to the imported position: moving the same
  // screen to another wall, still 0.085 m out, is a chosen placement and
  // fails the strict bound.
  const moved = placements(items).map(p => p.id === 'tv'
    ? {id: 'tv', x: -3.06, z: 0, rotation: 270} : p);
  assert.throws(() => validateCandidate(project, moved, config), /超出房間邊界/);
});

test('locked piece spanning a concave notch is never tolerated', () => {
  const poly = [[-3, -3], [0, -3], [0, 0], [3, 0], [3, 3], [-3, 3]];
  const items = [item('goal', 'chair', -1.5, 1.9),
    item('cab', 'cabinet', .3, -.3, 2.6, .5, {locked: true, rotation: 45})];
  const project = {room: {width: 6, depth: 6, height: 2.7, polygon: poly}, items};
  const violations = layoutViolations(project, items, config);
  assert.ok(violations.some(v => v.kind === 'bounds' && v.depth === null));
});

test('large movable excursion raises a polygon-fit warning (cut bay lobe)', () => {
  // Bed 0.20 m out: beyond symbol/wall offsets, like the son's-room
  // wallFace that cut the bay-window lobe (bed 0.176 m out, status ok).
  const items = [item('goal', 'bed', -2.3, 0, 1.8, 2, {rotation: 90}),
    item('ward', 'wardrobe', 2.4, -2.6, 1.1, .37, {locked: true, rotation: 180})];
  const project = {room: polyRoom(), items};
  const diag = layoutDiagnostics(project, items, config);
  const warning = diag.fitWarnings.find(w => w.code === 'large-out-of-bounds');
  assert.ok(warning, JSON.stringify(diag.fitWarnings));
  assert.equal(warning.severity, 'warning');
  assert.deepEqual(warning.ids, ['goal']);
});

test('164-vertex wallFace outline is accepted exact, not rejected or simplified', () => {
  const polygon = Array.from({length: 164}, (_, i) => {
    const a = i / 164 * 2 * Math.PI;
    return [5 * Math.cos(a), 2.6 * Math.sin(a)];
  });
  const room = {width: 10, depth: 5.2, height: 2.7, polygon};
  assert.equal(roomPolygon(room).length, 164);
  const info = roomPolygonInfo(room);
  assert.deepEqual(
    {input: info.inputVertices, vertices: info.vertices, simplified: info.simplified},
    {input: 164, vertices: 164, simplified: false});
  const body = {room, items: [item('goal', 'chair', 0, 0)], config};
  assert.doesNotThrow(() => validateOptimizationInput(body));
});

test('dense outline beyond the working cap is DP-simplified with fidelity info', () => {
  const polygon = Array.from({length: 600}, (_, i) => {
    const a = i / 600 * 2 * Math.PI, r = 3 + .4 * Math.sin(a * 7);
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const room = {width: 8, depth: 8, height: 2.7, polygon};
  const info = roomPolygonInfo(room);
  assert.equal(info.inputVertices, 600);
  assert.ok(info.vertices <= MAX_POLYGON_VERTICES, JSON.stringify(info));
  assert.equal(info.simplified, true);
  assert.ok(info.tolerance > 0);
  // Shape fidelity: area preserved within 1% at the chosen tolerance.
  assert.ok(Math.abs(info.area - info.inputArea) / info.inputArea < .01,
    JSON.stringify(info));
  // Diagnostics carry the polygon provenance.
  const project = {room, items: [item('goal', 'chair', 0, 0)]};
  assert.equal(layoutDiagnostics(project, project.items, config).polygon.simplified, true);
});

test('simplifyPolygon drops collinear points and keeps corners', () => {
  const rect = [[-3, -3], [0, -3], [3, -3], [3, 0], [3, 3], [0, 3], [-3, 3], [-3, 0]];
  assert.deepEqual(simplifyPolygon(rect, .01),
    [[-3, -3], [3, -3], [3, 3], [-3, 3]]);
});

test('malformed polygons still rejected: self-intersecting and over input cap', () => {
  assert.throws(() => roomPolygon({width: 6, depth: 6,
    polygon: [[0, 0], [2, 2], [2, 0], [0, 2]]}), /多邊形/);
  const huge = Array.from({length: 1025}, (_, i) => {
    const a = i / 1025 * 2 * Math.PI;
    return [3 * Math.cos(a), 3 * Math.sin(a)];
  });
  assert.throws(() => roomPolygon({width: 8, depth: 8, polygon: huge}), /多邊形/);
});

test('diagnostics distinguish already-optimal from no-improvement-found', () => {
  // Fully reachable single chair: arbitration with no candidates.
  const open = {room: {width: 6, depth: 6, height: 2.7},
    items: [item('goal', 'chair', 0, -1)]};
  const settled = chooseOptimization(open, [], config);
  assert.equal(settled.improved, false);
  assert.equal(settled.diagnostics.reason, 'already-optimal');
  assert.equal(settled.diagnostics.before.valid, true);
  assert.match(settled.message, /已全可達/);
  // Valid start, target sealed behind a locked full-width cabinet and
  // itself locked: nothing can move, entry passage genuinely blocked.
  const sealed = {room: {width: 6, depth: 6, height: 2.7}, items: [
    item('goal', 'chair', 0, -2, .7, .7, {locked: true}),
    item('cab', 'cabinet', 0, 0, 6, .5, {locked: true}),
  ]};
  const stuck = searchLayout(sealed, config,
    {seed: 7, iterations: 100, maxMs: 20000});
  assert.equal(stuck.improved, false);
  assert.equal(stuck.before.valid, true);
  assert.equal(stuck.diagnostics.reason, 'no-improvement-found');
  assert.ok(Number.isFinite(stuck.diagnostics.bestValidScore));
});

test('API: invalid import reports reason + locked-out list, shape only gains fields', async () => {
  const body = {
    room: polyRoom(),
    items: [item('goal', 'chair', 0, 1.5),
      item('cab', 'cabinet', -1.5, -3.0, 1.2, .4, {locked: true})],
    style: 'warm', purpose: 'living', config,
  };
  const result = await optimizeLayout(body, {});
  assert.equal(result.improved, false);
  assert.equal(result.diagnostics.reason, 'invalid-import');
  assert.deepEqual(result.diagnostics.before.lockedOutOfBounds,
    [{id: 'cab', depth: .2, tolerated: false}]);
  assert.equal(result.search.reason, 'invalid-import');
  assert.ok(result.search.seedResults.every(s => s.bestValidScore === null));
  assert.match(result.message, /原布局不合法/);
  // Back-compatible shape: historical fields still present.
  for (const key of ['agent', 'engine', 'search', 'before', 'after', 'changes', 'rejected'])
    assert.ok(key in result, key);
});

test('API: tolerated tv_screen no longer blocks improvement', async () => {
  // Sofa blocked by a movable cabinet; locked tv 0.085 m into the wall
  // used to make every candidate invalid (plan-test-v4 12/12 false).
  const body = {
    room: polyRoom(),
    items: [
      item('goal', 'chair', -1.5, -1.9),
      item('block', 'cabinet', -1.4, .2, 2.8, .5),
      item('tv', 'tv', 3.06, -1.5, 1.7, .05,
        {subtype: 'tv_screen', locked: true, rotation: 90}),
    ],
    style: 'warm', purpose: 'living', config,
  };
  const result = await optimizeLayout(body, {});
  assert.equal(result.improved, true, JSON.stringify(result.diagnostics));
  assert.equal(result.diagnostics.before.valid, true);
  assert.ok(result.diagnostics.before.tolerated.some(t => t.ids[0] === 'tv'));
  assert.deepEqual(result.diagnostics.before.lockedOutOfBounds,
    [{id: 'tv', depth: .085, tolerated: true}]);
});

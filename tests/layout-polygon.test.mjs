import test from 'node:test';
import assert from 'node:assert/strict';
import {planCirculation, pointInPolygon, itemInPolygon, roomPolygon, roomArea} from '../public/circulation-domain.js';
import {validateCandidate, validateOptimizationInput, chooseOptimization, routeTargets, assessLayout} from '../public/layout-optimization.js';
import {scoreLayout, searchLayout} from '../public/layout-search.js';
import {optimizeLayout, workerSearchBudget} from '../worker/layout-optimizer.js';

const item = (id, type, x, z, w = .7, d = .7, extra = {}) =>
  ({id, type, name: id, x, z, w, d, h: 1, rotation: 0, ...extra});
// L-shaped room, 6x6 bounding box, notch removed at top-right (x>0, z<0).
const POLY = [[-3, -3], [0, -3], [0, 0], [3, 0], [3, 3], [-3, 3]];
const lRoom = () => ({width: 6, depth: 6, height: 2.7, polygon: POLY});
const placements = items => items.map(({id, x, z, rotation}) => ({id, x, z, rotation}));
const config = {profile: 'senior', entry: 'bottom', offset: .5, targetId: 'goal'};

test('polygon route goes around the notch and stays inside the polygon', () => {
  const project = {room: lRoom(), items: [item('goal', 'chair', -1.5, -1.9)]};
  const route = planCirculation(project, config);
  assert.equal(route.ok, true);
  for (const p of route.path) assert.ok(pointInPolygon(p, POLY), `path point ${p} inside`);
  for (const p of route.visited) assert.ok(pointInPolygon(p, POLY), `visited ${p} inside`);
  // Same chair in the notch (outside the room): goal point is outside.
  const notch = {room: lRoom(), items: [item('goal', 'chair', 1.5, -1.5)]};
  assert.equal(planCirculation(notch, config).ok, false);
  // Entry offset pointing into the notch slides along the entry edge to a
  // position that actually connects, instead of starting outside the room.
  const slid = planCirculation(project, {...config, entry: 'top', offset: .75});
  assert.equal(slid.ok, true);
  assert.ok(pointInPolygon(slid.startPoint, POLY));
});

test('rectangle behaviour is unchanged, with or without a rectangle polygon', () => {
  const items = [item('goal', 'chair', 0, -1.9), item('block', 'cabinet', 0, 0, 2, .6)];
  const rect = planCirculation({room: {width: 6, depth: 6, height: 2.7}, items}, config);
  const rectPoly = planCirculation(
    {room: {width: 6, depth: 6, height: 2.7, polygon: [[-3, -3], [3, -3], [3, 3], [-3, 3]]}, items},
    config);
  assert.equal(rect.ok, true);
  assert.equal(rectPoly.ok, true);
  assert.ok(Math.abs(rect.length - rectPoly.length) < .05);
  assert.equal(roomPolygon({width: 6, depth: 6}), null);
  assert.equal(roomArea(lRoom()), 27);
});

test('validateCandidate rejects furniture in the notch or spanning it', () => {
  const base = [item('goal', 'chair', -1.5, 1.9)];
  const tryWith = extra => {
    const items = [...base, extra];
    return () => validateCandidate({room: lRoom(), items}, placements(items), config);
  };
  // Fully in the notch.
  assert.throws(tryWith(item('cab', 'cabinet', 1.5, -1.5, 1.2, .4)), /超出房間邊界/);
  // All four corners inside the arms, but the long edge cuts across the notch.
  const spanning = item('cab', 'cabinet', .3, -.3, 2.6, .5, {rotation: 45});
  assert.equal(itemInPolygon(spanning, POLY), false);
  assert.throws(tryWith(spanning), /超出房間邊界/);
  // Flush against the notch wall is fine.
  assert.doesNotThrow(tryWith(item('cab', 'cabinet', -.21, -1.5, 1.2, .4, {rotation: 90})));
});

test('front-facing and door-zone checks adapt to the polygon', () => {
  const base = [item('goal', 'chair', -1.5, 1.9)];
  // Wardrobe facing +x into the notch wall: front point lands in the notch.
  const facing = [...base, item('ward', 'wardrobe', -.5, -1.5, 1.6, .6, {rotation: 270})];
  assert.throws(
    () => validateCandidate({room: lRoom(), items: facing}, placements(facing), config),
    /正面朝向牆壁/);
  // Door zone whose centre is in the notch reserves no floor area, even
  // where the bounding-rect zone overlaps the arm below the notch.
  const doorRoom = {...lRoom(), planRoom: {openings: [{kind: 'door', edge: 'right', offset: .25, width: .3}]}};
  const nearDoor = [item('goal', 'chair', -1.5, -1.9), item('cab', 'cabinet', 2.35, .35, 1.2, .4)];
  assert.doesNotThrow(
    () => validateCandidate({room: doorRoom, items: nearDoor}, placements(nearDoor), config));
});

test('search in an L-shaped room improves the route without leaving the polygon', () => {
  const items = [
    item('goal', 'chair', -1.5, -1.9),
    item('block', 'cabinet', -1.4, .2, 2.8, .5),
    item('stool', 'stool', 2, 2, .42, .42),
    item('fixed', 'wardrobe', -2.3, 2.6, 1.2, .6, {locked: true, rotation: 180}),
  ];
  const project = {room: lRoom(), items, config};
  const result = searchLayout(project, config, {seed: 3, iterations: 900, maxMs: 20000});
  assert.equal(result.improved, true);
  assert.equal(result.before.target.ok, false);
  assert.equal(result.after.target.ok, true);
  // Denominator: chair + cabinet only (stool and locked wardrobe excluded).
  assert.equal(result.before.total, 2);
  for (const p of result.placements) {
    const placed = {...items.find(i => i.id === p.id), ...p};
    assert.ok(itemInPolygon(placed, POLY), `${p.id} inside polygon`);
  }
  validateCandidate(project, result.placements, config);
});

test('reachability denominator excludes companions, stools and fixed cabinets', () => {
  const items = [
    item('sofa', 'sofa', 0, -2, 2.1, .8),
    item('table', 'table', 0, -1.2, 1.25, .7),
    item('stool', 'stool', 1.5, -1.2, .42, .42),
    item('fixed', 'wardrobe', -2.3, 2.6, 1.2, .6, {locked: true, rotation: 180}),
    item('chair', 'chair', 1.8, -2),
  ];
  assert.deepEqual(routeTargets(items, 'sofa').map(i => i.id), ['sofa', 'chair']);
  // The explicit target always counts, even a stool or fixed cabinet.
  assert.ok(routeTargets(items, 'stool').some(i => i.id === 'stool'));
  assert.ok(routeTargets(items, 'fixed').some(i => i.id === 'fixed'));
});

test('wall adjacency measures to polygon edges, including notch walls', () => {
  const items = [item('cab', 'cabinet', -.21, -1.5, 1.2, .4, {rotation: 90})];
  const scored = scoreLayout({room: lRoom(), items}, {...config, targetId: 'cab'});
  // Cabinet back is 0.01 m from the notch wall (x=0), far from bbox walls.
  assert.ok(scored.components.wallAdjacency > 5.5, JSON.stringify(scored.components));
});

test('movement trust region penalises large per-item moves, configurably', () => {
  const room = {width: 8, depth: 6, height: 2.7};
  const reference = [item('goal', 'chair', -2, 0)];
  const moved = [item('goal', 'chair', 1, 0)]; // 3 m move
  const scored = scoreLayout({room, items: moved}, config, {reference});
  assert.ok(scored.components.movementExcess < -60, JSON.stringify(scored.components));
  const relaxed = scoreLayout({room, items: moved}, config,
    {reference, trustRegion: {softCap: 3.5}});
  assert.equal(relaxed.components.movementExcess || 0, 0);
  assert.ok(relaxed.score > scored.score);
});

test('arbitration accepts effective-reachability gains the raw口径 would veto', () => {
  // Sofa target is raw-unreachable before and after (coffee table in its
  // front zone) but seat-access reachable; the candidate frees the chair.
  const room = {width: 6, depth: 6, height: 2.7};
  const items = [
    item('sofa', 'sofa', 0, -2, 2.1, .8),
    item('table', 'table', 0, -1.2, 1.25, .7),
    item('chair', 'chair', 1.8, -2),
    item('cab', 'cabinet', 1.8, -.9, 1.6, .5),
  ];
  const cfg = {...config, targetId: 'sofa'};
  const before = assessLayout({room, items}, cfg);
  assert.equal(before.target.ok, true);
  assert.equal(before.target.rawOk, false);
  const candidate = {placements: items.map(i => i.id === 'cab'
    ? {id: i.id, x: -2.2, z: 1.4, rotation: 0}
    : {id: i.id, x: i.x, z: i.z, rotation: 0})};
  const result = chooseOptimization({room, items}, [candidate], cfg);
  assert.equal(result.improved, true);
  assert.equal(result.before.reachable, 2);
  assert.equal(result.after.reachable, 3);
  // Dual-口径 reporting: raw counts ride along, shape only gained fields.
  assert.equal(result.before.rawReachable, 1);
  assert.equal(result.after.rawReachable, 2);
  assert.equal(result.after.target.rawOk, false);
});

test('malformed polygons are rejected at input validation', () => {
  const body = polygon => ({
    room: {width: 6, depth: 6, height: 2.7, polygon},
    items: [item('goal', 'chair', 0, 0)],
    config,
  });
  assert.throws(() => validateOptimizationInput(body([[0, 0], [1, 1]])), /多邊形/);
  assert.throws(() => validateOptimizationInput(body([[0, 0], [2, 2], [2, 0], [0, 2]])), /多邊形/);
  assert.throws(() => validateOptimizationInput(body('nope')), /多邊形/);
  assert.doesNotThrow(() => validateOptimizationInput(body(POLY)));
});

test('worker search budget adapts to furniture count and room area, with caps', () => {
  const small = workerSearchBudget({room: {width: 4, depth: 3.5, height: 2.7}, items: Array(2)});
  const bigger = workerSearchBudget({room: {width: 6, depth: 6, height: 2.7}, items: Array(6)});
  const huge = workerSearchBudget({room: {width: 20, depth: 8, height: 2.7}, items: Array(24)});
  assert.ok(bigger.iterations > small.iterations);
  assert.ok(bigger.maxMs > small.maxMs);
  // Deterministic口径: iterations are the budget (sized by evaluation
  // cost to finish inside maxMs), maxMs is only the safety cap.
  assert.equal(huge.maxMs, 4500);
  assert.ok(huge.iterations >= 500 && huge.iterations <= 3600);
  assert.deepEqual(huge.seeds, [7, 11, 1, 2, 3]);
  // Polygon rooms budget by polygon area, not the bounding rectangle.
  const polyBudget = workerSearchBudget({room: lRoom(), items: Array(6)});
  assert.ok(polyBudget.maxMs < bigger.maxMs);
});

test('API optimizes a polygon room and reports the adaptive search', async () => {
  const body = {
    room: lRoom(),
    items: [
      item('goal', 'chair', -1.5, -1.9),
      item('block', 'cabinet', -1.4, .2, 2.8, .5),
      item('stool', 'stool', 2, 2, .42, .42),
      item('fixed', 'wardrobe', -2.3, 2.6, 1.2, .6, {locked: true, rotation: 180}),
    ],
    style: 'warm', purpose: 'living', config,
  };
  const result = await optimizeLayout(body, {});
  assert.equal(result.improved, true);
  assert.equal(result.engine, 'local-search');
  assert.ok(result.search.iterations > 500);
  assert.equal(result.before.total, 2);
  assert.equal(result.after.reachable, 2);
  for (const p of result.placements) {
    const placed = {...body.items.find(i => i.id === p.id), ...p};
    assert.ok(itemInPolygon(placed, POLY), `${p.id} inside polygon`);
  }
});

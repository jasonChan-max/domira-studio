import test from 'node:test';
import assert from 'node:assert/strict';
import {planCirculation, pointClearance, itemInPolygon} from '../public/circulation-domain.js';
import {
  validateCandidate, validateOptimizationInput, routeTargets, overlaps,
  overlapDepth, edgeGap, layoutViolations,
} from '../public/layout-optimization.js';
import {scoreLayout, searchLayout} from '../public/layout-search.js';
import {optimizeLayout, workerSearchBudget, WORKER_SEARCH_SEEDS} from '../worker/layout-optimizer.js';

const item = (id, type, x, z, w = .7, d = .7, extra = {}) =>
  ({id, type, name: id, x, z, w, d, h: 1, rotation: 0, ...extra});
const placements = items => items.map(({id, x, z, rotation}) => ({id, x, z, rotation}));
const room6 = {width: 6, depth: 6, height: 2.7};
const senior = targetId => ({profile: 'senior', entry: 'bottom', offset: .5, targetId});

test('circle footprint: disk geometry, not the square bounding box', () => {
  const round = item('t', 'dining', 0, 0, 1.5, 1.5, {shape: 'circle', diameter_m: 1.5});
  // Diagonal chair tucked to the round edge: the square bbox corners
  // falsely overlapped it (plan-test-v3 residual 6-8 mm violations).
  const diag = item('c', 'chair', .68, .68, .45, .48, {rotation: 135});
  const square = item('t', 'dining', 0, 0, 1.5, 1.5);
  assert.ok(overlapDepth(diag, square).depth > .3, 'square bbox overlap');
  assert.ok(overlapDepth(diag, round).depth < .1, 'disk overlap only');
  assert.equal(overlaps(diag, round), overlapDepth(diag, round).depth > 1e-6);
  // Clearance is radial: a point in the bbox corner is clear of the disk.
  assert.ok(pointClearance([.7, .7], round) > .2);
  assert.equal(pointClearance([.7, 0], round), 0);
  // Edge gap measures to the disk edge: tucked chair reads negative.
  const tucked = item('c2', 'chair', 0, .92, .45, .48, {rotation: 180});
  assert.ok(Math.abs(edgeGap(tucked, round) + .07) < .01, `gap ${edgeGap(tucked, round)}`);
  // Circle-circle.
  const stoolA = item('a', 'stool', 0, 0, .45, .45, {shape: 'circle', diameter_m: .45});
  const stoolB = item('b', 'stool', .4, 0, .45, .45, {shape: 'circle', diameter_m: .45});
  assert.equal(overlaps(stoolA, stoolB), true);
  assert.equal(overlaps(stoolA, {...stoolB, x: .5}), false);
});

test('circle bounds: rotated round table fits by radius, polygon by disk', () => {
  // Diameter 1.5 at 45 degrees: bbox would need 2.12 m, disk needs 1.5 m.
  const round = item('t', 'dining', 2.2, 0, 1.5, 1.5,
    {shape: 'circle', diameter_m: 1.5, rotation: 45});
  const chair = item('c', 'chair', -2, 2, .45, .48);
  const project = {room: room6, items: [round, chair]};
  assert.deepEqual(layoutViolations(project, project.items, senior('c')), []);
  const square = {...round, shape: 'rectangle'};
  assert.ok(layoutViolations({room: room6, items: [square, chair]},
    [square, chair], senior('c')).some(v => v.kind === 'bounds'));
  // Polygon: disk near a notch wall its bbox corners would cross.
  const poly = [[-3, -3], [3, -3], [3, 3], [0, 3], [0, 0], [-3, 0]];
  assert.equal(itemInPolygon(item('t', 'dining', 1.6, 1.6, 1.5, 1.5,
    {shape: 'circle', diameter_m: 1.5}), poly), true);
  assert.equal(itemInPolygon(item('t', 'dining', .6, .6, 1.5, 1.5,
    {shape: 'circle', diameter_m: 1.5}), poly), false);
});

test('route planning uses the disk: goal point in the bbox corner is clear', () => {
  // Cabinet front goal point sits in the round table's bbox corner
  // region: inside the square footprint's corridor clearance, clear of
  // the actual disk. Square table blocks the goal, round table does not.
  const goal = item('goal', 'cabinet', 1.45, 1.45, 1.0, .6, {rotation: 135});
  const round = item('t', 'dining', 0, 0, 1.5, 1.5, {shape: 'circle', diameter_m: 1.5});
  const square = {...round, shape: 'rectangle'};
  const config = {...senior('goal'), step: .1};
  assert.equal(planCirculation({room: room6, items: [goal, round]}, config).ok, true);
  assert.equal(planCirculation({room: room6, items: [goal, square]}, config).ok, false);
});

test('overlapAllowedWith/underTable: deeper tuck exempt, guardrails hold', () => {
  const table = item('t', 'dining', 0, -.5, 1.8, 1, {overlapAllowedWith: ['c']});
  // Chair front 0.35 m under the tabletop: beyond the generic 0.30 m
  // tuck model, legal only with the explicit dataset permission.
  const deep = item('c', 'chair', 0, .1, .45, .9,
    {rotation: 180, overlapAllowedWith: ['t'], underTable: true});
  assert.equal(overlaps(deep, table), false);
  assert.equal(overlapDepth(deep, table).allowed, true);
  const noPermission = {...deep, overlapAllowedWith: [], underTable: false};
  assert.equal(overlaps(noPermission, {...table, overlapAllowedWith: []}), true);
  // One-sided listing still counts (imports may record it on one side).
  assert.equal(overlaps(noPermission, table), false);
  // underTable alone is permission against a table pair.
  assert.equal(overlaps({...deep, overlapAllowedWith: []},
    {...table, overlapAllowedWith: []}), false);
  // Swallowed chair (centre inside the table) is never exempt.
  assert.equal(overlaps({...deep, z: -.3}, table), true);
  // Penetration beyond the cap is never exempt.
  assert.equal(overlaps({...deep, z: 0}, table), true);
  // Sideways chair is not a tuck, permission or not.
  assert.equal(overlaps({...deep, x: 1, z: -.5, rotation: 0}, table), true);
  // Sofa/coffee-table and chair/chair pairs are never exempt.
  const sofa = item('s', 'sofa', 0, 0, 2.1, .8, {overlapAllowedWith: ['ct']});
  const coffee = item('ct', 'table', 0, .5, 1.25, .7, {overlapAllowedWith: ['s']});
  assert.equal(overlaps(sofa, coffee), true);
  const chairB = item('c2', 'chair', .2, .1, .45, .9,
    {rotation: 180, overlapAllowedWith: ['c']});
  assert.equal(overlaps({...deep, overlapAllowedWith: ['c2']}, chairB), true);
  // The exempt layout passes the hard gate end to end.
  const project = {room: room6, items: [table, deep]};
  assert.doesNotThrow(() =>
    validateCandidate(project, placements(project.items), senior('c')));
});

test('tv_screen: out of denominator, screen facing scored and enforced', () => {
  const sofa = item('sofa', 'sofa', 0, 1.5, 2.1, .8, {rotation: 180});
  const tv = item('tv', 'cabinet', 0, -2.6, 1.55, .05,
    {subtype: 'tv_screen', locked: true});
  assert.deepEqual(routeTargets([sofa, tv], 'sofa').map(i => i.id), ['sofa']);
  assert.ok(routeTargets([sofa, tv], 'tv').some(i => i.id === 'tv'));
  // Screen facing the sofa scores above screen rotated to the wall.
  const facing = scoreLayout({room: room6, items: [sofa, tv]}, senior('sofa'));
  const away = scoreLayout({room: room6, items: [sofa, {...tv, rotation: 180}]},
    senior('sofa'));
  assert.ok(facing.components.tvFacing > 0);
  assert.ok(away.components.tvFacing < facing.components.tvFacing);
  assert.ok(facing.score > away.score);
  // No tv_screen: term absent, old scores unchanged.
  const plain = scoreLayout({room: room6, items: [sofa]}, senior('sofa'));
  assert.equal(plain.components.tvFacing, undefined);
  // Screen facing a wall is a hard violation (front = screen face).
  const wallTv = {...tv, z: -2.9, rotation: 180};
  assert.ok(layoutViolations({room: room6, items: [sofa, wallTv]},
    [sofa, wallTv], senior('sofa')).some(v => v.kind === 'front'));
  // Input validation: type tv + subtype accepted, malformed fields rejected.
  const body = items => ({room: room6, items, config: senior('sofa')});
  assert.doesNotThrow(() => validateOptimizationInput(body(
    [sofa, item('tv', 'tv', 0, -2.6, 1.55, .05, {subtype: 'tv_screen', locked: true})])));
  assert.throws(() => validateOptimizationInput(body(
    [sofa, item('x', 'table', 0, 0, 1, 1, {shape: 'hexagon'})])));
  assert.throws(() => validateOptimizationInput(body(
    [sofa, item('x', 'table', 0, 0, 1, 1, {shape: 'circle', diameter_m: -1})])));
  assert.throws(() => validateOptimizationInput(body(
    [sofa, item('x', 'chair', 0, 0, .45, .48, {overlapAllowedWith: 't'})])));
});

const blockedProject = () => ({
  room: {width: 6, depth: 6, height: 2.7},
  items: [item('goal', 'chair', 0, -1.9), item('block', 'cabinet', 0, 0, 2, .6)],
  config: senior('goal'),
});

test('multi-seed search: budget split, best seed wins, deterministic', () => {
  const project = blockedProject();
  const options = {seeds: [7, 11, 1, 3], iterations: 800, maxMs: 120000, restarts: 2};
  const a = searchLayout(project, project.config, options);
  const b = searchLayout(project, project.config, options);
  assert.deepEqual(a.placements, b.placements);
  assert.equal(a.after.score, b.after.score);
  assert.equal(a.truncated, false);
  assert.equal(a.deterministic, true);
  assert.equal(a.iterationsRequested, 800);
  assert.equal(a.iterationsRun, 800);
  assert.deepEqual(a.seeds, [7, 11, 1, 3]);
  assert.equal(a.seedResults.length, 4);
  assert.equal(a.seedResults.reduce((sum, r) => sum + r.iterationsRun, 0), 800);
  // Winner is at least as good as every individual seed at its split.
  for (const seed of options.seeds) {
    const single = searchLayout(project, project.config,
      {seed, iterations: 200, maxMs: 120000, restarts: 2});
    assert.ok(a.after.score >= single.after.score, `seed ${seed}`);
  }
  if (a.improved) validateCandidate(project, a.placements, project.config);
});

test('maxMs is a safety cap: binding cap reports truncated, not silent variance', () => {
  const project = blockedProject();
  const result = searchLayout(project, project.config,
    {seeds: [7, 11, 1, 3], iterations: 100000, maxMs: 200, restarts: 3});
  assert.equal(result.truncated, true);
  assert.equal(result.deterministic, false);
  assert.ok(result.iterationsRun < result.iterationsRequested);
  assert.ok(result.elapsedMs < 3000, `elapsed ${result.elapsedMs}`);
  assert.equal(result.seedResults.length, 4);
});

test('worker budget: fixed seed set, iteration budget from cost model', () => {
  const rect = workerSearchBudget({room: {width: 6, depth: 6, height: 2.7}, items: Array(6)});
  const poly = workerSearchBudget({
    room: {width: 6, depth: 6, height: 2.7,
      polygon: [[-3, -3], [3, -3], [3, 3], [-3, 3]]},
    items: Array(6)});
  assert.deepEqual(rect.seeds, WORKER_SEARCH_SEEDS);
  // Polygon evaluations cost more, so the same maxMs buys fewer iterations.
  assert.ok(poly.iterations < rect.iterations);
  assert.equal(poly.maxMs, rect.maxMs);
  const huge = workerSearchBudget({room: {width: 20, depth: 8, height: 2.7}, items: Array(24)});
  assert.equal(huge.maxMs, 4500);
  assert.ok(huge.iterations >= 500 && huge.iterations <= 3600);
  // Same input, same budget.
  assert.deepEqual(workerSearchBudget({room: {width: 6, depth: 6, height: 2.7}, items: Array(6)}), rect);
});

test('API search diagnostics aggregate both stages and seed set', async () => {
  const body = {
    room: {width: 6, depth: 6, height: 2.7,
      polygon: [[-3, -3], [1, -3], [1, 0], [3, 0], [3, 3], [-3, 3]]},
    items: [
      item('goal', 'chair', -1.5, -1.9),
      item('block', 'cabinet', -1.4, .2, 2.8, .5),
      item('stool', 'stool', 2, 2, .42, .42),
      item('fixed', 'wardrobe', -2.3, 2.6, 1.2, .6, {locked: true, rotation: 180}),
    ],
    style: 'warm', purpose: 'living', config: senior('goal'),
  };
  const result = await optimizeLayout(body, {});
  assert.equal(result.improved, true);
  assert.deepEqual(result.search.seeds, WORKER_SEARCH_SEEDS);
  assert.ok(result.search.iterations > 0);
  assert.ok(result.search.iterationsRun <= result.search.iterations);
  assert.equal(typeof result.search.truncated, 'boolean');
  assert.equal(result.search.deterministic, !result.search.truncated);
  assert.ok(result.search.seedResults.length >= 1);
  assert.equal(
    result.search.seedResults.reduce((sum, r) => sum + (r.evaluated || 0), 0),
    result.search.evaluated);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {planCirculation} from '../public/circulation-domain.js';
import {
  validateCandidate, chooseOptimization, assessLayout, assessRoutes,
  routeTargets, overlaps, layoutViolations,
} from '../public/layout-optimization.js';
import {scoreLayout, searchLayout, repairLayout} from '../public/layout-search.js';

const item = (id, type, x, z, w = .7, d = .7, extra = {}) =>
  ({id, type, name: id, x, z, w, d, h: 1, rotation: 0, ...extra});
const placements = items => items.map(({id, x, z, rotation}) => ({id, x, z, rotation}));
const room6 = {width: 6, depth: 6, height: 2.7};
const senior = targetId => ({profile: 'senior', entry: 'bottom', offset: .5, targetId});

test('corridor margin is the profile radius, not radius plus grid slack', () => {
  // Senior width 0.9: a 1.0 m gap must pass and a 0.85 m gap must fail.
  // The old margin (radius + step*0.72) required 1.116 m and judged a
  // real 1.109 m channel separated (plan-test-v2).
  const withGap = (gap, shift = 0) => ({
    room: room6,
    items: [
      item('goal', 'chair', 0, -1.9),
      item('left', 'cabinet', shift - gap / 2 - 1.25, 0, 2.5, .6),
      item('right', 'cabinet', shift + gap / 2 + 1.25, 0, 2.5, .6),
    ],
  });
  assert.equal(planCirculation(withGap(1.0), senior('goal')).ok, true);
  assert.equal(planCirculation(withGap(1.109, .07), senior('goal')).ok, true);
  assert.equal(planCirculation(withGap(.85), senior('goal')).ok, false);
});

test('chair tuck model: tucked under table is legal, deeper or sideways is not', () => {
  const table = item('dining', 'dining', 0, -.5, 1.8, 1);
  // Chair facing the table, front 0.15 m under the tabletop: normal rest.
  const tucked = item('chair', 'chair', 0, .1, .45, .5, {rotation: 180});
  assert.equal(overlaps(tucked, table), false);
  // 0.35 m under: beyond the tuck depth, still an overlap.
  const swallowed = item('chair', 'chair', 0, -.1, .45, .5, {rotation: 180});
  assert.equal(overlaps(swallowed, table), true);
  // Sideways overlap (chair beside the table, facing along it) is hard.
  const sideways = item('chair', 'chair', 1, -.5, .45, .5, {rotation: 0});
  assert.equal(overlaps(sideways, table), true);
  // Sofa/coffee-table overlap gets no tuck allowance.
  const sofa = item('sofa', 'sofa', 0, 0, 2.1, .8);
  const coffee = item('table', 'table', 0, .5, 1.25, .7);
  assert.equal(overlaps(sofa, coffee), true);
  const project = {room: room6, items: [table, tucked]};
  assert.doesNotThrow(() => validateCandidate(project, placements(project.items), senior('chair')));
});

test('dining table leaves the reachability denominator unless targeted', () => {
  const items = [
    item('dining', 'dining', 0, 0, 1.8, 1),
    item('chair', 'chair', 0, 1, .45, .5, {rotation: 180}),
    item('sofa', 'sofa', 0, -2, 2.1, .8),
  ];
  assert.deepEqual(routeTargets(items, 'sofa').map(i => i.id), ['chair', 'sofa']);
  assert.ok(routeTargets(items, 'dining').some(i => i.id === 'dining'));
});

test('bed is reached from the side and chair from behind, not only the front', () => {
  // Cabinet across the bed foot blocks the raw front goal; the side
  // access point (where a person actually gets in) is open.
  const bedProject = {room: room6, items: [
    item('bed', 'bed', 0, -1.8, 1.6, 2.1),
    item('cab', 'cabinet', 0, .1, 1.6, .5, {rotation: 180}),
  ]};
  const bed = assessLayout(bedProject, senior('bed'));
  assert.equal(bed.target.rawOk, false);
  assert.equal(bed.target.ok, true);
  assert.equal(bed.target.accessKind, 'access');

  // Tucked dining chair: raw front goal sits inside the table, the
  // pull-out point behind the chair is reachable.
  const chairProject = {room: room6, items: [
    item('dining', 'dining', 0, -1, 1.8, 1),
    item('chair', 'chair', 0, -.35, .45, .5, {rotation: 180}),
  ]};
  const chair = assessLayout(chairProject, senior('chair'));
  assert.equal(chair.target.rawOk, false);
  assert.equal(chair.target.ok, true);
});

test('access points inside other furniture or facing a wall do not count', () => {
  // Bed boxed in on both sides and at the foot: no honest access point.
  const boxed = {room: room6, items: [
    item('bed', 'bed', 0, -1.5, 1.6, 2.1),
    item('ward-l', 'wardrobe', -1.35, -1.5, 1.1, 2.1, {rotation: 90}),
    item('ward-r', 'wardrobe', 1.35, -1.5, 1.1, 2.1, {rotation: 270}),
    item('cab', 'cabinet', 0, .1, 1.6, .5, {rotation: 180}),
  ]};
  assert.equal(assessLayout(boxed, senior('bed')).target.ok, false);
  // Chair facing the entry wall: reachable from behind is not usable.
  const facingWall = {room: room6, items: [item('chair', 'chair', 0, 2.5, .45, .5)]};
  assert.equal(assessLayout(facingWall, senior('chair')).target.ok, false);
});

test('narrower-than-profile corridor earns bottleneck partial credit only', () => {
  const project = {room: room6, items: [
    item('goal', 'chair', 0, -1.9),
    item('left', 'cabinet', -1.65, 0, 2.5, .6),
    item('right', 'cabinet', 1.65, 0, 2.5, .6),
  ]};
  // Gap is 0.8 m: below senior 0.9, above 75% of it.
  const [route] = assessRoutes(project, senior('goal'), [project.items[0]]);
  assert.equal(route.effective.ok, false);
  assert.equal(route.bottleneck, .75);
  const scored = scoreLayout(project, senior('goal'));
  assert.ok(scored.components.accessNear > 0);
  assert.ok(!scored.metrics.reachableIds.includes('goal'));
});

test('invalid layouts score by graded violation amount', () => {
  const table = item('dining', 'dining', 0, -.5, 1.8, 1);
  const shallow = {room: room6, items: [table,
    item('chair', 'chair', 0, -.12, .45, .5, {rotation: 180})]};
  const deep = {room: room6, items: [table,
    item('chair', 'chair', 0, -.3, .45, .5, {rotation: 180})]};
  const a = scoreLayout(shallow, senior('chair'));
  const b = scoreLayout(deep, senior('chair'));
  assert.equal(a.valid, false);
  assert.equal(b.valid, false);
  assert.ok(b.score < a.score, 'deeper overlap scores lower');
  assert.ok(b.components.invalid < a.components.invalid);
});

const diningSet = () => ({
  room: {width: 7, depth: 6, height: 2.7},
  items: [
    item('dining', 'dining', 0, -.5, 1.8, 1),
    item('chair-n', 'chair', 0, -.87, .45, .5),
    item('chair-s', 'chair', 0, -.13, .45, .5, {rotation: 180}),
    item('chair-e', 'chair', .77, -.5, .45, .5, {rotation: 90}),
    item('chair-w', 'chair', -.77, -.5, .45, .5, {rotation: 270}),
  ],
  config: senior('chair-s'),
});

test('repair fixes an over-tucked dining set deterministically with small moves', () => {
  const project = diningSet();
  assert.ok(layoutViolations(project, project.items, project.config).length >= 4);
  const first = repairLayout(project, project.config);
  const second = repairLayout(project, project.config);
  assert.deepEqual(placements(first.items), placements(second.items));
  assert.equal(first.violations.length, 0);
  assert.ok(first.moved < 1.8, `repair moved ${first.moved} m total`);
  validateCandidate(project, placements(first.items), project.config);
});

test('search escapes an invalid start instead of rejecting every candidate', () => {
  const project = diningSet();
  const result = searchLayout(project, project.config,
    {seed: 7, iterations: 800, maxMs: 20000, restarts: 3});
  assert.equal(result.before.valid, false);
  assert.equal(result.improved, true);
  assert.equal(result.after.valid, true);
  validateCandidate(project, result.placements, project.config);
  const moved = result.changes.reduce((sum, c) => sum + c.distance, 0);
  assert.ok(moved < 2.5, `search moved ${moved} m total`);
  assert.equal(result.after.reachable, result.after.total);
});

test('search repairs an out-of-room bed back inside', () => {
  const project = {room: room6, items: [item('bed', 'bed', 2.2, 0, 1.6, 2.1, {rotation: 90})]};
  const config = senior('bed');
  assert.equal(scoreLayout(project, config).valid, false);
  const result = searchLayout(project, config,
    {seed: 3, iterations: 600, maxMs: 20000, restarts: 3});
  assert.equal(result.improved, true);
  validateCandidate(project, result.placements, config);
});

test('arbitration accepts validity and reachability gains without target opening', () => {
  // Target sofa stays blocked by a full-width cabinet; fixing the chair
  // overlap is still progress.
  const items = [
    item('sofa', 'sofa', 0, -2.2, 2.1, .8),
    item('barrier', 'cabinet', 0, -1.2, 5.6, .5, {rotation: 180}),
    item('dining', 'dining', -1.5, 1.2, 1.8, 1),
    item('chair', 'chair', -1.5, 1.57, .45, .5, {rotation: 180}),
  ];
  const project = {room: room6, items};
  const config = senior('sofa');
  assert.equal(assessLayout(project, config).target.ok, false);
  const fixed = {placements: placements(items).map(p =>
    p.id === 'chair' ? {...p, z: 1.98} : p)};
  const result = chooseOptimization(project, [fixed], config);
  assert.equal(result.improved, true);
  assert.equal(result.improvement, 'validity');
  // But validity bought by rearranging the whole room is not accepted.
  const far = {placements: placements(items).map(p =>
    p.id === 'chair' ? {...p, x: 2.4, z: 2.4, rotation: 180} : p)};
  assert.equal(chooseOptimization(project, [far], config).improved, false);
});

test('seat focus is the nearest table and marginal facing does not freeze a seat', () => {
  // Side table listed first, dining table is the chair's actual focus.
  const items = [
    item('side', 'table', -2.2, -2.2, .47, .34),
    item('dining', 'dining', 0, -1, 1.8, 1),
    item('chair', 'chair', 0, -.3, .45, .5, {rotation: 180}),
  ];
  const project = {room: room6, items};
  assert.doesNotThrow(() =>
    validateCandidate(project, placements(items), senior('chair')));
  // Chair originally at cos 0.2 to its table: rotating it is allowed.
  const marginal = {room: room6, items: [
    item('table', 'table', .98, .2, .6, .6),
    item('chair', 'chair', 0, 0, .45, .5),
  ]};
  const rotated = placements(marginal.items).map(p =>
    p.id === 'chair' ? {...p, rotation: 90} : p);
  assert.doesNotThrow(() => validateCandidate(marginal, rotated, senior('chair')));
});

test('maxMs is a hard cap in a polygon room with many targets', () => {
  const polygon = [[-4, -3], [1, -3], [1, 0], [4, 0], [4, 3], [-4, 3]];
  const items = [
    item('sofa', 'sofa', -2, -2, 2.1, .8),
    item('cab', 'cabinet', -2, 2.4, 1.8, .5, {rotation: 180}),
    item('dining', 'dining', 2, 1.6, 1.8, 1),
    item('chair1', 'chair', 2, 2.35, .45, .5, {rotation: 180}),
    item('chair2', 'chair', 1.2, .85, .45, .5),
    item('chair3', 'chair', 2.8, .85, .45, .5),
    item('desk', 'desk', -3.2, .5, 1.2, .6, {rotation: 270}),
    item('ward', 'wardrobe', 3.4, 2.5, 1.2, .6, {rotation: 180}),
  ];
  const project = {room: {width: 8, depth: 6, height: 2.7, polygon}, items};
  const started = Date.now();
  const result = searchLayout(project, senior('sofa'),
    {seed: 7, iterations: 100000, maxMs: 600, restarts: 3});
  const wall = Date.now() - started;
  assert.ok(wall < 1000, `wall ${wall} ms for maxMs 600`);
  assert.ok(result.elapsedMs < 900, `elapsed ${result.elapsedMs} ms`);
  // Progress floor only: absolute throughput varies with machine load.
  assert.ok(result.evaluated > 20, `evaluated ${result.evaluated}`);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {generateLayout} from '../public/domain.js';
import {validateCandidate} from '../public/layout-optimization.js';
import {planCirculation} from '../public/circulation-domain.js';
import {scoreLayout, searchLayout, seatAccessRoute, seededRng, SCORE_WEIGHTS} from '../public/layout-search.js';

const item = (id, type, x, z, w = .7, d = .7, extra = {}) =>
  ({id, type, name: id, x, z, w, d, h: 1, rotation: 0, ...extra});
const blockedProject = () => ({
  room: {width: 6, depth: 6, height: 2.7},
  items: [item('goal', 'chair', 0, -1.9), item('block', 'cabinet', 0, 0, 2, .6)],
  config: {profile: 'senior', entry: 'bottom', offset: .5, targetId: 'goal'},
});

test('seat access separates sitting reachability from coffee-table reach', () => {
  // Template living rooms: raw planCirculation calls the sofa unreachable
  // because the coffee table occupies the corridor-width front zone.
  for (const [width, depth] of [[4, 3.5], [5, 4.5], [6, 5]]) {
    const room = {width, depth, height: 2.7};
    const items = generateLayout(room).items;
    const sofa = items.find(i => i.type === 'sofa');
    for (const profile of ['standard', 'senior', 'wheelchair']) {
      const config = {profile, entry: 'bottom', offset: .5, targetId: sofa.id};
      const raw = planCirculation({room, items}, config);
      assert.equal(raw.ok, false, `${width}x${depth} ${profile} raw sofa route`);
      const access = seatAccessRoute({room, items}, config, sofa.id);
      assert.equal(access.effective.ok, true, `${width}x${depth} ${profile} seat access`);
      assert.equal(access.adjusted, true);
      const scored = scoreLayout({room, items}, config);
      assert.equal(scored.metrics.target.rawOk, false);
      assert.equal(scored.metrics.target.ok, true);
      assert.ok(scored.metrics.reachable > scored.metrics.rawReachable);
    }
  }
});

test('sofa-table gap is scored against its own band, not as a veto', () => {
  const room = {width: 5, depth: 4.5, height: 2.7};
  const sofa = item('sofa', 'sofa', 0, -1.6, 2.1, .8);
  const config = {profile: 'senior', entry: 'bottom', offset: .5, targetId: 'sofa'};
  const gapScore = gap => {
    const table = item('table', 'table', 0, -1.6 + .4 + gap + .35, 1.25, .7);
    return scoreLayout({room, items: [sofa, table]}, config);
  };
  const ideal = gapScore(.38), far = gapScore(.8), tight = gapScore(.05);
  assert.equal(ideal.components.sofaTableGap || 0, 0);
  assert.ok(far.components.sofaTableGap < 0);
  assert.ok(tight.components.sofaTableGap < 0);
  // Even with the table far away the seat itself stays reachable.
  assert.equal(far.metrics.target.ok, true);
  assert.ok(ideal.score > far.score);
});

test('search improves a blocked route and passes validateCandidate', () => {
  const project = blockedProject();
  const result = searchLayout(project, project.config, {seed: 3, iterations: 600, maxMs: 20000});
  assert.equal(result.improved, true);
  assert.ok(result.after.score > result.before.score);
  assert.ok(result.after.target.length < result.before.target.length);
  const accepted = validateCandidate(project, result.placements, project.config);
  assert.equal(accepted.length, project.items.length);
});

test('search is deterministic for a fixed seed and iteration cap', () => {
  const project = blockedProject();
  const a = searchLayout(project, project.config, {seed: 42, iterations: 300, maxMs: 60000});
  const b = searchLayout(project, project.config, {seed: 42, iterations: 300, maxMs: 60000});
  assert.deepEqual(a.placements, b.placements);
  assert.equal(a.after.score, b.after.score);
  const rngA = seededRng(9), rngB = seededRng(9);
  assert.deepEqual([rngA(), rngA(), rngA()], [rngB(), rngB(), rngB()]);
});

test('locked and fixed furniture never move', () => {
  const project = blockedProject();
  project.items[1].locked = true;
  project.items.push(item('sink', 'sink', -2.5, -2.5, .8, .6));
  const result = searchLayout(project, project.config, {seed: 5, iterations: 600, maxMs: 20000});
  if (result.improved) {
    const block = result.placements.find(p => p.id === 'block');
    const sink = result.placements.find(p => p.id === 'sink');
    assert.deepEqual([block.x, block.z, block.rotation], [0, 0, 0]);
    assert.deepEqual([sink.x, sink.z, sink.rotation], [-2.5, -2.5, 0]);
    validateCandidate(project, result.placements, project.config);
  }
});

test('search never makes the template living room worse', () => {
  for (const [width, depth] of [[4, 3.5], [5, 4.5], [6, 5]]) {
    const room = {width, depth, height: 2.7};
    const items = generateLayout(room).items;
    const sofa = items.find(i => i.type === 'sofa');
    const config = {profile: 'senior', entry: 'bottom', offset: .5, targetId: sofa.id};
    const result = searchLayout({room, items}, config, {seed: 7, iterations: 600, maxMs: 20000});
    assert.ok(result.after.score >= result.before.score, `${width}x${depth}`);
    assert.ok(result.after.reachable >= result.before.reachable, `${width}x${depth}`);
    if (result.improved) validateCandidate({room, items}, result.placements, config);
  }
});

test('weights are configurable and time budget is honoured', () => {
  const project = blockedProject();
  const base = scoreLayout(project, project.config);
  const weighted = scoreLayout(project, project.config, {weights: {reachable: 0}});
  assert.ok(weighted.score < base.score);
  assert.equal(SCORE_WEIGHTS.reachable, 100);
  const started = Date.now();
  const result = searchLayout(project, project.config, {seed: 1, iterations: 100000, maxMs: 150});
  assert.ok(Date.now() - started < 3000, 'maxMs bounds the search');
  assert.ok(result.evaluated < 100000);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = readFileSync(new URL('../public/care-motion.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/care.html', import.meta.url), 'utf8');

test('care motion layer is loaded last and covers the main interactions', () => {
  assert.ok(html.indexOf('/care-motion.css') > html.indexOf('/care-workbench.css'));
  for (const hook of ['.care-intro', '.needs-progress span.active', '#needs-content',
    '.needs-product.selected', '.preference-options label:has(input:checked)',
    '.care-steps button', '#whole-review button', '.chat-launch']) {
    assert.ok(css.includes(hook), 'missing motion for ' + hook);
  }
});

test('care motion respects reduced motion and never shrinks type or targets', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /animation: none !important/);
  assert.match(css, /transition: none !important/);
  // Motion layer must not restyle font sizes, padding or min-heights:
  // large-text / touch-target sizing stays owned by the base stylesheets.
  assert.ok(!/font-size\s*:/.test(css), 'motion css must not set font-size');
  assert.ok(!/min-height\s*:/.test(css), 'motion css must not set min-height');
  assert.ok(!/(^|[;{]\s*)padding\s*:/.test(css), 'motion css must not set padding');
});

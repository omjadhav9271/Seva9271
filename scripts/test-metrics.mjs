/* Unit test for lib/metrics.ts — the launch-number definitions (backlog F1).
   Run: node scripts/test-metrics.mjs   (no test runner needed; transpiles the TS in memory) */
import fs from 'fs';
import assert from 'assert/strict';
import ts from 'typescript';

const src = fs.readFileSync(new URL('../lib/metrics.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = await import('data:text/javascript,' + encodeURIComponent(js));

const now = new Date('2026-11-29T12:00:00Z');
const ago = (d, h = 0) => new Date(now.getTime() - d * 86400000 - h * 3600000).toISOString();
const E = (id, o) => ({ id, customer_id: 'c1', runner_id: null, status: 'posted', title: 'Errand', created_at: ago(1), accepted_at: null, ...o });

const errands = [
  // c1: first errand 40 days ago, came back 10 days later → repeat
  E('a', { customer_id: 'c1', created_at: ago(40), accepted_at: ago(40, -0.1), runner_id: 'r1', status: 'settled' }),
  E('b', { customer_id: 'c1', created_at: ago(30), accepted_at: ago(30, -0.05), runner_id: 'r1', status: 'settled' }),
  // c2: first 35 days ago, never back → not repeat
  E('c', { customer_id: 'c2', created_at: ago(35), accepted_at: ago(35, -0.5), runner_id: 'r2', status: 'cancelled' }),
  // c3: first errand 5 days ago → too new to judge, not eligible
  E('d', { customer_id: 'c3', created_at: ago(5), accepted_at: ago(5, -0.2), runner_id: 'r2', status: 'in_progress' }),
  E('e', { customer_id: 'c3', created_at: ago(2), runner_id: null, status: 'expired' }),
  // lab row: ignored everywhere
  E('f', { customer_id: 'c9', title: '[LAB] D1 test', created_at: ago(3), accepted_at: ago(3), runner_id: 'r3', status: 'settled' }),
];
const settledAt = { a: ago(39), b: ago(29), f: ago(3) };

const r = m.computeLaunchMetrics({ errands, settledAt, approvedRunnerIds: ['r1', 'r2', 'r3', 'r4'], now, windowDays: 60 });

assert.equal(r.errandsInWindow, 5, 'lab row excluded');
assert.deepEqual(r.repeat, { eligible: 2, returned: 1, rate: 0.5 });
assert.equal(r.runners.approved, 4);
assert.equal(r.runners.activeThisWeek, 1, 'only r2 accepted in last 7 days (r3 is lab)');
assert.equal(r.accept.samples, 4);
// waits: 6 min, 3 min, 30 min, 12 min → median (6+12)/2 = 9 min
assert.equal(r.accept.medianSecs, 540);
assert.deepEqual(r.finished, { closed: 3, settled: 2, rate: 2 / 3 }, 'd still in flight; e never accepted');
assert.equal(r.weekly.length, 8);
assert.equal(r.weekly[7].posted, 2, 'd and e posted in the last 7 days');
assert.equal(r.weekly.reduce((s, w) => s + w.settled, 0), 2, 'a and b settled inside the 8 weeks; lab row f excluded');
console.log('metrics: all checks passed');

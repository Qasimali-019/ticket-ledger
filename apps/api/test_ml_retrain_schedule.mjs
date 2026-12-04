/**
 * Scheduled retraining status on the AI monitor (services/ml/monitor.js retrainingStatus): reads the latest
 * ML_RETRAIN_RUN audit row written by scripts/ml-retrain-run.mjs. No database or ML service needed (stub db).
 *   node --test test_ml_retrain_schedule.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { retrainingStatus } from './src/services/ml/monitor.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const DAY = 24 * 3600_000;
const db = (row) => ({ auditLog: { findFirst: async (q) => { assert.equal(q.where.action, 'ML_RETRAIN_RUN'); return row; } } });
const run = (daysAgo, details) => ({ createdAt: new Date(NOW - daysAgo * DAY), details });

test('no run recorded yet: says so, no warning state', async () => {
  const s = await retrainingStatus(db(null), NOW);
  assert.equal(s.last_run, null);
  assert.equal(s.overdue, false);
  assert.equal(s.expected_every_days, 7);
  assert.match(s.note, /No retraining run recorded yet/);
});

test('a recent run with nothing to train is fine', async () => {
  const s = await retrainingStatus(db(run(2, { status: 'NOTHING_TO_TRAIN', reason: 'no model has enough (new) verified data yet', notEnoughData: ['intent', 'fraud'], durationSeconds: 5 })), NOW);
  assert.equal(s.last_run_ok, true);
  assert.equal(s.overdue, false);
  assert.deepEqual(s.last_run.not_enough_data, ['intent', 'fraud']);
  assert.equal(s.last_run.duration_seconds, 5);
});

test('a run that trained candidates lists them with their recommendations (nothing registered)', async () => {
  const s = await retrainingStatus(db(run(1, { status: 'RAN', trained: ['demand'], recommendations: { demand: 'REGISTER_SHADOW' }, summary: 'x/retrain_summary.md' })), NOW);
  assert.equal(s.last_run_ok, true);
  assert.deepEqual(s.last_run.trained, ['demand']);
  assert.equal(s.last_run.recommendations.demand, 'REGISTER_SHADOW');
  assert.match(s.note, /Candidates only/);
});

test('a failed run is not ok; a run older than twice the schedule is overdue', async () => {
  const failed = await retrainingStatus(db(run(1, { status: 'EXPORT_FAILED', reason: 'database unreachable' })), NOW);
  assert.equal(failed.last_run_ok, false);
  assert.equal(failed.last_run.reason, 'database unreachable');
  const old = await retrainingStatus(db(run(15, { status: 'NOTHING_TO_TRAIN' })), NOW);
  assert.equal(old.overdue, true);
  assert.equal(old.days_since_last_run, 15);
  process.env.ML_RETRAIN_EXPECTED_DAYS = '14';
  assert.equal((await retrainingStatus(db(run(15, { status: 'NOTHING_TO_TRAIN' })), NOW)).overdue, false, 'schedule setting respected');
  delete process.env.ML_RETRAIN_EXPECTED_DAYS;
});

test('a database stand-in without audit logs (older tests) gives the "not run yet" state', async () => {
  const s = await retrainingStatus({}, NOW);
  assert.equal(s.last_run, null);
});

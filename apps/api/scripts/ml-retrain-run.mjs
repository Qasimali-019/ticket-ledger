#!/usr/bin/env node
/**
 * Scheduled candidate retraining (RETRAIN PHASE, 2026-12-05). One command for the OS scheduler (Windows Task
 * Scheduler here, cron on a Linux server; docs/ml-model-ops.md "Scheduled retraining"):
 *
 *   node apps/api/scripts/ml-retrain-run.mjs [--min-new-rows N] [--keep N] [--dry-run]
 *
 *   1. export   scripts/ml-export-datasets.mjs (read-only on the database) into apps/ml-service/exports/<stamp>/
 *   2. retrain  apps/ml-service/scripts/auto_retrain.py --data <export> --min-new-rows N: validates the export
 *               (any integrity failure stops it), trains candidates only for models with enough NEW verified
 *               labels, evaluates them against the current rules and the deployed model, writes the summary
 *   3. record   apps/ml-service/reports/retrain-runs/<stamp>.log, runs.jsonl and latest.json, and an AuditLog
 *               row ML_RETRAIN_RUN (shown on the admin AI monitor)
 *   4. tidy     keeps the newest --keep exports (default 8); candidates and reports are never deleted
 *
 * It NEVER registers, promotes or deploys a model and never changes orders, tickets or settings: a person reads
 * retrain_summary.md and, if they agree, registers a candidate in shadow mode (scripts/ml-register-models.mjs).
 * One run at a time (a lock file; a lock older than 12 h is treated as left by a crash).
 * Settings: ML_PYTHON (default apps/ml-service/.venv), ML_RETRAIN_MIN_NEW_ROWS (50), ML_RETRAIN_KEEP_EXPORTS (8),
 * ML_RETRAIN_EXPORTS_DIR (default apps/ml-service/exports).
 * Exit code: 0 = ran (also when nothing had enough new data), 1 = a step failed, 3 = another run holds the lock.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, '..');
const mlDir = path.resolve(apiDir, '../ml-service');
// The scheduler may start this from any folder: read the API's settings explicitly
dotenv.config({ path: path.join(apiDir, '.env') });

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const intArg = (name, envName, dflt) => {
  const raw = arg(name) ?? process.env[envName];
  if (raw === undefined || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) { console.error(`${name} / ${envName} must be a whole number ≥ 0 (got "${raw}")`); process.exit(1); }
  return n;
};
const minNewRows = intArg('--min-new-rows', 'ML_RETRAIN_MIN_NEW_ROWS', 50);
const keep = Math.max(1, intArg('--keep', 'ML_RETRAIN_KEEP_EXPORTS', 8));
const dryRun = process.argv.includes('--dry-run');

const python = process.env.ML_PYTHON
  || [path.join(mlDir, '.venv/Scripts/python.exe'), path.join(mlDir, '.venv/bin/python')].find((p) => fs.existsSync(p));
// ML_RETRAIN_EXPORTS_DIR: another folder for the exports (only folders named like a run stamp are ever removed)
const exportsDir = path.resolve(process.env.ML_RETRAIN_EXPORTS_DIR || path.join(mlDir, 'exports'));
const runsDir = path.join(mlDir, 'reports', 'retrain-runs');
const lockPath = path.join(runsDir, '.retrain.lock');
const STAMP_RE = /^\d{8}T\d{6}Z$/;
const LOCK_STALE_MS = 12 * 3600_000;

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const exportDir = path.join(exportsDir, stamp);

if (dryRun) {
  console.log(JSON.stringify({ stamp, exportDir, python: python || 'NOT FOUND (set ML_PYTHON)', minNewRows, keepExports: keep, runsDir, database: (process.env.DATABASE_URL || '').replace(/\/\/[^@]*@/, '//***@') }, null, 2));
  process.exit(python ? 0 : 1);
}

fs.mkdirSync(runsDir, { recursive: true });

// ---- one run at a time ----------------------------------------------------------------------------------------
function takeLock() {
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), stamp }), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const age = Date.now() - fs.statSync(lockPath).mtimeMs;
    if (age < LOCK_STALE_MS) return false;
    fs.rmSync(lockPath, { force: true }); // left by a crashed run
    return takeLock();
  }
}
if (!takeLock()) {
  console.error(`Another retraining run holds ${lockPath}; not starting a second one.`);
  process.exit(3);
}

const logPath = path.join(runsDir, `${stamp}.log`);
const log = (text) => fs.appendFileSync(logPath, text.endsWith('\n') ? text : `${text}\n`);
function step(name, cmd, args, cwd) {
  log(`\n=== ${name}: ${path.basename(cmd)} ${args.join(' ')} (${new Date().toISOString()})`);
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024, timeout: 6 * 3600_000 });
  log(`${r.stdout || ''}${r.stderr || ''}`);
  if (r.error) log(`spawn error: ${r.error.message}`);
  log(`=== ${name} exit ${r.status}`);
  return r;
}

const startedAt = new Date();
const result = { stamp, startedAt: startedAt.toISOString(), minNewRows, exportDir, log: logPath, registered: false, promoted: false, deployed: false };
let exitCode = 0;
try {
  if (!python) throw new Error('Python for the ML service not found: create apps/ml-service/.venv or set ML_PYTHON.');

  // 1. Export (read-only)
  const ex = step('export', process.execPath, [path.join(here, 'ml-export-datasets.mjs'), '--out', exportDir], apiDir);
  if (ex.status !== 0) {
    Object.assign(result, { status: 'EXPORT_FAILED', reason: (ex.stderr || ex.stdout || ex.error?.message || '').trim().split('\n').pop() || `exit ${ex.status}` });
  } else {
    // 2. Validate + retrain candidates (auto_retrain runs the validator first)
    const rt = step('retrain', python, [path.join(mlDir, 'scripts', 'auto_retrain.py'), '--data', exportDir, '--min-new-rows', String(minNewRows)], mlDir);
    const md = /Summary: (.+retrain_summary\.md)/.exec(rt.stdout || '')?.[1]?.trim();
    const summaryJson = md ? md.replace(/retrain_summary\.md$/, 'retrain_summary.json') : null;
    const summary = summaryJson && fs.existsSync(summaryJson) ? JSON.parse(fs.readFileSync(summaryJson, 'utf8')) : null;
    if (summary) {
      const models = summary.models || {};
      Object.assign(result, {
        status: summary.status, reason: summary.reason || null, summary: md, candidatesDir: summary.candidates_dir || null,
        trained: Object.keys(models).filter((n) => models[n].trained),
        recommendations: Object.fromEntries(Object.entries(models).filter(([, m]) => m.trained).map(([n, m]) => [n, m.recommendation || 'KEEP_CURRENT'])),
        notEnoughData: Object.keys(models).filter((n) => !models[n].sufficient),
        skippedFewNewRows: Object.keys(models).filter((n) => models[n].skipped),
        drift: summary.drift || null,
      });
    } else {
      Object.assign(result, { status: rt.status === 2 ? 'REFUSED' : 'RETRAIN_FAILED', reason: (rt.stdout || rt.stderr || rt.error?.message || '').trim().split('\n').pop() || `exit ${rt.status}` });
    }
  }
} catch (e) {
  Object.assign(result, { status: 'ERROR', reason: e.message });
}
if (!['RAN', 'NOTHING_TO_TRAIN'].includes(result.status)) exitCode = 1;

// 4. Tidy: keep the newest exports (this run's always stays)
try {
  const old = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).filter((d) => STAMP_RE.test(d) && d !== stamp).sort().reverse().slice(keep - 1) : [];
  for (const d of old) fs.rmSync(path.join(exportsDir, d), { recursive: true, force: true });
  result.removedExports = old;
} catch (e) {
  result.tidyError = e.message;
}

// 3. Record
const finishedAt = new Date();
Object.assign(result, { finishedAt: finishedAt.toISOString(), durationSeconds: Math.round((finishedAt - startedAt) / 1000) });
fs.appendFileSync(path.join(runsDir, 'runs.jsonl'), `${JSON.stringify(result)}\n`);
fs.writeFileSync(path.join(runsDir, 'latest.json'), JSON.stringify(result, null, 2));
try {
  const { default: prisma } = await import('../src/config/prisma.js');
  await prisma.auditLog.create({ data: { action: 'ML_RETRAIN_RUN', targetType: 'MlRetrainRun', targetId: stamp, details: result } });
  await prisma.$disconnect();
} catch (e) {
  log(`could not record the run in the database: ${e.message}`);
}
fs.rmSync(lockPath, { force: true });

console.log(`${result.status}${result.reason ? `: ${result.reason}` : ''}`);
if (result.summary) console.log(`Summary: ${result.summary}`);
console.log(`Log: ${logPath}`);
process.exit(exitCode);

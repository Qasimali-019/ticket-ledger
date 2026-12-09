#!/usr/bin/env node
/**
 * R2 orphan sweep: finds uploaded objects that no database row refers to.
 *
 * Dry run by default. Deleting needs BOTH --delete AND R2_SWEEP_ALLOW_DELETE=true in the environment; that variable
 * is set only with the owner's explicit approval, however many clean dry runs have passed. Safe by construction:
 *  - a key counts as used if it appears ANYWHERE in a text, varchar, json/jsonb or text[] column of the public
 *    schema, so no column list can go stale (copied URLs, venue layout JSON, prebook drafts all count)
 *  - only keys this app creates (<folder>/<yyyy-mm>/<uuid>.<ext>) are candidates: site/ videos are never touched
 *  - objects younger than --min-age-hours (default 72) stay: uploads not yet saved, open editors
 *  - any failed query aborts before deleting; a run that would delete over 500 objects, or over 25% of a bucket
 *    with at least 20 objects, is refused
 *
 * Usage (inside the api container): node scripts/r2-orphan-sweep.mjs [--delete] [--min-age-hours=72]
 */
import 'dotenv/config';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import prisma from '../src/config/prisma.js';
import { r2, r2Enabled, deleteKeys } from '../src/config/objectStorage.js';

const args = process.argv.slice(2);
const doDelete = args.includes('--delete');
const minAgeHours = Number(args.find((a) => a.startsWith('--min-age-hours='))?.split('=')[1] ?? 72);
const KEY_RE = /[a-z_]+\/\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}/g;
const OWN_KEY = /^[a-z_]+\/\d{4}-\d{2}\/[0-9a-f-]{36}\.[a-z0-9]{1,8}$/;
const q = (id) => `"${String(id).replace(/"/g, '""')}"`;

if (doDelete && process.env.R2_SWEEP_ALLOW_DELETE !== 'true') {
  console.error('Refused: deletion needs R2_SWEEP_ALLOW_DELETE=true (owner approval). Run without --delete for a dry run.');
  process.exit(1);
}
if (!Number.isFinite(minAgeHours) || minAgeHours < 24) {
  console.error('Refused: --min-age-hours must be at least 24.');
  process.exit(1);
}

async function referencedKeys() {
  const cols = await prisma.$queryRaw`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'
      AND (data_type IN ('text', 'character varying', 'json', 'jsonb') OR (data_type = 'ARRAY' AND udt_name IN ('_text', '_varchar')))`;
  const used = new Set();
  for (const { table_name: t, column_name: c } of cols) {
    const rows = await prisma.$queryRawUnsafe(`SELECT ${q(c)}::text AS v FROM ${q(t)} WHERE ${q(c)}::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}'`);
    for (const { v } of rows) for (const k of v.match(KEY_RE) || []) used.add(k);
  }
  return used;
}

async function listAll(bucket) {
  const out = [];
  let token;
  do {
    const r = await r2().send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    out.push(...(r.Contents || []));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}

async function main() {
  if (!r2Enabled()) throw new Error('STORAGE_DRIVER is not r2; nothing to sweep.');
  const used = await referencedKeys();
  const cutoff = Date.now() - minAgeHours * 3600_000;
  console.log(`${used.size} key(s) referenced in the database. Mode: ${doDelete ? 'DELETE' : 'dry run'}; min age ${minAgeHours} h.`);
  for (const bucket of [process.env.R2_PUBLIC_BUCKET, process.env.R2_PRIVATE_BUCKET]) {
    const objects = await listAll(bucket);
    const total = objects.reduce((s, o) => s + o.Size, 0);
    const orphans = objects.filter((o) => OWN_KEY.test(o.Key) && !used.has(o.Key) && o.LastModified.getTime() < cutoff);
    const bytes = orphans.reduce((s, o) => s + o.Size, 0);
    console.log(`${bucket}: ${objects.length} object(s), ${(total / 1048576).toFixed(1)} MB; orphans ${orphans.length}, ${(bytes / 1048576).toFixed(1)} MB`);
    orphans.slice(0, 50).forEach((o) => console.log(`  ${o.Key}  ${o.LastModified.toISOString()}`));
    if (!doDelete || !orphans.length) continue;
    if (orphans.length > 500 || (objects.length >= 20 && orphans.length > objects.length * 0.25)) {
      console.error('  Refused: too many orphans for one run. Check the reference scan before deleting.');
      process.exitCode = 2;
      continue;
    }
    await deleteKeys(bucket, orphans.map((o) => o.Key));
    console.log(`  deleted ${orphans.length}`);
  }
}

main()
  .catch((e) => {
    console.error(`Sweep aborted, nothing deleted after this point: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

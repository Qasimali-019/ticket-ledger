#!/usr/bin/env node
/**
 * R2 smoke test for the TEST buckets (step 2). Uses the app's own storage code, then removes what it created.
 *   1. public upload (a 1x1 PNG) -> readable at R2_PUBLIC_BASE_URL, right content type, CORS for http://localhost:8080
 *   2. private upload (a tiny PDF) -> NOT readable at the public URL; a presigned link works; a 5-second link expires
 *   3. deletes both test objects
 * Refuses to run against bucket names that do not end in -test.
 *
 * Usage (from apps/api; the R2_* test values live in apps/api/.env, STORAGE_DRIVER is set for this run only):
 *   PowerShell:  $env:STORAGE_DRIVER='r2'; node --env-file=.env scripts/r2-smoke-test.mjs; Remove-Item Env:STORAGE_DRIVER
 *   bash:        STORAGE_DRIVER=r2 node --env-file=.env scripts/r2-smoke-test.mjs
 * Needs: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_BUCKET=ticketledger-media-test,
 * R2_PRIVATE_BUCKET=ticketledger-private-test, R2_PUBLIC_BASE_URL
 */
import { uploadFile, storeDocument, presentStored, discardUploads } from '../src/utils/storage.js';
import { r2, presignGet, publicUrlFor } from '../src/config/objectStorage.js';

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF_TINY = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? `  (${detail})` : ''}`); if (!ok) failed += 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.STORAGE_DRIVER !== 'r2') { console.error('Set STORAGE_DRIVER=r2 in the env file.'); process.exit(2); }
for (const b of [process.env.R2_PUBLIC_BUCKET, process.env.R2_PRIVATE_BUCKET]) {
  if (!/-test$/.test(b || '')) { console.error(`Refusing: bucket "${b}" is not a -test bucket.`); process.exit(2); }
}
r2(); // throws naming any missing R2_* variable

const created = [];
try {
  // 1. Public
  const pub = await uploadFile({ buffer: PNG_1X1, originalname: 'smoke.png' }, 'smoke_test');
  created.push(pub.url);
  check(pub.url.startsWith(process.env.R2_PUBLIC_BASE_URL.replace(/\/$/, '')), 'public upload returns a public URL', pub.url);
  let res;
  for (let i = 0; i < 5; i += 1) { res = await fetch(pub.url, { headers: { Origin: 'http://localhost:8080' } }); if (res.ok) break; await sleep(1500); }
  check(res.ok, 'public object is readable', `HTTP ${res.status}`);
  check(res.headers.get('content-type') === 'image/png', 'content type is image/png', res.headers.get('content-type'));
  check(/immutable/.test(res.headers.get('cache-control') || ''), 'cache-control is long-lived', res.headers.get('cache-control'));
  const acao = res.headers.get('access-control-allow-origin');
  check(acao === 'http://localhost:8080' || acao === '*', 'CORS allows http://localhost:8080', acao || 'no header');

  // 2. Private
  const ref = await storeDocument({ buffer: PDF_TINY, originalname: 'smoke.pdf' }, 'smoke_test');
  created.push(ref);
  check(ref.startsWith('r2p:'), 'document stored as a private key', ref);
  const key = ref.slice(4);
  const guess = await fetch(publicUrlFor(key));
  check(!guess.ok, 'private object is NOT readable on the public URL', `HTTP ${guess.status}`);
  const link = await presentStored(ref);
  const got = await fetch(link);
  check(got.ok && (await got.text()).startsWith('%PDF-'), 'presigned link (15 min) opens the document', `HTTP ${got.status}`);
  const short = await presignGet(key, { seconds: 5 });
  await sleep(8000);
  const expired = await fetch(short);
  check(expired.status === 403, 'a 5-second link has expired after 8 seconds', `HTTP ${expired.status}`);
} catch (e) {
  check(false, 'unexpected error', e.message);
} finally {
  await discardUploads(created);
  console.log(`cleaned up ${created.length} test object(s)`);
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll R2 checks passed.');
// Close the S3 client's kept-alive connections, otherwise node waits on them for minutes
r2().destroy();
process.exit(failed ? 1 : 0);

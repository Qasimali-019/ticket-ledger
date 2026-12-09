import crypto from 'node:crypto';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Cloudflare R2 through its S3 API (STORAGE_DRIVER=r2). Two buckets:
 *   R2_PUBLIC_BUCKET   event / venue / gallery / promo media, avatars, logos; browsers read them from R2_PUBLIC_BASE_URL
 *   R2_PRIVATE_BUCKET  company verification documents and support attachments; presigned GET links only
 * Credentials live only in the API's environment, never in VITE_* or browser code. Everything is read on first use,
 * because ES module imports run before dotenv.config().
 */
const REQUIRED = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_PUBLIC_BUCKET', 'R2_PRIVATE_BUCKET', 'R2_PUBLIC_BASE_URL'];

export const r2Enabled = () => process.env.STORAGE_DRIVER === 'r2';

let client = null;
/** The S3 client; throws naming any missing R2_* variable. */
export function r2() {
  if (client) return client;
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`STORAGE_DRIVER=r2 needs ${missing.join(', ')}.`);
  client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
    maxAttempts: 3,
    forcePathStyle: true, // https://<account>.r2.cloudflarestorage.com/<bucket>/<key>, also for presigned links
    // Only send the checksums R2 needs (newer SDK defaults add more)
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return client;
}

const publicBase = () => String(process.env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
export const publicUrlFor = (key) => `${publicBase()}/${key}`;
/** The object key behind one of our public URLs; null for anything else (old /uploads paths, outside links). */
export const publicKeyOf = (url) => (typeof url === 'string' && r2Enabled() && publicBase() && url.startsWith(`${publicBase()}/`)
  ? url.slice(publicBase().length + 1)
  : null);

/** `<folder>/<yyyy-mm>/<uuid><ext>`: unguessable and never reused, so objects can be cached forever. */
export const newKey = (folder, ext) => `${folder}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${ext}`;

export async function putObject(bucket, key, body, contentType, cacheControl) {
  await r2().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl, ContentLength: body.length }));
}

/** Short-lived GET link to a private object (signed locally: no R2 request until it is opened). */
export function presignGet(key, { seconds = 300, fileName } = {}) {
  const disposition = fileName ? { ResponseContentDisposition: `inline; filename="${String(fileName).replace(/["\\\r\n]/g, '')}"` } : {};
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: process.env.R2_PRIVATE_BUCKET, Key: key, ...disposition }), { expiresIn: seconds });
}

/** Best-effort deletes (DeleteObject is free on R2). Never throws: a leftover is caught by the orphan sweep. */
export async function deleteKeys(bucket, keys) {
  for (const Key of new Set(keys.filter(Boolean))) {
    try {
      await r2().send(new DeleteObjectCommand({ Bucket: bucket, Key }));
    } catch (e) {
      console.warn(`[R2] could not delete ${Key}: ${e.message}`);
    }
  }
}

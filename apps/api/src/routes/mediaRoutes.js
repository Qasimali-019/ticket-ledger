import { Router } from 'express';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { r2, r2Enabled } from '../config/objectStorage.js';

/**
 * GET /api/media/<folder>/<yyyy-mm>/<uuid>.<ext>: uploaded pictures and videos on the site's own address
 * (R2_PUBLIC_BASE_URL=https://<site>/api/media). Some networks reset browser connections to the Cloudflare media
 * domain, so the API fetches the file from the PUBLIC bucket and streams it. Public, like the bucket itself.
 * Only keys made by objectStorage.newKey() are accepted; the private bucket is never read here. Byte ranges are
 * passed on (videos seek), and objects are never replaced, so browsers keep them for a year.
 */
const KEY = /^[a-z0-9_]{1,40}\/\d{4}-\d{2}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:png|jpe?g|webp|gif|mp4|webm)$/;
const TYPES = /^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm))$/;
const RANGE = /^bytes=(\d{1,15}-\d{0,15}|-\d{1,15})$/;

const router = Router();

router.get('/*', async (req, res) => {
  const key = req.params[0];
  if (!r2Enabled() || !KEY.test(key)) return res.status(404).end();
  const stop = new AbortController();
  res.on('close', () => stop.abort()); // the visitor left: stop reading from R2
  try {
    const range = RANGE.test(req.headers.range || '') ? req.headers.range : undefined;
    const tag = req.headers['if-none-match'];
    const file = await r2().send(new GetObjectCommand({ Bucket: process.env.R2_PUBLIC_BUCKET, Key: key, Range: range, IfNoneMatch: tag }), { abortSignal: stop.signal });
    res.status(range ? 206 : 200).set({
      'Content-Type': TYPES.test(file.ContentType || '') ? file.ContentType : 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      ...(file.ContentLength != null ? { 'Content-Length': String(file.ContentLength) } : {}),
      ...(file.ContentRange ? { 'Content-Range': file.ContentRange } : {}),
      ...(file.ETag ? { ETag: file.ETag } : {}),
    });
    if (req.method === 'HEAD') {
      file.Body.destroy();
      return res.end();
    }
    return await pipeline(file.Body, res);
  } catch (e) {
    if (stop.signal.aborted || res.headersSent) return res.destroy();
    const status = e.$metadata?.httpStatusCode;
    if (status === 304) return res.status(304).end();
    if (status === 404) return res.status(404).end();
    if (status === 416) return res.status(416).end();
    console.error(`[media] ${key}: ${e.name} ${e.message}`);
    return res.status(502).end();
  }
});

export default router;

// Pictures from R2 through the site's own address (routes/mediaRoutes.js). Uses the -test buckets in .env and deletes
// what it uploads; skipped when they are not configured.
import assert from 'node:assert/strict';
import test from 'node:test';
import dotenv from 'dotenv';

dotenv.config();
process.env.NODE_ENV = 'test';
process.env.STORAGE_DRIVER = 'r2';
const skip = /-test$/.test(process.env.R2_PUBLIC_BUCKET || '') && /-test$/.test(process.env.R2_PRIVATE_BUCKET || '') ? false : 'the R2 -test buckets are not configured';

test('pictures are served, cached, seekable; nothing else is reachable', { skip }, async () => {
  process.env.R2_PUBLIC_BASE_URL = 'https://site.example/api/media';
  const app = (await import('./src/app.js')).default;
  const { uploadFile, storeDocument, discardUploads } = await import('./src/utils/storage.js');
  const { r2 } = await import('./src/config/objectStorage.js');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const server = app.listen(0);
  const made = [];
  try {
    const { url } = await uploadFile({ buffer: png, originalname: 'a.png' }, 'smoke_test');
    made.push(url);
    assert.match(url, /^https:\/\/site\.example\/api\/media\/smoke_test\//, 'new uploads get the site address');
    const at = (path, opts) => fetch(`http://127.0.0.1:${server.address().port}${path}`, opts);
    const path = new URL(url).pathname;

    const ok = await at(path);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    assert.match(ok.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), png);

    const part = await at(path, { headers: { Range: 'bytes=0-7' } });
    assert.equal(part.status, 206);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), png.subarray(0, 8));
    assert.equal((await at(path, { headers: { 'If-None-Match': ok.headers.get('etag') } })).status, 304);
    assert.equal((await at(path, { method: 'HEAD' })).status, 200);

    // A company document sits in the private bucket: its key answers nothing here
    const doc = await storeDocument({ buffer: png, originalname: 'cnic.png' }, 'company_docs');
    made.push(doc);
    assert.equal((await at(`/api/media/${doc.slice(4)}`)).status, 404);
    for (const bad of ['/api/media/', '/api/media/x.png', '/api/media/..%2f..%2fetc/passwd', path.replace('.png', '.html'), path.replace(/.\.png$/, 'z.png'), `${path}x`]) {
      assert.equal((await at(bad)).status, 404, bad);
    }
    assert.equal((await at(path, { method: 'POST' })).status, 404);
  } finally {
    await discardUploads(made);
    server.close();
    r2().destroy();
  }
});

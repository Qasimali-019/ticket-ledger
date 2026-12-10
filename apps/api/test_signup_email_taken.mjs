// The sign-up form's early answer "this email already has an account" (POST /auth/email-check). Needs a migrated
// database; creates one pending signup and removes it.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const app = (await import('./src/app.js')).default;
const prisma = (await import('./src/config/prisma.js')).default;

test('an address with an account is taken; an unused one and your own unfinished signup are not', async () => {
  const server = http.createServer(app);
  await new Promise((r) => { server.listen(0, r); });
  const run = Date.now();
  const mine = `taken.${run}@gmail.com`;
  const post = (path, body, cookie) => fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const check = async (email, cookie) => (await (await post('/email-check', { email }, cookie)).json()).data;
  const form = { name: 'Test Person', email: mine, phone: `+92345${String(run).slice(-7)}`, password: 'Secret#123', accountType: 'customer' };
  try {
    assert.deepEqual(await check(mine), { usable: true, taken: false, message: null });
    const made = await post('/signup', form);
    assert.equal(made.status, 201);
    const cookie = made.headers.get('set-cookie').match(/tl_pending_signup=[^;]*/)[0];
    assert.equal((await check(mine)).taken, true);
    assert.equal((await check(mine.toUpperCase())).taken, true, 'capital letters make no difference');
    assert.equal((await check(mine, cookie)).taken, false, 'the same browser may still correct its own signup');
    const again = await post('/signup', form);
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, 'EMAIL_TAKEN');
  } finally {
    await prisma.user.deleteMany({ where: { email: mine } });
    server.close();
    await prisma.$disconnect();
  }
});

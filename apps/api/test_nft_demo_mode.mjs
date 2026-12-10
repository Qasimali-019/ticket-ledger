// NFT demo mode (NFT_DEMO_MODE=on, config/chain.js): for a test week on the real site. Production with a minter key
// must not touch the blockchain, tickets get their record at once, transfers work, and going live again leaves the
// demo tickets usable. Creates its own company, event and users (removed after).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

const prisma = (await import('./src/config/prisma.js')).default;
const { readChainConfig } = await import('./src/config/chain.js');
const { default: nftService, mintView } = await import('./src/services/nftService.js');
const transfers = await import('./src/services/transferService.js');

const run = crypto.randomBytes(4).toString('hex');
const u = {};
let company;
let event;
let tier;
let n = 0;

const withEnv = async (env, fn) => {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const LIVE_KEYS = { NODE_ENV: 'production', NFT_MINTER_PRIVATE_KEY: `0x${crypto.randomBytes(32).toString('hex')}`, TICKET_NFT_CONTRACT_ADDRESS: '0x000000000000000000000000000000000000dEaD' };

const ticket = async (data = {}) => {
  const order = await prisma.order.create({ data: { userId: u.ali.id, eventId: event.id, totalAmount: 1000, status: 'SUCCESSFUL' } });
  const seat = await prisma.seat.create({ data: { eventId: event.id, tierId: tier.id, section: 'A', row: 'A', seatNumber: String(++n), status: 'SOLD' } });
  return prisma.ticket.create({ data: { orderId: order.id, eventId: event.id, seatId: seat.id, userId: u.ali.id, price: 1000, manualCode: `TL-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`, ...data } });
};
const holder = async (id) => (await prisma.ticket.findUnique({ where: { id } })).userId;
const send = async (t, from, to) => {
  const r = await transfers.requestTransfer(from, { ticketId: t.id, recipientEmail: to.email });
  return transfers.acceptTransfer(to, r.id);
};

test.before(async () => {
  for (const [k, role] of [['owner', 'ORGANIZER'], ['ali', 'CUSTOMER'], ['sara', 'CUSTOMER']]) {
    u[k] = await prisma.user.create({ data: { name: k, email: `demo_${k}_${run}@example.com`, passwordHash: 'x', role, status: 'ACTIVE', emailVerifiedAt: new Date(), isVerified: true, emailNotifications: false } });
  }
  company = await prisma.company.create({ data: { userId: u.owner.id, companyName: `Demo Org ${run}`, ownerName: 'o', phone: '+923001112223', email: u.owner.email, city: 'Lahore', ntnCnic: '1234567-8', documentUrl: '/x.pdf', status: 'APPROVED' } });
  const start = new Date(Date.now() + 5 * 86400000);
  event = await prisma.event.create({ data: { companyId: company.id, name: `Demo Event ${run}`, description: 't', type: 'MUSIC_CONCERT', status: 'PUBLISHED', date: start, startsAt: start, endsAt: new Date(+start + 3 * 3600000), time: '19:00', city: 'Lahore', venue: 'Hall' } });
  tier = await prisma.ticketTier.create({ data: { eventId: event.id, name: 'Standard', price: 1000, totalQuantity: 50, availableQuantity: 40 } });
});
test.after(async () => {
  const ids = Object.values(u).map((x) => x.id);
  if (event) {
    await prisma.ticketTransferHistory.deleteMany({ where: { ticket: { eventId: event.id } } });
    await prisma.ticketTransferRequest.deleteMany({ where: { ticket: { eventId: event.id } } });
  }
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: ids } }, { companyId: company?.id }] } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.event.deleteMany({ where: { companyId: company?.id } });
  await prisma.company.deleteMany({ where: { id: company?.id } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test('only the explicit switch simulates in production, and it ignores the minter key', async () => {
  await withEnv({ NODE_ENV: 'production', NFT_MINTER_PRIVATE_KEY: '', NFT_DEMO_MODE: '' }, () => assert.equal(readChainConfig().mode, 'disabled', 'no key: still never simulated by itself'));
  await withEnv({ ...LIVE_KEYS, NFT_DEMO_MODE: 'on' }, async () => {
    const c = readChainConfig();
    assert.equal(c.mode, 'simulation');
    assert.equal(c.key, null);
    const s = await nftService.configure();
    assert.equal(s.mode, 'simulation');
    assert.equal(s.demo, true);
    assert.deepEqual(s.problems, []);
    assert.equal(nftService.contract, null, 'no contract, signer or provider: nothing can be sent');
    assert.equal(nftService.provider, null);
  });
});

test('a paid ticket gets its record at once: never pending, never called verified', async () => {
  const t = await ticket();
  const r = await nftService.mintTicketNFT(t.id);
  assert.equal(r.outcome, 'MINTED');
  const view = mintView(await prisma.ticket.findUnique({ where: { id: t.id } }));
  assert.equal(view.status, 'SIMULATED');
  assert.equal(view.label, 'Demo NFT issued (not on-chain)');
  assert.equal(view.onChain, null);
});

test('transfer works in demo mode; a ticket with a real NFT waits instead of drifting from the chain', async () => {
  const t = await ticket();
  await nftService.mintTicketNFT(t.id);
  await send(t, u.ali, u.sara);
  assert.equal(await holder(t.id), u.sara.id);
  const real = await ticket({ mintStatus: 'MINTED', mintSimulated: false, tokenId: 900000 + Math.floor(Math.random() * 99999), txHash: `0x${crypto.randomBytes(32).toString('hex')}`, contractAddress: '0x000000000000000000000000000000000000dEaD', mintedChainId: 80002 });
  await assert.rejects(send(real, u.ali, u.sara), (e) => e.code === 'CHAIN_PAUSED');
  assert.equal(await holder(real.id), u.ali.id);
});

test('live again: demo tickets still move, unminted ones still wait for their NFT', async () => {
  const t = await ticket();
  await nftService.mintTicketNFT(t.id);
  const pending = await ticket();
  nftService.useContractForTesting({ contract: { none: true } });
  await send(t, u.ali, u.sara);
  assert.equal(await holder(t.id), u.sara.id);
  await assert.rejects(send(pending, u.ali, u.sara), (e) => e.code === 'NFT_PENDING');
});

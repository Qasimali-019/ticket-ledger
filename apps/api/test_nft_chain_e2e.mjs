/**
 * End-to-end: scope 6 (wallet + NFT), 6.7 (gate with blockchain) and 6.8 (transfer, controlled resale, waitlist)
 * against a REAL local blockchain and a database copy. Starts its own Hardhat node, deploys TicketLedgerNFT v2,
 * and drives the actual services (no mocked chain). Safepay's HTTP API is the only stand-in (a fake fetch).
 *
 *   DATABASE_URL=<a migrated copy, never the dev DB> node --test test_nft_chain_e2e.mjs
 *   (defaults to the ticketledger_chain_verify copy on the dev server)
 *
 * The Hardhat accounts used here have published keys: they are only ever valid on this local chain.
 */
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import dotenv from 'dotenv';
import { ethers } from 'ethers';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(here, '.env') });
const dev = new URL(process.env.DATABASE_URL);
const TEST_DB = process.env.CHAIN_TEST_DATABASE_URL || (() => { const u = new URL(dev); u.pathname = '/ticketledger_chain_verify'; return u.toString(); })();
assert.notEqual(new URL(TEST_DB).pathname, dev.pathname, 'refusing to run against the development database');

const PORT = 8546;
const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'; // Hardhat #0 (public, local only)
const RELAYER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'; // Hardhat #1 (public, local only)
const RUN = crypto.randomBytes(3).toString('hex');

// ---- local chain + contract ------------------------------------------------------------------------------------
let node;
async function startChain() {
  node = spawn('npx', ['hardhat', 'node', '--port', String(PORT)], { cwd: path.join(here, '../../contracts'), shell: true });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Hardhat node did not start')), 60000);
    node.stdout.on('data', (d) => { if (/Started HTTP/.test(String(d))) { clearTimeout(timer); resolve(); } });
    node.on('exit', (c) => reject(new Error(`Hardhat node exited (${c})`)));
  });
  const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${PORT}`);
  const art = JSON.parse(fs.readFileSync(path.join(here, '../../contracts/artifacts/contracts/TicketLedgerNFT.sol/TicketLedgerNFT.json'), 'utf8'));
  const owner = new ethers.Wallet(OWNER_KEY, provider);
  const contract = await new ethers.ContractFactory(art.abi, art.bytecode, owner).deploy(owner.address);
  await contract.waitForDeployment();
  await (await contract.setMinterStatus(new ethers.Wallet(RELAYER_KEY).address, true)).wait();
  return { address: await contract.getAddress(), abi: art.abi, provider };
}
const stopChain = () => {
  if (!node) return;
  try { execSync(process.platform === 'win32' ? `taskkill /pid ${node.pid} /T /F` : `kill ${node.pid}`, { stdio: 'ignore' }); } catch { /* already gone */ }
};

const chain = await startChain();
Object.assign(process.env, {
  DATABASE_URL: TEST_DB, NODE_ENV: 'test',
  NFT_MINTER_PRIVATE_KEY: RELAYER_KEY, TICKET_NFT_CONTRACT_ADDRESS: chain.address, NFT_CHAIN_ID: '31337', POLYGON_AMOY_RPC: `http://127.0.0.1:${PORT}`, NFT_DEPLOY_BLOCK: '0',
  WALLET_ENCRYPTION_KEY: `test-wallet-key-${crypto.randomBytes(24).toString('hex')}`,
  SAFEPAY_MODE: 'sandbox', SAFEPAY_SECRET_KEY: 'a'.repeat(24) + 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', SAFEPAY_PUBLIC_KEY: 'sec_11111111-2222-4333-8444-555555555555',
  WAITLIST_OFFER_MINUTES: '30', GATE_CHAIN_TIMEOUT_MS: '1500',
});
delete process.env.PLATFORM_CUSTODIAN_WALLET;

const { default: prisma } = await import('./src/config/prisma.js');
const { default: nftService, toPaisa } = await import('./src/services/nftService.js');
const { walletAddressFor, signTransfer } = await import('./src/services/walletService.js');
const transfers = await import('./src/services/transferService.js');
const resale = await import('./src/services/resaleService.js');
const waitlist = await import('./src/services/waitlistService.js');
const checkin = await import('./src/services/checkinService.js');
const { processNftSyncTasks } = await import('./src/services/nftSyncService.js');
const { createRefunds } = await import('./src/services/refundService.js');
const { verifyToken } = await import('./src/services/chainVerifyService.js');
const { signPass, signRotatingPass } = await import('./src/services/qrPassService.js');
const { stepAt } = await import('./src/config/strictEntry.js');
const { setSafepayFetchForTesting } = await import('./src/services/payments/safepayProvider.js');

// Random ID checks (1 in 10 phone tickets) would make green scans unpredictable here; test_strict_entry.mjs covers them
process.env.ID_SPOT_CHECK_PERCENT = '0';

test.after(async () => { await prisma.$disconnect(); stopChain(); });

// ---- fixtures ---------------------------------------------------------------------------------------------------
const EVENT_ID = process.env.CHAIN_TEST_EVENT_ID || 'd182d6ae-5dd5-4ba2-a7ca-9aa89639cf9f'; // an upcoming event in the copy
const event = await prisma.event.findUnique({ where: { id: EVENT_ID } });
assert.ok(event, 'test event missing in the database copy');
const SCAN_AT = new Date(new Date(event.startsAt || event.date).getTime() + 60 * 1000);
const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' } });
// Accounts from earlier runs of this test (in the copy only) step aside, so waitlist order is this run's
await prisma.user.updateMany({ where: { email: { startsWith: 'chain-', endsWith: '@test.local' } }, data: { status: 'DEACTIVATED' } });
const users = {};
for (const tag of ['alice', 'bob', 'carol', 'dave', 'erin', 'frank']) {
  users[tag] = await prisma.user.create({ data: { email: `chain-${tag}-${RUN}@test.local`, passwordHash: 'x', name: `Chain ${tag}`, status: 'ACTIVE' } });
}
async function newTicket(owner) {
  const seat = await prisma.seat.findFirst({ where: { eventId: EVENT_ID, status: 'AVAILABLE', ticket: null, kind: { not: 'GA_SLOT' } } });
  const order = await prisma.order.create({ data: { userId: owner.id, eventId: EVENT_ID, totalAmount: 3000, status: 'SUCCESSFUL', paymentMethod: 'MOCK' } });
  await prisma.seat.update({ where: { id: seat.id }, data: { status: 'SOLD' } });
  return prisma.ticket.create({ data: { orderId: order.id, eventId: EVENT_ID, seatId: seat.id, userId: owner.id, price: 3000 } });
}
const reload = (id) => prisma.ticket.findUnique({ where: { id } });
const contract = new ethers.Contract(chain.address, chain.abi, chain.provider);
const scan = (code) => checkin.scan({ code, eventId: EVENT_ID, staffId: admin.id, supervisor: true, scannedAt: SCAN_AT });

// Safepay stand-in: sessions paid at once for exactly the amount asked
const sessions = new Map();
setSafepayFetchForTesting(async (url, init) => {
  const u = new URL(url);
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  if (init.method === 'POST' && u.pathname === '/order/payments/v3/') {
    const body = JSON.parse(init.body);
    const token = `track_${crypto.randomUUID()}`;
    sessions.set(token, body);
    return json({ data: { tracker: { token } } });
  }
  if (u.pathname === '/client/passport/v1/token') return json({ data: 'tbt' });
  const m = u.pathname.match(/\/reporter\/api\/v1\/payments\/(track_[\w-]+)/);
  if (m) {
    const s = sessions.get(m[1]);
    return json({ data: { token: m[1], environment: 'sandbox', state: 'TRACKER_ENDED', metadata: { order_id: { key: 'order_id', value: s.metadata.order_id } }, purchase_totals: { quote_amount: { currency: 'PKR', amount: s.amount } } } });
  }
  return { ok: false, status: 404, json: async () => ({}) };
});

await nftService.configure();
test('the NFT service is live on the local chain', () => {
  assert.equal(nftService.mode, 'live', JSON.stringify(nftService.problems));
});

// ---- scope 6: issuance into the customer's own custodial wallet -------------------------------------------------
let minted;
test('purchase -> genuine NFT minted to the buyer\'s individual custodial wallet, read back and verified', async () => {
  minted = await newTicket(users.alice);
  const r = await nftService.mintTicketNFT(minted.id);
  assert.equal(r.outcome, 'MINTED', JSON.stringify(r));
  assert.equal(r.simulated, false);
  assert.equal(r.verified, true);
  const t = await reload(minted.id);
  const aliceWallet = await walletAddressFor(users.alice.id);
  assert.equal(await contract.ownerOf(t.tokenId), aliceWallet);
  assert.equal(t.ownerWallet, aliceWallet);
  assert.equal(t.mintedChainId, 31337);
  assert.ok(t.nftVerifiedAt);
  const onChain = await contract.tickets(t.tokenId);
  assert.equal(onChain.originalPrice, toPaisa(3000)); // PKR 3,000.00 = 300000 paisa
  assert.equal(onChain.resalePriceCap, 330000n); // PKR 3,300.00
  // The key is stored encrypted only
  const w = await prisma.custodialWallet.findUnique({ where: { userId: users.alice.id } });
  assert.match(w.encryptedKey, /^w1:/);
  assert.equal(w.encryptedKey.split(':').length, 4);
  assert.ok(!/[0-9a-f]{64}/i.test(w.encryptedKey), 'no plain private key stored');
  // Every customer gets a different wallet
  assert.notEqual(await walletAddressFor(users.bob.id), aliceWallet);
  // The QR names the token it was issued with
  assert.match(signPass(t), new RegExp(`^TL2\\.${t.id}\\.${EVENT_ID}\\.1\\.31337-${t.tokenId}\\.`));
});

// ---- scope 6.7: gate with database + blockchain -----------------------------------------------------------------
test('gate: valid ticket admitted GREEN with the NFT verified on-chain, then marked used on-chain', async () => {
  const t = await reload(minted.id);
  const r = await scan(signRotatingPass(t, stepAt(SCAN_AT.getTime())));
  assert.equal(r.result, 'GREEN', r.reason);
  assert.equal(r.chain.status, 'VERIFIED');
  assert.equal(r.chain.verified, true);
  const row = await prisma.checkIn.findUnique({ where: { id: r.checkInId } });
  assert.equal(row.chainStatus, 'VERIFIED');
  await processNftSyncTasks();
  assert.equal((await contract.ticketState(t.tokenId)).isUsed, true);
  assert.ok((await reload(t.id)).nftUsedTxHash);
});

test('gate: the same ticket again is YELLOW (already scanned), never admitted twice', async () => {
  const r = await scan(signRotatingPass(await reload(minted.id), stepAt(SCAN_AT.getTime())));
  assert.equal(r.result, 'YELLOW', r.reason);
});

test('gate: a forged or modified QR is RED', async () => {
  const good = signRotatingPass(await reload(minted.id), stepAt(SCAN_AT.getTime()));
  const forged = good.replace(/\.(\d+)\.31337-/, '.9.31337-');
  assert.equal((await scan(forged)).result, 'RED');
  assert.equal((await scan(`${good.slice(0, -2)}xx`)).result, 'RED');
});

test('gate: two scans of one ticket at the same moment admit it once', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  const code = signRotatingPass(await reload(t.id), stepAt(SCAN_AT.getTime()));
  const results = await Promise.all([scan(code), scan(code)]);
  assert.equal(results.filter((r) => r.result === 'GREEN').length, 1, JSON.stringify(results.map((r) => [r.result, r.reason])));
});

test('gate: wrong on-chain owner is RED', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  // The database claims Bob holds it, but the NFT is still in Alice's wallet
  await prisma.ticket.update({ where: { id: t.id }, data: { userId: users.bob.id } });
  const r = await scan(signRotatingPass(await reload(t.id), stepAt(SCAN_AT.getTime())));
  assert.equal(r.result, 'RED');
  assert.equal(r.code, 'NFT_OWNER_MISMATCH');
});

test('gate: a token that does not exist on-chain is RED', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  await prisma.ticket.update({ where: { id: t.id }, data: { tokenId: 999999 } });
  const r = await scan(signRotatingPass(await reload(t.id), stepAt(SCAN_AT.getTime())));
  assert.equal(r.result, 'RED');
  assert.equal(r.code, 'NFT_MISSING');
});

test('gate: blockchain unreachable -> admitted on the database + signature, clearly NOT verified', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  const real = nftService.contract;
  nftService.contract = new ethers.Contract(chain.address, chain.abi, new ethers.JsonRpcProvider('http://127.0.0.1:9', 31337, { staticNetwork: true }));
  nftService.gateCache?.clear();
  try {
    const r = await scan(signRotatingPass(await reload(t.id), stepAt(SCAN_AT.getTime())));
    assert.equal(r.result, 'GREEN', r.reason);
    assert.equal(r.chain.verified, false);
    assert.equal(r.chain.status, 'UNVERIFIED');
    assert.match(r.chain.reason, /not verified/i);
  } finally {
    nftService.contract = real;
  }
});

test('gate: NFT not minted yet -> decided on the database, marked not verified', async () => {
  const t = await newTicket(users.alice);
  const r = await scan(signRotatingPass(t, stepAt(SCAN_AT.getTime())));
  assert.equal(r.result, 'GREEN', r.reason);
  assert.equal(r.chain.verified, false);
  assert.match(r.chain.reason, /not minted yet/);
});

test('gate: unpaid ticket is RED', async () => {
  const t = await newTicket(users.alice);
  await prisma.order.update({ where: { id: t.orderId }, data: { status: 'PENDING' } });
  assert.equal((await scan(signRotatingPass(t, stepAt(SCAN_AT.getTime())))).code, 'UNPAID');
});

// ---- scope 6.8: peer-to-peer transfer --------------------------------------------------------------------------
let moving;
test('transfer: invitation, then acceptance moves the NFT on-chain first, then the database; old QR dies', async () => {
  moving = await newTicket(users.alice);
  await nftService.mintTicketNFT(moving.id);
  const before = await reload(moving.id);
  const oldPass = signRotatingPass(before, stepAt(SCAN_AT.getTime()));
  const req = await transfers.requestTransfer(users.alice, { ticketId: moving.id, recipientEmail: users.bob.email });
  // Nothing moved yet
  assert.equal((await reload(moving.id)).userId, users.alice.id);
  const out = await transfers.acceptTransfer(users.bob, req.id);
  assert.equal(out.onChain, true);
  assert.match(out.txHash, /^0x[0-9a-f]{64}$/);
  const after = await reload(moving.id);
  assert.equal(after.userId, users.bob.id);
  assert.equal(await contract.ownerOf(after.tokenId), await walletAddressFor(users.bob.id));
  assert.equal(after.qrVersion, before.qrVersion + 1);
  const h = await prisma.ticketTransferHistory.findFirst({ where: { ticketId: moving.id }, orderBy: { createdAt: 'desc' } });
  assert.equal(h.txHash, out.txHash);
  assert.equal((await checkin.evaluate(oldPass, EVENT_ID, { at: SCAN_AT })).code, 'OLD_QR');
  assert.equal((await checkin.evaluate(signRotatingPass(after, stepAt(SCAN_AT.getTime())), EVENT_ID, { at: SCAN_AT })).result, 'GREEN');
});

test('transfer: declined, expired and repeated invitations', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  const a = await transfers.requestTransfer(users.alice, { ticketId: t.id, recipientEmail: users.carol.email });
  await assert.rejects(transfers.requestTransfer(users.alice, { ticketId: t.id, recipientEmail: users.dave.email }), (e) => e.code === 'TRANSFER_IN_PROGRESS');
  await transfers.declineTransfer(users.carol, a.id);
  await assert.rejects(transfers.acceptTransfer(users.carol, a.id), (e) => e.code === 'REQUEST_CLOSED');
  const b = await transfers.requestTransfer(users.alice, { ticketId: t.id, recipientEmail: users.carol.email });
  await prisma.ticketTransferRequest.update({ where: { id: b.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await assert.rejects(transfers.acceptTransfer(users.carol, b.id), (e) => e.code === 'EXPIRED');
  assert.equal((await reload(t.id)).userId, users.alice.id);
});

test('transfer: an NFT still being minted keeps the invitation open (nothing moves)', async () => {
  const t = await newTicket(users.alice);
  const r = await transfers.requestTransfer(users.alice, { ticketId: t.id, recipientEmail: users.carol.email });
  await assert.rejects(transfers.acceptTransfer(users.carol, r.id), (e) => e.code === 'NFT_PENDING');
  assert.equal((await prisma.ticketTransferRequest.findUnique({ where: { id: r.id } })).status, 'PENDING');
  assert.equal((await reload(t.id)).userId, users.alice.id);
});

test('reconciliation: a move interrupted after the chain transfer is finished from the on-chain owner', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  const ticket = await prisma.ticket.findUnique({ where: { id: t.id }, include: { event: true } });
  await prisma.ticketTransferRequest.create({ data: { ticketId: t.id, fromUserId: users.alice.id, toUserId: users.carol.id, status: 'PROCESSING', expiresAt: new Date(Date.now() + 60000), respondedAt: new Date(Date.now() - 20 * 60 * 1000) } });
  await nftService.transferOnChain({ ticket, fromUserId: users.alice.id, toUserId: users.carol.id }); // "crash" before the DB step
  assert.equal((await reload(t.id)).userId, users.alice.id);
  const r = await transfers.reconcileTransfers();
  assert.ok(r.completed >= 1);
  assert.equal((await reload(t.id)).userId, users.carol.id);
});

// ---- scope 6.8: controlled resale + waitlist --------------------------------------------------------------------
let listing;
test('resale: waitlist priority, decline passes it on, only the offered customer may buy', async () => {
  // Earliest join times, so rows from earlier runs in the copy rank behind this run's customers
  let i = 0;
  for (const u of [users.dave, users.erin]) await prisma.waitlist.create({ data: { eventId: EVENT_ID, userId: u.id, createdAt: new Date(Date.UTC(2000, 0, 1, 0, i++)) } });
  listing = await prisma.resaleListing.create({ data: { ticketId: moving.id, sellerId: users.bob.id, originalPrice: 3000, resalePrice: 3300, maxResalePrice: 3300 } });
  const first = await waitlist.offerNext(listing.id);
  assert.equal(first.offer.userId, users.dave.id);
  await assert.rejects(resale.startPurchase(users.erin, listing.id), (e) => e.code === 'WAITLIST_PRIORITY');
  await waitlist.declineOffer(users.dave.id, first.offer.id);
  const second = await prisma.waitlistOffer.findFirst({ where: { listingId: listing.id, status: 'OFFERED' } });
  assert.equal(second.userId, users.erin.id);
});

test('resale: paid through Safepay, NFT moved on-chain at PKR 3,300 (110%), database after', async () => {
  const start = await resale.startPurchase(users.erin, listing.id);
  assert.ok(start.paymentParams.checkoutUrl);
  assert.equal(sessions.get(start.paymentParams.paymentRef).amount, 330000);
  const out = await resale.confirmPurchase(start.purchaseId, users.erin.id);
  assert.equal(out.status, 'COMPLETED');
  const t = await reload(moving.id);
  assert.equal(t.userId, users.erin.id);
  assert.equal(await contract.ownerOf(t.tokenId), await walletAddressFor(users.erin.id));
  assert.equal((await prisma.resaleListing.findUnique({ where: { id: listing.id } })).status, 'SOLD');
  const ev = (await contract.queryFilter(contract.filters.TicketTransferred(t.tokenId))).at(-1);
  assert.equal(ev.args.price, 330000n);
  assert.equal(ev.args.isResale, true);
});

test('resale: the contract itself rejects PKR 3,300.01 even with a valid owner signature (API bypassed)', async () => {
  const t = await reload(moving.id);
  const relayer = new ethers.Contract(chain.address, chain.abi, new ethers.Wallet(RELAYER_KEY, chain.provider));
  const to = await walletAddressFor(users.frank.id);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const nonce = await contract.transferNonces(t.tokenId);
  const sig = await signTransfer(users.erin.id, { chainId: 31337, verifyingContract: chain.address }, { tokenId: t.tokenId, to, price: 330001n, nonce, deadline });
  await assert.rejects(relayer.transferWithAuthorization(t.tokenId, to, 330001n, deadline, sig), /ResalePriceAboveCap|reverted/);
  // and the plain ERC-721 path is closed even to the token's owner key
  await assert.rejects(relayer.transferFrom(to, to, t.tokenId), /TransfersRestricted|reverted/);
  assert.equal(await contract.ownerOf(t.tokenId), await walletAddressFor(users.erin.id));
});

test('resale: two buyers at once -> only one purchase can exist', async () => {
  const t = await newTicket(users.alice);
  await nftService.mintTicketNFT(t.id);
  const l = await prisma.resaleListing.create({ data: { ticketId: t.id, sellerId: users.alice.id, originalPrice: 3000, resalePrice: 3100, maxResalePrice: 3300, openToAllAt: new Date() } });
  const r = await Promise.allSettled([resale.startPurchase(users.carol, l.id), resale.startPurchase(users.frank, l.id)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'PURCHASE_IN_PROGRESS');
});

// ---- refunds and public verification -------------------------------------------------------------------------------
test('refund: the NFT is invalidated on-chain; it can no longer move and gates refuse it', async () => {
  const t = await reload(moving.id);
  await prisma.$transaction((tx) => createRefunds(tx, [{ ...t, order: { userId: t.userId } }], 'EVENT_CANCELLED'));
  await processNftSyncTasks();
  const s = await contract.ticketState(t.tokenId);
  assert.equal(s.isInvalidated, true);
  const after = await reload(t.id);
  assert.ok(after.nftInvalidateTxHash);
  const gate = await nftService.gateCheck({ ...after, status: 'ACTIVE' });
  assert.equal(gate.code, 'NFT_INVALIDATED');
  const ticket = await prisma.ticket.findUnique({ where: { id: t.id }, include: { event: true } });
  await assert.rejects(nftService.transferOnChain({ ticket, fromUserId: users.erin.id, toUserId: users.frank.id }), /invalidated/i);
});

test('public verification reads the token, owner and full history from the chain', async () => {
  const t = await reload(moving.id);
  const v = await verifyToken(t.tokenId);
  assert.equal(v.exists, true);
  assert.equal(v.onChain.currentOwner, await walletAddressFor(users.erin.id));
  assert.equal(v.onChain.isInvalidated, true);
  assert.equal(v.onChain.resaleCapPkr, 3300);
  const kinds = v.onChain.history.map((h) => h.event);
  assert.deepEqual(kinds, ['TicketMinted', 'TicketTransferred', 'TicketTransferred', 'TicketInvalidated']);
  assert.equal(v.onChain.history[2].pricePkr, 3300);
  assert.equal(JSON.stringify(v).includes('@'), false, 'no email or personal data');
  const missing = await verifyToken(987654);
  assert.equal(missing.exists, false);
});

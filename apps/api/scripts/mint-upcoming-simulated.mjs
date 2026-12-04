/**
 * Real NFTs for tickets that only have a SIMULATED NFT record (made while the API ran without a relayer key),
 * for events that have not happened yet (decision 2026-12-04). Past events keep their SIMULATED records as they
 * are: nothing is deleted.
 *
 *   node scripts/mint-upcoming-simulated.mjs            dry run: lists what would be queued
 *   node scripts/mint-upcoming-simulated.mjs --apply    queues them (the API's mint job mints them on-chain)
 *   --skip-event=<eventId>   leave that event's tickets SIMULATED (repeatable), e.g. a QA event with demo orders
 *   --limit=<n>              queue at most n tickets (oldest first)
 * Every mint costs the relayer testnet POL: ~1.46M gas, ~0.087 POL at ~60 gwei on Amoy (measured 2026-12-05). A send
 * also needs gas limit x max fee (~0.17 POL) in the balance up front. The dry run prints both; --apply refuses if the
 * relayer balance does not cover them.
 *
 * For every ticket queued, the simulated values (fake token id, contract, tx hash, owner) are first copied into an
 * audit row (NFT_SIMULATED_RECORD_SUPERSEDED), then the ticket's mint fields are reset to PENDING. Refuses to run
 * unless the NFT service is live, so a ticket is never "re-simulated".
 */
import prisma from '../src/config/prisma.js';
import { ethers } from 'ethers';
import nftService, { MINTABLE } from '../src/services/nftService.js';

const apply = process.argv.includes('--apply');
const skipEvents = process.argv.filter((a) => a.startsWith('--skip-event=')).map((a) => a.slice('--skip-event='.length));
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : undefined;
if (limitArg && !(Number.isInteger(limit) && limit > 0)) { console.error('--limit must be a positive integer'); process.exit(1); }
const MINT_GAS_ESTIMATE = 1460000n; // gas used by real mints on Amoy, 2026-12-05 (token URI and seat strings are stored)
const now = new Date();

await nftService.ready();
if (!nftService.isLive) {
  console.error(`NFT service is in ${nftService.mode} mode${nftService.problems?.length ? `: ${nftService.problems.join('; ')}` : ''}. Configure the relayer and contract first.`);
  process.exit(1);
}

const tickets = await prisma.ticket.findMany({
  where: { ...MINTABLE, mintSimulated: true, event: { date: { gt: now } }, ...(skipEvents.length ? { eventId: { notIn: skipEvents } } : {}) },
  select: { id: true, tokenId: true, contractAddress: true, txHash: true, ownerWallet: true, mintedAt: true, event: { select: { name: true, date: true } } },
  orderBy: { createdAt: 'asc' },
  ...(limit ? { take: limit } : {}),
});
if (skipEvents.length) console.log(`Skipping event(s): ${skipEvents.join(', ')}`);
console.log(`${tickets.length} upcoming ticket(s) with a simulated NFT record${limit ? ` (limit ${limit})` : ''}.`);
const { gasPrice, maxFeePerGas } = await nftService.provider.getFeeData();
// cost of all mints, plus the up-front reserve the last send needs (gas limit x max fee instead of the paid price)
const estimate = MINT_GAS_ESTIMATE * gasPrice * BigInt(tickets.length) + MINT_GAS_ESTIMATE * (maxFeePerGas - gasPrice);
const balance = await nftService.provider.getBalance(nftService.config.minterAddress);
console.log(`Estimated need: ${ethers.formatEther(estimate)} POL (${tickets.length} mint(s) at ${ethers.formatUnits(gasPrice, 'gwei')} gwei + send reserve); relayer balance ${ethers.formatEther(balance)} POL.`);
for (const t of tickets.slice(0, 20)) console.log(`  ${t.id}  ${t.event.name} (${t.event.date.toISOString().slice(0, 10)})  simulated token #${t.tokenId}`);
if (tickets.length > 20) console.log(`  … and ${tickets.length - 20} more`);
if (!apply) {
  console.log('\nDry run. Re-run with --apply to queue real mints.');
  await prisma.$disconnect();
  process.exit(0);
}

if (estimate > balance) {
  console.error('The relayer cannot pay for all of these mints. Fund it, or narrow the set with --skip-event / --limit.');
  await prisma.$disconnect();
  process.exit(1);
}

let queued = 0;
for (const t of tickets) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.ticket.updateMany({
      where: { id: t.id, mintSimulated: true },
      data: {
        mintStatus: 'PENDING', mintSimulated: null, mintAttempts: 0, mintError: null, mintErrorCode: null, mintNextAttemptAt: null,
        tokenId: null, contractAddress: null, txHash: null, mintedAt: null, mintedChainId: null,
        nftVerifiedAt: null, nftVerifiedOwner: null, nftVerifiedChainId: null, nftVerifiedContract: null,
      },
    });
    if (!count) return;
    await tx.auditLog.create({
      data: {
        action: 'NFT_SIMULATED_RECORD_SUPERSEDED', targetType: 'Ticket', targetId: t.id,
        details: { reason: 'Real on-chain mint queued for an upcoming event', simulated: { tokenId: t.tokenId, contractAddress: t.contractAddress, txHash: t.txHash, ownerWallet: t.ownerWallet, mintedAt: t.mintedAt } },
      },
    });
    queued += 1;
  });
}
console.log(`Queued ${queued} ticket(s). The running API's NFT retry job mints them within a few minutes.`);
await prisma.$disconnect();

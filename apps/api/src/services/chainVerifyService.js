import { ethers } from 'ethers';
import prisma from '../config/prisma.js';
import nftService from './nftService.js';

/*
 * Public NFT verification (scope 6 / 6.8): what anyone can check about a TicketLedger ticket WITHOUT trusting
 * TicketLedger's database. Every "on-chain" fact here comes from a contract read or from the contract's own event
 * logs; the database is consulted only for a separately labelled comparison. No personal data is returned: wallet
 * addresses only (custodial addresses, not linked to names), and the event / seat details that are public anyway.
 */

const READ_ABI = [
  'error ERC721NonexistentToken(uint256 tokenId)',
  'error NonexistentToken(uint256 tokenId)',
  'error TicketIsInvalidated(uint256 tokenId)',
  'error TicketIsUsed(uint256 tokenId)',
  'error ResalePriceAboveCap(uint256 price, uint256 cap)',
  'error TransfersRestricted()',
  'error AuthorizationExpired()',
  'error InvalidOwnerSignature()',
  'function ticketState(uint256 tokenId) view returns (address currentOwner, bool isInvalidated, bool isUsed, bytes32 ticketHash, uint256 nonce, uint32 transferCount)',
  'function tickets(uint256 tokenId) view returns (uint256 tokenId, string eventId, string tierId, string seatId, uint256 originalPrice, uint256 resalePriceCap, bytes32 ticketHash, bool isInvalidated, uint256 mintedAt, bool isUsed, uint32 transferCount)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function PRICE_CURRENCY() view returns (string)',
  'event TicketMinted(uint256 indexed tokenId, address indexed to, string eventId, string seatId, uint256 originalPrice, uint256 resalePriceCap)',
  'event TicketTransferred(uint256 indexed tokenId, address indexed from, address indexed to, uint256 price, bool isResale)',
  'event TicketInvalidated(uint256 indexed tokenId, string reason)',
  'event TicketUsed(uint256 indexed tokenId)',
];
const NETWORKS = { 80002: { name: 'Polygon Amoy testnet', explorer: 'https://amoy.polygonscan.com' }, 137: { name: 'Polygon mainnet', explorer: 'https://polygonscan.com' }, 31337: { name: 'Local Hardhat chain', explorer: null } };
const LOG_CHUNK = Number(process.env.NFT_LOG_CHUNK || 9000); // public RPCs cap eth_getLogs ranges

export class VerifyError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const paisaToPkr = (v) => Number(v) / 100;

async function logsFor(contract, provider, tokenId) {
  const fromBlock = Number(process.env.NFT_DEPLOY_BLOCK || 0);
  const latest = await provider.getBlockNumber();
  const filters = [contract.filters.TicketMinted(tokenId), contract.filters.TicketTransferred(tokenId), contract.filters.TicketInvalidated(tokenId), contract.filters.TicketUsed(tokenId)];
  const out = [];
  for (let start = fromBlock; start <= latest; start += LOG_CHUNK) {
    // The final range reads to 'latest': the provider caches the block number briefly, and a just-mined event must count
    const end = start + LOG_CHUNK - 1 >= latest ? 'latest' : start + LOG_CHUNK - 1;
    for (const f of filters) out.push(...(await contract.queryFilter(f, start, end)));
  }
  return out.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index).map((e) => {
    const base = { event: e.fragment?.name || e.eventName, txHash: e.transactionHash, block: e.blockNumber };
    if (base.event === 'TicketMinted') return { ...base, to: e.args.to, originalPricePkr: paisaToPkr(e.args.originalPrice), resaleCapPkr: paisaToPkr(e.args.resalePriceCap) };
    if (base.event === 'TicketTransferred') return { ...base, from: e.args.from, to: e.args.to, pricePkr: paisaToPkr(e.args.price), resale: e.args.isResale };
    if (base.event === 'TicketInvalidated') return { ...base, reason: e.args.reason };
    return base;
  });
}

/** Everything about token `tokenId`, read from the chain. `withHistory` scans the event logs (slower). */
export async function verifyToken(tokenId, { withHistory = true } = {}) {
  await nftService.ready();
  const status = nftService.status();
  if (!nftService.isLive) throw new VerifyError(503, `Blockchain verification is unavailable: the NFT service is in ${status.mode} mode.`, 'CHAIN_UNAVAILABLE');
  const id = Number(tokenId);
  if (!Number.isInteger(id) || id < 1) throw new VerifyError(400, 'A token ID is a positive whole number.', 'BAD_TOKEN_ID');
  const provider = nftService.contract.runner?.provider || nftService.provider;
  const contract = new ethers.Contract(status.contractAddress, READ_ABI, provider);
  const network = NETWORKS[status.chainId] || { name: `Chain ${status.chainId}`, explorer: null };
  let state;
  let data;
  try {
    [state, data] = await Promise.all([contract.ticketState(id), contract.tickets(id)]);
  } catch (e) {
    if (/NonexistentToken|nonexistent token/i.test(`${e.shortMessage} ${e.message} ${e.revert?.name}`)) {
      return { exists: false, tokenId: id, contractAddress: status.contractAddress, chainId: status.chainId, network: network.name, checkedAt: new Date().toISOString() };
    }
    throw new VerifyError(502, `The blockchain could not be read: ${e.shortMessage || e.message}`, 'RPC_ERROR');
  }
  let metadata = null;
  try {
    const uri = await contract.tokenURI(id);
    if (uri.startsWith('data:application/json;base64,')) metadata = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString('utf8'));
  } catch {
    metadata = null;
  }
  const history = withHistory ? await logsFor(contract, provider, id).catch((e) => ({ error: `Event history could not be read: ${e.shortMessage || e.message}` })) : null;

  // Off-chain comparison: TicketLedger's own record for this token (clearly not the source of the facts above)
  const ticket = await prisma.ticket.findFirst({
    where: { tokenId: id, contractAddress: { equals: status.contractAddress, mode: 'insensitive' }, mintSimulated: false },
    select: { id: true, status: true, ownerWallet: true, nftInvalidatedAt: true, event: { select: { name: true, date: true } } },
  });
  return {
    exists: true,
    tokenId: id,
    contractAddress: status.contractAddress,
    chainId: status.chainId,
    network: network.name,
    testnet: status.chainId !== 137,
    explorer: network.explorer ? { token: `${network.explorer}/token/${status.contractAddress}?a=${id}`, contract: `${network.explorer}/address/${status.contractAddress}` } : null,
    onChain: {
      currentOwner: state.currentOwner,
      isInvalidated: state.isInvalidated,
      isUsed: state.isUsed,
      transferCount: Number(state.transferCount),
      eventId: data.eventId,
      seatId: data.seatId,
      originalPricePkr: paisaToPkr(data.originalPrice),
      resaleCapPkr: paisaToPkr(data.resalePriceCap),
      mintedAt: new Date(Number(data.mintedAt) * 1000).toISOString(),
      fingerprint: state.ticketHash,
      metadata: metadata ? { name: metadata.name, attributes: metadata.attributes } : null,
      history,
    },
    ticketLedgerRecord: ticket
      ? {
        ticketRef: `TL-${ticket.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`,
        event: ticket.event?.name,
        status: ticket.status,
        ownerWalletMatchesChain: Boolean(ticket.ownerWallet && ticket.ownerWallet.toLowerCase() === state.currentOwner.toLowerCase()),
        invalidatedMatchesChain: Boolean(ticket.nftInvalidatedAt) === state.isInvalidated,
      }
      : null,
    checkedAt: new Date().toISOString(),
    note: 'On-chain facts are read from the contract and its event logs; the TicketLedger record is shown only for comparison.',
  };
}

/** The token of a ticket, by its public reference (TL-XXXXXX) or id; then verifyToken. */
export async function verifyTicketRef(ref) {
  const raw = String(ref || '').trim();
  let ticket = null;
  if (/^[0-9a-f-]{36}$/i.test(raw)) ticket = await prisma.ticket.findUnique({ where: { id: raw }, select: { tokenId: true, mintSimulated: true, contractAddress: true } });
  else {
    const prefix = raw.toUpperCase().replace(/^TL-?/, '').toLowerCase();
    if (/^[0-9a-f]{6}$/.test(prefix)) {
      const rows = await prisma.$queryRaw`SELECT "tokenId", "mintSimulated", "contractAddress" FROM "Ticket" WHERE replace(id, '-', '') LIKE ${`${prefix}%`} LIMIT 2`;
      if (rows.length > 1) throw new VerifyError(409, 'That reference matches more than one ticket; use the token ID instead.', 'AMBIGUOUS');
      ticket = rows[0] || null;
    }
  }
  if (!ticket) throw new VerifyError(404, 'No ticket has this reference.', 'NOT_FOUND');
  if (ticket.mintSimulated !== false || ticket.tokenId == null || !ticket.contractAddress) {
    return { exists: false, reason: ticket.mintSimulated ? 'This ticket only has a simulated NFT record; it is not on a blockchain.' : 'This ticket has no on-chain NFT yet.' };
  }
  return verifyToken(ticket.tokenId);
}

import crypto from 'node:crypto';
import { ethers } from 'ethers';
import prisma from '../config/prisma.js';

/*
 * Custodial blockchain wallets (scope 6: customers never need MetaMask, crypto or gas).
 *
 * Each customer gets their own Ethereum address, created on first need (first NFT, first incoming transfer). The
 * private key is generated on the server, encrypted at once and stored only as ciphertext:
 *   AES-256-GCM, key = SHA-256(WALLET_ENCRYPTION_KEY), associated data = the wallet address (a ciphertext copied
 *   onto another row fails to decrypt), stored as "w1:<iv>:<tag>:<ciphertext>" (base64).
 * A key is decrypted only inside `signTransfer`, used once to sign an EIP-712 transfer authorization, and dropped.
 * Nothing here returns, logs or sends a private key. The relayer (NFT_MINTER_PRIVATE_KEY) pays gas and submits;
 * it can never move a customer's token without that customer's signature (TicketLedgerNFT.transferWithAuthorization).
 *
 * Roles kept apart: contract owner (offline, Hardhat only) · relayer / operator (API, gas) · customer wallets
 * (this file). WALLET_ENCRYPTION_KEY must be backed up with the database: without it the customer keys, and so
 * their ability to sign transfers, are lost (the tokens stay readable on-chain). See docs/blockchain-architecture.md.
 */

const TRANSFER_TYPES = {
  TicketTransfer: [
    { name: 'tokenId', type: 'uint256' },
    { name: 'to', type: 'address' },
    { name: 'price', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};
export const EIP712_NAME = 'TicketLedgerNFT';
export const EIP712_VERSION = '2';

export class WalletError extends Error {
  constructor(message, code = 'WALLET_ERROR') {
    super(message);
    this.code = code;
  }
}

/** Problems with the wallet encryption configuration (none = usable). */
export function walletKeyProblems(env = process.env) {
  const raw = env.WALLET_ENCRYPTION_KEY || '';
  if (!raw) return ['WALLET_ENCRYPTION_KEY is not set: custodial wallets cannot be created or used.'];
  if (raw.length < 32) return ['WALLET_ENCRYPTION_KEY must be at least 32 characters.'];
  if (env.JWT_SECRET && raw === env.JWT_SECRET) return ['WALLET_ENCRYPTION_KEY must not be the same value as JWT_SECRET.'];
  return [];
}

function encKey() {
  const problems = walletKeyProblems();
  if (problems.length) throw new WalletError(problems[0], 'WALLET_KEY_MISSING');
  return crypto.createHash('sha256').update(process.env.WALLET_ENCRYPTION_KEY).digest();
}

export function encryptPrivateKey(privateKey, address) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  cipher.setAAD(Buffer.from(address.toLowerCase(), 'utf8'));
  const data = Buffer.concat([cipher.update(privateKey, 'utf8'), cipher.final()]);
  return `w1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

function decryptPrivateKey(stored, address) {
  const [version, iv, tag, data] = String(stored || '').split(':');
  if (version !== 'w1' || !iv || !tag || !data) throw new WalletError('Unreadable wallet key record.', 'WALLET_KEY_UNREADABLE');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(address.toLowerCase(), 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new WalletError('The wallet key could not be decrypted (wrong WALLET_ENCRYPTION_KEY or a tampered record).', 'WALLET_KEY_UNREADABLE');
  }
}

/** The customer's custodial wallet address, created (once) if they have none. Returns a checksummed address. */
export async function walletAddressFor(userId, db = prisma) {
  const existing = await db.custodialWallet.findUnique({ where: { userId }, select: { address: true } });
  if (existing) return existing.address;
  const wallet = ethers.Wallet.createRandom();
  const record = { userId, address: wallet.address, encryptedKey: encryptPrivateKey(wallet.privateKey, wallet.address) };
  try {
    const created = await db.custodialWallet.create({ data: record, select: { address: true } });
    return created.address;
  } catch (e) {
    // Two requests created one at the same time: the first one wins
    if (e.code === 'P2002') {
      const winner = await db.custodialWallet.findUnique({ where: { userId }, select: { address: true } });
      if (winner) return winner.address;
    }
    throw e;
  }
}

/** userId -> address, for public verification views (no personal data). */
export async function userIdForAddress(address, db = prisma) {
  if (!address) return null;
  const w = await db.custodialWallet.findFirst({ where: { address: { equals: address, mode: 'insensitive' } }, select: { userId: true } });
  return w?.userId || null;
}

/**
 * Signs an EIP-712 TicketTransfer authorization with the customer's custodial key. `domain` = { chainId,
 * verifyingContract }; `value` = { tokenId, to, price, nonce, deadline } (bigint-able). Returns the signature
 * only. Refuses if the stored key does not belong to the stored address.
 */
export async function signTransfer(userId, { chainId, verifyingContract }, value, db = prisma) {
  const w = await db.custodialWallet.findUnique({ where: { userId } });
  if (!w) throw new WalletError('This customer has no custodial wallet.', 'WALLET_MISSING');
  let signer = new ethers.Wallet(decryptPrivateKey(w.encryptedKey, w.address));
  try {
    if (signer.address.toLowerCase() !== w.address.toLowerCase()) throw new WalletError('Stored wallet key does not match its address.', 'WALLET_KEY_MISMATCH');
    return await signer.signTypedData(
      { name: EIP712_NAME, version: EIP712_VERSION, chainId: BigInt(chainId), verifyingContract },
      TRANSFER_TYPES,
      { tokenId: BigInt(value.tokenId), to: value.to, price: BigInt(value.price), nonce: BigInt(value.nonce), deadline: BigInt(value.deadline) },
    );
  } finally {
    signer = null; // drop the decrypted key as soon as the signature exists
  }
}

export { TRANSFER_TYPES };

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '../config/prisma.js';
import { getIO } from '../config/socket.js';
import nftService from './nftService.js';
import { sha256 } from './tokenService.js';
import { signPass, assignManualCode } from './qrPassService.js';
import { strictEntry } from '../config/strictEntry.js';
import { generateQRDataUrl } from './qrTicketService.js';
import { applyPhases, assertOnSale, capacityLeft } from './eventToolsService.js';
import { expireStaleHolds, MAX_TICKETS_PER_BOOKING } from './venueService.js';
import { COMPANY_FEES, priceOrder } from './pricingService.js';
import { nextInvoiceNumber } from './invoiceService.js';
import { createRefunds } from './refundService.js';
import { moveOwnership, TransferError } from './transferService.js';
import { sendEmailNotification } from './emailService.js';
import { effectivePermissions } from './orgAccess.js';
import { chainSeatFor } from '../controllers/bookingController.js';

/*
 * Box office: tickets sold in person for cash (outreach teams at a university, a desk at the venue).
 *
 *   Organizer  gives a sales agent (an organization member) a quota for one event: SalesAgent
 *   Agent      sells: the best free seats of a ticket type, paid in cash. The order is SUCCESSFUL at once
 *              (payment method CASH) and its tickets are held by the organization's BOX-OFFICE CUSTODY account,
 *              never by the agent. Each ticket gets a printed gate QR, a manual code and a one-time CLAIM CODE.
 *   Buyer      the paper ticket gets them in. Claiming it (code + their own account) moves the ticket and its NFT
 *              into their own wallet; from then on it is theirs: their QR, transfer, resale, refunds.
 *   Cash       the agent hands the cash in (CashHandIn). A ticket returned at the desk before it is claimed is paid
 *              back in cash (Refund, method CASH). Refunds of an event cancellation are paid at the desk too.
 *
 * An unclaimed ticket can't be resold: the custody account can't sign in. An agent can't claim a ticket they sold.
 */

export class BoxOfficeError extends Error {
  constructor(status, message, code = 'BOX_OFFICE') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const FRONTEND = () => (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const pkr = (n) => `PKR ${Number(n || 0).toLocaleString('en-PK')}`;
// Events are read whole: the on-sale checks and pricing need many of their fields

// ---------------------------------------------------------------------------------------------- codes

// No 0/O, 1/I/L: easy to read off paper and type on a phone
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** A new claim code: 12 characters in three groups, about 59 bits ("K7QM-3XWP-9RTD"). */
export function newClaimCode() {
  const bytes = crypto.randomBytes(12);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}
/** "k7qm 3xwp-9rtd" → "K7QM-3XWP-9RTD" (null if it can't be a code). */
export function normaliseClaimCode(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== 12) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const codeHash = (code) => sha256(`boxoffice:${code}`);
export const claimUrl = (code) => `${FRONTEND()}/claim/${code}`;

/** "0300 123 4567" / "+92 300 1234567" → "+923001234567"; other numbers → their digits with "+". */
export function normalisePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (/^03\d{9}$/.test(digits)) return `+92${digits.slice(1)}`;
  if (/^923\d{9}$/.test(digits)) return `+${digits}`;
  return `+${digits}`;
}

// ---------------------------------------------------------------------------------------------- custody account

/** The organization's box-office custody account (created on first use). It can never sign in. */
export async function custodyUser(companyId, db = prisma) {
  const found = await db.user.findUnique({ where: { boxOfficeCompanyId: companyId } });
  if (found) return found;
  const company = await db.company.findUnique({ where: { id: companyId }, select: { companyName: true } });
  try {
    return await db.user.create({
      data: {
        email: `box-office+${companyId}@ticketledger.invalid`,
        name: `${company?.companyName || 'Organizer'} Box Office`,
        passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
        role: 'CUSTOMER',
        status: 'DEACTIVATED',
        isVerified: true,
        boxOfficeCompanyId: companyId,
      },
    });
  } catch (e) {
    if (e.code !== 'P2002') throw e;
    return db.user.findUnique({ where: { boxOfficeCompanyId: companyId } });
  }
}

// ---------------------------------------------------------------------------------------------- shared views

const seatSort = (a, b) => (a.section.localeCompare(b.section, undefined, { numeric: true })
  || a.row.localeCompare(b.row, undefined, { numeric: true })
  || a.seatNumber.localeCompare(b.seatNumber, undefined, { numeric: true }));

const eventView = (e) => e && ({ id: e.id, name: e.name, venue: e.venue, city: e.city, date: e.date, time: e.time, startsAt: e.startsAt, imageUrl: e.bannerUrl || null });

/** Free seats of each ticket type of an event that a box office could sell now. */
async function freeSeatsByTier(eventId) {
  const rows = await prisma.seat.groupBy({ by: ['tierId'], where: { eventId, status: 'AVAILABLE', wholeTable: false, ticket: null }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.tierId, r._count._all]));
}

/** Cash totals of agents: collected (sales), handed in, still with the agent. */
async function cashOf(agentIds) {
  if (!agentIds.length) return {};
  const [sales, handIns] = await Promise.all([
    prisma.boxOfficeSale.groupBy({ by: ['agentId'], where: { agentId: { in: agentIds } }, _sum: { amount: true, ticketCount: true }, _count: { _all: true } }),
    prisma.cashHandIn.groupBy({ by: ['agentId'], where: { agentId: { in: agentIds } }, _sum: { amount: true } }),
  ]);
  const out = {};
  for (const id of agentIds) {
    const s = sales.find((r) => r.agentId === id);
    const h = handIns.find((r) => r.agentId === id);
    const collected = money(s?._sum.amount);
    const handedIn = money(h?._sum.amount);
    out[id] = { sales: s?._count._all || 0, tickets: s?._sum.ticketCount || 0, collected, handedIn, withAgent: money(collected - handedIn) };
  }
  return out;
}

/** What gets printed for each ticket of a sale. `codes` maps ticketId → raw claim code (only known when issued). */
async function printable(ticketIds, codes, label) {
  const tickets = await prisma.ticket.findMany({
    where: { id: { in: ticketIds } },
    include: { event: { select: { id: true, name: true, venue: true, city: true, date: true, time: true, startsAt: true } }, seat: { include: { tier: { select: { name: true } } } } },
  });
  tickets.sort((a, b) => seatSort(a.seat, b.seat));
  return Promise.all(tickets.map(async (t) => {
    const code = codes[t.id] || null;
    return {
      ticketId: t.id,
      event: t.event,
      seat: { section: t.seat.section, row: t.seat.row, seatNumber: t.seat.seatNumber, kind: t.seat.kind, tierName: t.seat.tier.name },
      price: Number(t.price),
      soldAt: label,
      gateQr: await generateQRDataUrl(signPass(t)),
      manualCode: t.manualCode,
      claimCode: code,
      claimUrl: code ? claimUrl(code) : null,
      claimQr: code ? await generateQRDataUrl(claimUrl(code)) : null,
    };
  }));
}

// ---------------------------------------------------------------------------------------------- agent

/** The agent's own quotas, with what each event has left and what the agent sold. */
/**
 * For the site menu: whether the agent still has selling access, meaning an active quota with tickets left, in the
 * organization they're an active selling member of, for a published event whose sales haven't closed or ended
 * (sales that open later still count).
 * A light check (no seat counts), so the menu can ask on every page load.
 */
export async function deskAccess(user) {
  const member = await prisma.organizationMember.findFirst({ where: { userId: user.id, status: 'ACTIVE' }, select: { companyId: true, role: true, grantedPermissions: true, revokedPermissions: true } });
  if (!member || !effectivePermissions(member.role, member.grantedPermissions, member.revokedPermissions).includes('boxoffice.sell')) return { selling: false };
  const agents = await prisma.salesAgent.findMany({ where: { userId: user.id, active: true, companyId: member.companyId }, include: { event: true } });
  const selling = agents.some((a) => {
    if (a.quota - a.sold <= 0 || a.event.status !== 'PUBLISHED') return false;
    try {
      assertOnSale(a.event);
      return true;
    } catch (e) {
      // Sales not open yet: the quota isn't finished, the page says when selling starts
      return e.code === 'SALES_NOT_OPEN';
    }
  });
  return { selling };
}

export async function myDesk(user) {
  const agents = await prisma.salesAgent.findMany({
    where: { userId: user.id, active: true },
    include: { event: { include: { tiers: { select: { id: true, name: true, price: true }, orderBy: { price: 'asc' } } } } },
    orderBy: { createdAt: 'desc' },
  });
  // Only quotas of the organization the agent is an active member of, with the selling permission
  const member = await prisma.organizationMember.findFirst({ where: { userId: user.id, status: 'ACTIVE' }, select: { companyId: true, role: true, grantedPermissions: true, revokedPermissions: true } });
  const maySell = member && effectivePermissions(member.role, member.grantedPermissions, member.revokedPermissions).includes('boxoffice.sell');
  const mine = maySell ? agents.filter((a) => a.companyId === member.companyId) : [];
  const cash = await cashOf(mine.map((a) => a.id));
  const out = [];
  for (const a of mine) {
    const free = await freeSeatsByTier(a.eventId);
    let onSale = true;
    let closedReason = null;
    try {
      if (a.event.status !== 'PUBLISHED') throw new Error('This event is not on sale.');
      assertOnSale(a.event);
    } catch (e) {
      onSale = false;
      closedReason = e.message;
    }
    out.push({
      agentId: a.id,
      label: a.label,
      quota: a.quota,
      sold: a.sold,
      left: Math.max(0, a.quota - a.sold),
      onSale,
      closedReason,
      event: eventView(a.event),
      tiers: a.event.tiers.filter((t) => !a.tierIds.length || a.tierIds.includes(t.id)).map((t) => ({ id: t.id, name: t.name, price: Number(t.price), free: free[t.id] || 0 })),
      cash: cash[a.id],
    });
  }
  return { desks: out };
}

async function loadAgent(user, agentId) {
  const agent = await prisma.salesAgent.findUnique({ where: { id: String(agentId || '') }, include: { event: true } });
  if (!agent || agent.userId !== user.id) throw new BoxOfficeError(404, 'This selling desk was not found. Ask your organizer to give you a quota.', 'NO_DESK');
  if (!agent.active) throw new BoxOfficeError(403, 'Your organizer paused this selling desk.', 'DESK_PAUSED');
  const member = await prisma.organizationMember.findFirst({ where: { userId: user.id, companyId: agent.companyId, status: 'ACTIVE' }, select: { role: true, grantedPermissions: true, revokedPermissions: true } });
  if (!member || !effectivePermissions(member.role, member.grantedPermissions, member.revokedPermissions).includes('boxoffice.sell')) {
    throw new BoxOfficeError(403, 'You are no longer a sales agent of this organization.', 'NOT_AGENT');
  }
  return agent;
}

function assertSellable(agent, tierId, quantity) {
  const e = agent.event;
  if (e.status !== 'PUBLISHED') throw new BoxOfficeError(409, 'This event is not on sale.', 'NOT_ON_SALE');
  try {
    assertOnSale(e);
  } catch (err) {
    throw new BoxOfficeError(409, err.message, err.code || 'NOT_ON_SALE');
  }
  if (agent.tierIds.length && !agent.tierIds.includes(tierId)) throw new BoxOfficeError(403, 'Your quota doesn’t include this ticket type.', 'TIER_NOT_ALLOWED');
  if (!Number.isInteger(quantity) || quantity < 1) throw new BoxOfficeError(400, 'Choose at least one ticket.');
  if (quantity > MAX_TICKETS_PER_BOOKING) throw new BoxOfficeError(400, `One sale can have at most ${MAX_TICKETS_PER_BOOKING} tickets.`);
  const left = agent.quota - agent.sold;
  if (quantity > left) throw new BoxOfficeError(409, left > 0 ? `Only ${left} ticket${left === 1 ? '' : 's'} left in your quota.` : 'Your quota is used up. Ask your organizer for more.', 'QUOTA');
}

/** The price of a sale (before it is made): ticket prices, fee and tax as at online checkout, no discounts. */
export async function quote(user, { agentId, tierId, quantity }) {
  const agent = await loadAgent(user, agentId);
  const qty = Number(quantity);
  assertSellable(agent, tierId, qty);
  await applyPhases(agent.eventId);
  const tier = await prisma.ticketTier.findFirst({ where: { id: tierId, eventId: agent.eventId } });
  if (!tier) throw new BoxOfficeError(404, 'Ticket type not found.');
  const free = (await freeSeatsByTier(agent.eventId))[tier.id] || 0;
  if (free < qty) throw new BoxOfficeError(409, free ? `Only ${free} ${tier.name} ticket${free === 1 ? '' : 's'} left.` : `${tier.name} is sold out.`, 'SOLD_OUT');
  const company = await prisma.company.findUnique({ where: { id: agent.companyId }, select: COMPANY_FEES });
  const price = priceOrder({ subtotal: money(Number(tier.price) * qty), ticketCount: qty, event: agent.event, company });
  return { tier: { id: tier.id, name: tier.name, price: Number(tier.price) }, quantity: qty, ...price, taxLabel: company?.taxLabel || 'Tax' };
}

/**
 * Sells `quantity` tickets of `tierId` for cash. Seats: the best free ones of the type (section, row, number).
 * Returns the sale and the printable tickets (with their claim codes, shown this once).
 */
export async function sell(user, input) {
  const agent = await loadAgent(user, input.agentId);
  const qty = Number(input.quantity);
  assertSellable(agent, input.tierId, qty);
  const buyerName = String(input.buyerName || '').trim().replace(/\s+/g, ' ');
  if (buyerName.length < 2) throw new BoxOfficeError(400, 'Enter the buyer’s name.', 'BUYER_NAME');
  const buyerPhone = normalisePhone(input.buyerPhone);
  if (!buyerPhone) throw new BoxOfficeError(400, 'Enter the buyer’s mobile number, e.g. 0300 1234567.', 'BUYER_PHONE');
  // Strict entry: printed on the paper ticket; gate staff compare it with the buyer's CNIC
  const buyerIdLast4 = String(input.buyerIdLast4 || '').replace(/\D/g, '');
  if (strictEntry() && !/^\d{4}$/.test(buyerIdLast4)) throw new BoxOfficeError(400, 'Enter the last 4 digits of the buyer’s CNIC: they are printed on the ticket and checked at the gate.', 'BUYER_CNIC');
  const buyerEmail = input.buyerEmail ? String(input.buyerEmail).trim().toLowerCase() : null;
  if (buyerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) throw new BoxOfficeError(400, 'That email address doesn’t look right (or leave it empty).', 'BUYER_EMAIL');

  const event = agent.event;
  await applyPhases(event.id);
  await expireStaleHolds(event.id);
  const tier = await prisma.ticketTier.findFirst({ where: { id: input.tierId, eventId: event.id } });
  if (!tier) throw new BoxOfficeError(404, 'Ticket type not found.');

  // The event's limit per customer applies to one buyer's box-office purchases (by mobile number)
  if (event.maxTicketsPerCustomer) {
    const had = await prisma.boxOfficeSale.aggregate({ where: { eventId: event.id, buyerPhone }, _sum: { ticketCount: true } });
    const already = had._sum.ticketCount || 0;
    if (already + qty > event.maxTicketsPerCustomer) {
      const left = Math.max(0, event.maxTicketsPerCustomer - already);
      throw new BoxOfficeError(409, left ? `This buyer can have ${left} more ticket${left === 1 ? '' : 's'} (limit ${event.maxTicketsPerCustomer} per customer).` : `This buyer already has the most tickets one customer can buy (${event.maxTicketsPerCustomer}).`, 'CUSTOMER_LIMIT');
    }
  }
  if (event.capacityLimit && (await capacityLeft(event)) < qty) throw new BoxOfficeError(409, 'Sorry, this event has reached its capacity.', 'CAPACITY_REACHED');

  const company = await prisma.company.findUnique({ where: { id: agent.companyId }, select: COMPANY_FEES });
  const price = priceOrder({ subtotal: money(Number(tier.price) * qty), ticketCount: qty, event, company });
  const cashReceived = input.cashReceived == null || input.cashReceived === '' ? price.total : money(input.cashReceived);
  if (cashReceived < price.total) throw new BoxOfficeError(400, `The total is ${pkr(price.total)}; the cash received is less.`, 'CASH_SHORT');
  const custody = await custodyUser(agent.companyId);

  // Seats can be taken by an online checkout at the same moment: pick, then claim them conditionally; retry once
  let result = null;
  for (let attempt = 0; attempt < 3 && !result; attempt += 1) {
    const free = await prisma.seat.findMany({ where: { eventId: event.id, tierId: tier.id, status: 'AVAILABLE', wholeTable: false, ticket: null }, select: { id: true, section: true, row: true, seatNumber: true, layoutKey: true, sectionKey: true } });
    if (free.length < qty) throw new BoxOfficeError(409, free.length ? `Only ${free.length} ${tier.name} ticket${free.length === 1 ? '' : 's'} left.` : `${tier.name} is sold out.`, 'SOLD_OUT');
    const seats = free.sort(seatSort).slice(0, qty);
    try {
      result = await prisma.$transaction(async (tx) => {
        const took = await tx.seat.updateMany({ where: { id: { in: seats.map((s) => s.id) }, status: 'AVAILABLE' }, data: { status: 'SOLD', lockedUntil: null, lockedByUserId: null } });
        if (took.count !== seats.length) throw new BoxOfficeError(409, 'retry', 'SEAT_RACE');
        const quotaOk = await tx.salesAgent.updateMany({ where: { id: agent.id, active: true, sold: { lte: agent.quota - qty } }, data: { sold: { increment: qty } } });
        if (!quotaOk.count) throw new BoxOfficeError(409, 'Your quota is used up. Ask your organizer for more.', 'QUOTA');
        const order = await tx.order.create({
          data: {
            userId: custody.id,
            eventId: event.id,
            subtotalAmount: price.subtotal,
            discountAmount: 0,
            groupDiscountAmount: price.groupDiscount,
            serviceFeeAmount: price.serviceFee,
            taxAmount: price.tax,
            taxPercent: price.taxPercent,
            totalAmount: price.total,
            status: 'SUCCESSFUL',
            paymentMethod: 'CASH',
            invoiceNumber: await nextInvoiceNumber(tx),
          },
        });
        const ticketIds = [];
        for (const s of seats) {
          const t = await tx.ticket.create({ data: { chainSeatId: await chainSeatFor(tx, s.id), orderId: order.id, eventId: event.id, seatId: s.id, userId: custody.id, price: tier.price, status: 'ACTIVE' } });
          await assignManualCode(t.id, tx);
          ticketIds.push(t.id);
        }
        await tx.ticketTier.update({ where: { id: tier.id }, data: { availableQuantity: { decrement: qty } } });
        const sale = await tx.boxOfficeSale.create({ data: { companyId: agent.companyId, eventId: event.id, agentId: agent.id, orderId: order.id, buyerName, buyerPhone, buyerEmail, buyerIdLast4: buyerIdLast4 || null, ticketCount: qty, amount: price.total } });
        await tx.order.update({ where: { id: order.id }, data: { paymentTxId: `CASH-${sale.id.slice(0, 8).toUpperCase()}` } });
        const codes = {};
        for (const ticketId of ticketIds) {
          const code = newClaimCode();
          codes[ticketId] = code;
          await tx.boxOfficeClaim.create({ data: { saleId: sale.id, ticketId, codeHash: codeHash(code) } });
        }
        await tx.auditLog.create({ data: { userId: user.id, companyId: agent.companyId, action: 'BOX_OFFICE_SALE', targetType: 'Order', targetId: order.id, details: { saleId: sale.id, agentId: agent.id, label: agent.label, eventId: event.id, tier: tier.name, tickets: qty, amount: price.total, buyerPhoneLast4: buyerPhone.slice(-4) } } });
        return { order, sale, ticketIds, codes, seats };
      });
    } catch (e) {
      if (e.code === 'SEAT_RACE') continue;
      throw e;
    }
  }
  if (!result) throw new BoxOfficeError(409, 'Those seats were just taken online. Please press Sell again.', 'SEAT_RACE');

  // After the sale: seat maps update live, NFTs mint into the box-office wallet (retried in the background on failure)
  const io = getIO();
  if (io) for (const s of result.seats) io.emit('seat:status_change', { eventId: event.id, seatId: s.id, key: s.layoutKey, sectionKey: s.sectionKey, section: s.section, row: s.row, seatNumber: s.seatNumber, status: 'SOLD', lockedUntil: null, lockedByUserId: null });
  setImmediate(() => nftService.batchMintOrderTickets(result.order.id).catch((e) => console.warn('[Box office] mint later:', e.message)));

  const tickets = await printable(result.ticketIds, result.codes, agent.label);
  if (buyerEmail) {
    sendEmailNotification({
      to: buyerEmail,
      subject: `[TicketLedger] Your ${qty === 1 ? 'ticket' : 'tickets'} for ${event.name}`,
      type: 'BOX_OFFICE_SALE',
      title: `Your ${qty === 1 ? 'ticket' : `${qty} tickets`} for ${event.name}`,
      message: `You bought ${qty} × ${tier.name} (${pkr(price.total)}, cash) at ${agent.label}. Your paper ticket gets you in. To keep it safe in your own TicketLedger wallet, claim it with ${qty === 1 ? 'this code' : 'these codes'}: ${tickets.map((t) => t.claimCode).join(', ')}.`,
      action: { label: 'Claim my ticket', url: tickets[0].claimUrl },
    }).catch((e) => console.warn('[Box office email]', e.message));
  }
  return {
    sale: { id: result.sale.id, createdAt: result.sale.createdAt, buyerName, buyerPhone, buyerEmail, buyerIdLast4: buyerIdLast4 || null, ticketCount: qty, amount: price.total, cashReceived, change: money(cashReceived - price.total), invoiceNumber: result.order.invoiceNumber },
    price: { ...price, taxLabel: company?.taxLabel || 'Tax' },
    event: eventView(event),
    tickets,
  };
}

/** The agent's sales for one desk (newest first). */
export async function mySales(user, agentId) {
  const agent = await prisma.salesAgent.findUnique({ where: { id: String(agentId || '') } });
  if (!agent || agent.userId !== user.id) throw new BoxOfficeError(404, 'This selling desk was not found.');
  return salesList({ agentId: agent.id });
}

async function salesList(where, take = 200) {
  const sales = await prisma.boxOfficeSale.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    include: { agent: { select: { label: true, user: { select: { name: true } } } }, claims: { select: { status: true, ticket: { select: { seat: { select: { section: true, row: true, seatNumber: true, tier: { select: { name: true } } } } } } } } },
  });
  const events = await prisma.event.findMany({ where: { id: { in: [...new Set(sales.map((s) => s.eventId))] } }, select: { id: true, name: true } });
  return {
    sales: sales.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      event: events.find((e) => e.id === s.eventId) || null,
      agent: { label: s.agent.label, name: s.agent.user.name },
      buyerName: s.buyerName,
      buyerPhone: s.buyerPhone,
      buyerEmail: s.buyerEmail,
      ticketCount: s.ticketCount,
      amount: Number(s.amount),
      claimed: s.claims.filter((c) => c.status === 'CLAIMED').length,
      refunded: s.claims.filter((c) => c.status === 'REFUNDED').length,
      seats: s.claims.map((c) => ({ tierName: c.ticket.seat.tier.name, section: c.ticket.seat.section, row: c.ticket.seat.row, seatNumber: c.ticket.seat.seatNumber, status: c.status })),
    })),
  };
}

/**
 * Prints a sale's tickets again (lost or damaged printout). Unclaimed tickets get NEW claim codes: the old ones stop
 * working, so a printout that went missing can't be claimed by someone else. Claimed or refunded tickets are left out.
 * The seller, or a box-office manager of the organization.
 */
export async function reprint(user, saleId, ctx = null) {
  const sale = await prisma.boxOfficeSale.findUnique({ where: { id: String(saleId || '') }, include: { agent: true, claims: true } });
  const manager = ctx && (ctx.superAdmin || ctx.permissions.has('boxoffice.manage')) && ctx.companyId === sale?.companyId;
  if (!sale || (sale.agent.userId !== user.id && !manager)) throw new BoxOfficeError(404, 'Sale not found.');
  const open = sale.claims.filter((c) => c.status === 'UNCLAIMED');
  if (!open.length) throw new BoxOfficeError(409, 'Every ticket of this sale was already claimed or returned, so there is nothing to print.', 'NOTHING_TO_PRINT');
  const codes = {};
  await prisma.$transaction(async (tx) => {
    for (const c of open) {
      const code = newClaimCode();
      codes[c.ticketId] = code;
      await tx.boxOfficeClaim.update({ where: { id: c.id }, data: { codeHash: codeHash(code), reprints: { increment: 1 } } });
    }
    await tx.auditLog.create({ data: { userId: user.id, companyId: sale.companyId, action: 'BOX_OFFICE_REPRINT', targetType: 'BoxOfficeSale', targetId: sale.id, details: { tickets: open.length } } });
  });
  const event = await prisma.event.findUnique({ where: { id: sale.eventId } });
  return { sale: { id: sale.id, buyerName: sale.buyerName, buyerPhone: sale.buyerPhone, buyerIdLast4: sale.buyerIdLast4, ticketCount: sale.ticketCount, amount: Number(sale.amount), createdAt: sale.createdAt }, event: eventView(event), tickets: await printable(open.map((c) => c.ticketId), codes, sale.agent.label) };
}

// ---------------------------------------------------------------------------------------------- claim (buyer)

async function findClaim(rawCode) {
  const code = normaliseClaimCode(rawCode);
  if (!code) throw new BoxOfficeError(400, 'A claim code has 12 letters and numbers, like K7QM-3XWP-9RTD.', 'BAD_CODE');
  const claim = await prisma.boxOfficeClaim.findUnique({
    where: { codeHash: codeHash(code) },
    include: { sale: { include: { agent: { select: { label: true, userId: true } } } }, ticket: { include: { event: { select: { id: true, name: true, venue: true, city: true, date: true, time: true, startsAt: true, bannerUrl: true, status: true } }, seat: { include: { tier: { select: { name: true } } } } } } },
  });
  if (!claim) throw new BoxOfficeError(404, 'We couldn’t find a ticket with this code. Check the code on your paper ticket (it may have been reprinted with a new code).', 'CODE_NOT_FOUND');
  return claim;
}

/** What a claim code is for (no sign-in needed to look). Never shows the buyer's details. */
export async function previewClaim(rawCode) {
  const c = await findClaim(rawCode);
  return {
    status: c.status,
    event: eventView(c.ticket.event),
    eventCancelled: c.ticket.event.status === 'CANCELLED',
    seat: { tierName: c.ticket.seat.tier.name, section: c.ticket.seat.section, row: c.ticket.seat.row, seatNumber: c.ticket.seat.seatNumber, kind: c.ticket.seat.kind },
    soldAt: c.sale.agent.label,
    price: Number(c.ticket.price),
  };
}

/** Moves the ticket (and its NFT) from the box-office account into the signed-in buyer's own account. */
export async function claimTicket(user, rawCode) {
  const c = await findClaim(rawCode);
  if (c.status === 'CLAIMED') throw new BoxOfficeError(410, c.claimedById === user.id ? 'You already claimed this ticket. It’s in your wallet.' : 'This ticket was already claimed by another account.', 'ALREADY_CLAIMED');
  if (c.status === 'REFUNDED') throw new BoxOfficeError(410, 'This ticket was returned and paid back, so it can’t be claimed.', 'REFUNDED');
  if (user.boxOfficeCompanyId) throw new BoxOfficeError(403, 'This account can’t claim tickets.');
  if (c.sale.agent.userId === user.id) throw new BoxOfficeError(403, 'You sold this ticket, so you can’t claim it. The buyer claims it with their own account.', 'SELLER_CLAIM');
  const holder = await prisma.user.findUnique({ where: { id: c.ticket.userId }, select: { boxOfficeCompanyId: true } });
  if (holder?.boxOfficeCompanyId !== c.sale.companyId) throw new BoxOfficeError(409, 'This ticket is no longer held by the box office.', 'NOT_IN_CUSTODY');
  try {
    await moveOwnership({
      ticketId: c.ticketId,
      fromUserId: c.ticket.userId,
      toUserId: user.id,
      untilEnd: true,
      onCommit: async (tx) => {
        const done = await tx.boxOfficeClaim.updateMany({ where: { id: c.id, status: 'UNCLAIMED' }, data: { status: 'CLAIMED', claimedById: user.id, claimedAt: new Date() } });
        if (!done.count) throw new TransferError(409, 'This ticket was claimed a moment ago.', 'ALREADY_CLAIMED');
      },
    });
  } catch (e) {
    if (e instanceof TransferError) {
      const friendly = { NFT_PENDING: 'Your ticket is still being registered on the blockchain. Please try again in a few minutes.', EVENT_ENDED: 'This event has ended or was cancelled, so the ticket can no longer be claimed.' };
      throw new BoxOfficeError(e.status, friendly[e.code] || e.message, e.code);
    }
    throw e;
  }
  await prisma.notification.create({ data: { userId: user.id, type: 'TICKET_RECEIVED', title: `🎟️ Your ticket for ${c.ticket.event.name} is in your wallet`, message: `${c.ticket.seat.tier.name} · bought at ${c.sale.agent.label}. Use the QR in your wallet from now on: the paper ticket's QR no longer works.`, link: '/wallet' } }).catch(() => {});
  return { claimed: true, ticketId: c.ticketId, event: eventView(c.ticket.event) };
}

// ---------------------------------------------------------------------------------------------- manager

const scopeEvents = (ctx) => (ctx.eventScoped ? { id: { in: ctx.eventIds || [] } } : {});
function assertEventInScope(ctx, event) {
  if (!event || event.companyId !== ctx.companyId) throw new BoxOfficeError(404, 'Event not found.');
  if (ctx.eventScoped && !(ctx.eventIds || []).includes(event.id)) throw new BoxOfficeError(403, 'You can only manage the box office of events you are assigned to.');
}

/** Everything the box-office page shows: events, agents with their cash, people who can be agents, totals. */
export async function overview(ctx) {
  // Events that are on sale, or could be again (paused); past and cancelled ones only through their existing desks
  const events = await prisma.event.findMany({
    where: { companyId: ctx.companyId, status: { in: ['PUBLISHED', 'PAUSED'] }, ...scopeEvents(ctx) },
    include: { tiers: { select: { id: true, name: true, price: true }, orderBy: { price: 'asc' } } },
    orderBy: { date: 'asc' },
  });
  const agents = await prisma.salesAgent.findMany({ where: { companyId: ctx.companyId, ...(ctx.eventScoped ? { eventId: { in: ctx.eventIds || [] } } : {}) }, include: { user: { select: { id: true, name: true, email: true } }, event: { select: { id: true, name: true } } }, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }] });
  const cash = await cashOf(agents.map((a) => a.id));
  const members = await prisma.organizationMember.findMany({ where: { companyId: ctx.companyId, status: 'ACTIVE' }, include: { user: { select: { id: true, name: true, email: true } } } });
  const sellers = members
    .filter((m) => effectivePermissions(m.role, m.grantedPermissions, m.revokedPermissions).includes('boxoffice.sell'))
    .map((m) => ({ userId: m.user.id, name: m.user.name, email: m.user.email, role: m.role }));
  const pendingRefunds = await prisma.refund.count({ where: { method: 'CASH', status: { in: ['PENDING', 'FAILED'] }, event: { companyId: ctx.companyId, ...scopeEvents(ctx) } } });
  const freeByEvent = {};
  for (const e of events) freeByEvent[e.id] = await freeSeatsByTier(e.id);
  const rows = agents.map((a) => ({ id: a.id, label: a.label, quota: a.quota, sold: a.sold, left: Math.max(0, a.quota - a.sold), tierIds: a.tierIds, active: a.active, event: a.event, user: a.user, cash: cash[a.id], createdAt: a.createdAt }));
  return {
    events: events.map((e) => ({ ...eventView(e), status: e.status, tiers: e.tiers.map((t) => ({ id: t.id, name: t.name, price: Number(t.price), free: freeByEvent[e.id][t.id] || 0 })) })),
    agents: rows,
    sellers,
    pendingRefunds,
    totals: {
      tickets: rows.reduce((n, r) => n + (r.cash?.tickets || 0), 0),
      collected: money(rows.reduce((n, r) => n + (r.cash?.collected || 0), 0)),
      handedIn: money(rows.reduce((n, r) => n + (r.cash?.handedIn || 0), 0)),
      withAgents: money(rows.reduce((n, r) => n + (r.cash?.withAgent || 0), 0)),
    },
  };
}

/** Gives a member a quota for one event (or changes the quota they have there). */
export async function saveAgent(req, ctx, input) {
  const event = await prisma.event.findUnique({ where: { id: String(input.eventId || '') }, select: { id: true, companyId: true, name: true } });
  assertEventInScope(ctx, event);
  const member = await prisma.organizationMember.findFirst({ where: { companyId: ctx.companyId, userId: String(input.userId || ''), status: 'ACTIVE' }, include: { user: { select: { name: true } } } });
  if (!member) throw new BoxOfficeError(404, 'Choose an active member of your organization.', 'NOT_MEMBER');
  if (!effectivePermissions(member.role, member.grantedPermissions, member.revokedPermissions).includes('boxoffice.sell')) {
    throw new BoxOfficeError(409, `${member.user.name} can’t sell tickets in their role. Give them the Sales Agent role (Team page) first.`, 'NO_SELL_PERMISSION');
  }
  const quota = Number(input.quota);
  if (!Number.isInteger(quota) || quota < 1 || quota > 5000) throw new BoxOfficeError(400, 'The quota must be a whole number from 1 to 5,000.', 'QUOTA');
  const label = String(input.label || '').trim().slice(0, 80);
  if (label.length < 2) throw new BoxOfficeError(400, 'Say where they will sell, e.g. “Bahria University, Islamabad”.', 'LABEL');
  const tierIds = [...new Set((input.tierIds || []).map(String))];
  if (tierIds.length) {
    const ok = await prisma.ticketTier.count({ where: { id: { in: tierIds }, eventId: event.id } });
    if (ok !== tierIds.length) throw new BoxOfficeError(400, 'One of the ticket types is not part of this event.');
  }
  const existing = await prisma.salesAgent.findUnique({ where: { eventId_userId: { eventId: event.id, userId: member.userId } } });
  if (existing && quota < existing.sold) throw new BoxOfficeError(409, `${member.user.name} already sold ${existing.sold} tickets here; the quota can’t be lower than that.`, 'QUOTA_BELOW_SOLD');
  const data = { label, quota, tierIds, active: true };
  const agent = existing
    ? await prisma.salesAgent.update({ where: { id: existing.id }, data })
    : await prisma.salesAgent.create({ data: { ...data, companyId: ctx.companyId, eventId: event.id, userId: member.userId, createdById: req.user.id } });
  await prisma.auditLog.create({ data: { userId: req.user.id, companyId: ctx.companyId, action: existing ? 'BOX_OFFICE_AGENT_CHANGED' : 'BOX_OFFICE_AGENT_ADDED', targetType: 'SalesAgent', targetId: agent.id, details: { eventId: event.id, agentUserId: member.userId, quota, label, tierIds } } });
  if (!existing) {
    await prisma.notification.create({ data: { userId: member.userId, type: 'BOX_OFFICE_QUOTA', title: `You can sell ${quota} tickets for ${event.name}`, message: `Selling desk: ${label}. Open “Sell tickets” to start.`, link: '/box-office/sell' } }).catch(() => {});
  }
  return { id: agent.id, created: !existing };
}

/** Pause / resume a desk, or change its quota or place. */
export async function updateAgent(req, ctx, agentId, input) {
  const agent = await prisma.salesAgent.findUnique({ where: { id: String(agentId) }, include: { event: { select: { id: true, companyId: true } } } });
  if (!agent) throw new BoxOfficeError(404, 'Sales agent not found.');
  assertEventInScope(ctx, agent.event);
  const data = {};
  if (input.active !== undefined) data.active = Boolean(input.active);
  if (input.quota !== undefined) {
    const q = Number(input.quota);
    if (!Number.isInteger(q) || q < agent.sold || q > 5000) throw new BoxOfficeError(400, `The quota must be at least ${agent.sold} (already sold) and at most 5,000.`, 'QUOTA');
    data.quota = q;
  }
  if (input.label !== undefined) {
    const l = String(input.label).trim().slice(0, 80);
    if (l.length < 2) throw new BoxOfficeError(400, 'Say where they sell.');
    data.label = l;
  }
  await prisma.salesAgent.update({ where: { id: agent.id }, data });
  await prisma.auditLog.create({ data: { userId: req.user.id, companyId: ctx.companyId, action: 'BOX_OFFICE_AGENT_CHANGED', targetType: 'SalesAgent', targetId: agent.id, details: data } });
  return { ok: true };
}

export async function companySales(ctx, { eventId, agentId } = {}) {
  const where = { companyId: ctx.companyId };
  if (agentId) where.agentId = String(agentId);
  if (ctx.eventScoped) {
    const allowed = ctx.eventIds || [];
    where.eventId = eventId ? (allowed.includes(eventId) ? eventId : '__none__') : { in: allowed };
  } else if (eventId) where.eventId = String(eventId);
  return salesList(where, 500);
}

/** Cash an agent handed in. */
export async function recordHandIn(req, ctx, agentId, input) {
  const agent = await prisma.salesAgent.findUnique({ where: { id: String(agentId) }, include: { event: { select: { id: true, companyId: true } }, user: { select: { name: true } } } });
  if (!agent) throw new BoxOfficeError(404, 'Sales agent not found.');
  assertEventInScope(ctx, agent.event);
  const amount = money(input.amount);
  if (!(amount > 0)) throw new BoxOfficeError(400, 'Enter the amount handed in.');
  const owed = (await cashOf([agent.id]))[agent.id].withAgent;
  if (amount > owed) throw new BoxOfficeError(409, `${agent.user.name} holds ${pkr(owed)}; the amount can’t be more than that.`, 'TOO_MUCH');
  const h = await prisma.cashHandIn.create({ data: { agentId: agent.id, amount, receivedById: req.user.id, note: input.note ? String(input.note).slice(0, 200) : null } });
  await prisma.auditLog.create({ data: { userId: req.user.id, companyId: ctx.companyId, action: 'BOX_OFFICE_CASH_HANDED_IN', targetType: 'SalesAgent', targetId: agent.id, details: { amount, handInId: h.id } } });
  return { id: h.id, amount, stillWithAgent: money(owed - amount) };
}

/** A ticket at the desk, found by its claim code or manual code: what it is and what can be done with it. */
export async function lookup(ctx, raw) {
  const code = normaliseClaimCode(raw);
  let claim = code ? await prisma.boxOfficeClaim.findUnique({ where: { codeHash: codeHash(code) } }) : null;
  if (!claim) {
    const manual = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^TL/, '');
    if (manual.length === 8) {
      const t = await prisma.ticket.findUnique({ where: { manualCode: `TL-${manual.slice(0, 4)}-${manual.slice(4)}` }, select: { id: true } });
      if (t) claim = await prisma.boxOfficeClaim.findUnique({ where: { ticketId: t.id } });
    }
  }
  if (!claim) throw new BoxOfficeError(404, 'No box-office ticket has this code. Type the claim code or the code under the QR.', 'CODE_NOT_FOUND');
  const full = await prisma.boxOfficeClaim.findUnique({ where: { id: claim.id }, include: { sale: { include: { agent: { select: { label: true, user: { select: { name: true } } } } } }, ticket: { include: { event: { select: { id: true, name: true, companyId: true, status: true, date: true, time: true, startsAt: true, endsAt: true, venue: true, city: true } }, seat: { include: { tier: { select: { name: true } } } }, refund: true } } } });
  assertEventInScope(ctx, full.ticket.event);
  const canRefund = full.status === 'UNCLAIMED' && full.ticket.status === 'ACTIVE' && !full.ticket.refund;
  return {
    claimId: full.id,
    ticketId: full.ticketId,
    status: full.status,
    ticketStatus: full.ticket.status,
    event: eventView(full.ticket.event),
    seat: { tierName: full.ticket.seat.tier.name, section: full.ticket.seat.section, row: full.ticket.seat.row, seatNumber: full.ticket.seat.seatNumber },
    price: Number(full.ticket.price),
    sale: { id: full.saleId, buyerName: full.sale.buyerName, buyerPhone: full.sale.buyerPhone, soldAt: full.sale.agent.label, soldBy: full.sale.agent.user.name, createdAt: full.sale.createdAt },
    refund: full.ticket.refund ? { id: full.ticket.refund.id, status: full.ticket.refund.status, amount: Number(full.ticket.refund.amount) } : null,
    canRefund,
    whyNot: canRefund ? null
      : full.status === 'CLAIMED' ? 'The buyer claimed this ticket into their own account, so it’s theirs now. They can resell it on TicketLedger, or get money back if the event is cancelled.'
        : full.status === 'REFUNDED' || full.ticket.refund ? 'This ticket was already returned.'
          : full.ticket.status === 'SCANNED' ? 'This ticket was already used at the gate.'
            : `This ticket is ${String(full.ticket.status).toLowerCase()}.`,
  };
}

/** A returned, unclaimed ticket: cancelled (QR and NFT stop working) and its face value paid back in cash now. */
export async function deskRefund(req, ctx, claimId, input = {}) {
  const claim = await prisma.boxOfficeClaim.findUnique({ where: { id: String(claimId) }, include: { ticket: { include: { order: true, event: { select: { id: true, companyId: true, name: true } } } } } });
  if (!claim) throw new BoxOfficeError(404, 'Ticket not found.');
  assertEventInScope(ctx, claim.ticket.event);
  if (claim.status !== 'UNCLAIMED') throw new BoxOfficeError(409, claim.status === 'CLAIMED' ? 'The buyer claimed this ticket into their own account, so it can’t be returned at the desk.' : 'This ticket was already returned.', 'NOT_RETURNABLE');
  if (claim.ticket.status !== 'ACTIVE') throw new BoxOfficeError(409, claim.ticket.status === 'SCANNED' ? 'This ticket was already used at the gate.' : 'This ticket can no longer be returned.', 'NOT_RETURNABLE');
  const refund = await prisma.$transaction(async (tx) => {
    const done = await tx.boxOfficeClaim.updateMany({ where: { id: claim.id, status: 'UNCLAIMED' }, data: { status: 'REFUNDED' } });
    if (!done.count) throw new BoxOfficeError(409, 'This ticket changed a moment ago. Look it up again.');
    const [r] = await createRefunds(tx, [claim.ticket], 'BOX_OFFICE');
    if (!r) throw new BoxOfficeError(409, 'This ticket was already refunded.');
    const paid = await tx.refund.update({ where: { id: r.id }, data: { status: 'SUCCEEDED', providerRef: `CASH-DESK-${r.id.slice(0, 6).toUpperCase()}`, processedAt: new Date(), failureReason: null } });
    await tx.auditLog.create({ data: { userId: req.user.id, companyId: ctx.companyId, action: 'BOX_OFFICE_DESK_REFUND', targetType: 'Ticket', targetId: claim.ticketId, details: { refundId: r.id, amount: Number(r.amount), note: input.note ? String(input.note).slice(0, 200) : null } } });
    return paid;
  });
  return { refundId: refund.id, amount: Number(refund.amount), reference: refund.providerRef };
}

/** Cash refunds still to pay (event cancelled or rescheduled): box-office tickets get their money back at the desk. */
export async function cashRefunds(ctx) {
  const rows = await prisma.refund.findMany({
    where: { method: 'CASH', event: { companyId: ctx.companyId, ...scopeEvents(ctx) } },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    take: 300,
    include: { event: { select: { id: true, name: true } }, user: { select: { name: true, email: true, boxOfficeCompanyId: true } }, ticket: { select: { manualCode: true, seat: { select: { section: true, row: true, seatNumber: true, tier: { select: { name: true } } } }, boxOfficeClaim: { select: { status: true, sale: { select: { buyerName: true, buyerPhone: true } } } } } } },
  });
  return {
    refunds: rows.map((r) => ({
      id: r.id,
      status: r.status,
      amount: Number(r.amount),
      reason: r.reason,
      createdAt: r.createdAt,
      processedAt: r.processedAt,
      reference: r.providerRef,
      event: r.event,
      seat: r.ticket?.seat ? { tierName: r.ticket.seat.tier.name, section: r.ticket.seat.section, row: r.ticket.seat.row, seatNumber: r.ticket.seat.seatNumber } : null,
      manualCode: r.ticket?.manualCode || null,
      // Who to pay: the account that claimed it, or (unclaimed) whoever brings the paper ticket
      payTo: r.user?.boxOfficeCompanyId ? { kind: 'PAPER', name: r.ticket?.boxOfficeClaim?.sale?.buyerName || null, phone: r.ticket?.boxOfficeClaim?.sale?.buyerPhone || null } : { kind: 'ACCOUNT', name: r.user?.name, email: r.user?.email },
    })),
  };
}

/** Marks a cash refund as paid out at the desk. */
export async function markCashRefundPaid(req, ctx, refundId, input = {}) {
  const r = await prisma.refund.findUnique({ where: { id: String(refundId) }, include: { event: { select: { id: true, companyId: true } } } });
  if (!r || r.method !== 'CASH') throw new BoxOfficeError(404, 'Cash refund not found.');
  assertEventInScope(ctx, r.event);
  if (r.status === 'SUCCEEDED') throw new BoxOfficeError(409, 'This refund was already paid.');
  const ref = `CASH-DESK-${r.id.slice(0, 6).toUpperCase()}`;
  await prisma.$transaction(async (tx) => {
    await tx.refund.update({ where: { id: r.id }, data: { status: 'SUCCEEDED', providerRef: ref, processedAt: new Date(), failureReason: null } });
    await tx.boxOfficeClaim.updateMany({ where: { ticketId: r.ticketId, status: 'UNCLAIMED' }, data: { status: 'REFUNDED' } });
    await tx.auditLog.create({ data: { userId: req.user.id, companyId: ctx.companyId, action: 'BOX_OFFICE_CASH_REFUND_PAID', targetType: 'Refund', targetId: r.id, details: { amount: Number(r.amount), note: input.note ? String(input.note).slice(0, 200) : null } } });
  });
  const holder = await prisma.user.findUnique({ where: { id: r.userId }, select: { boxOfficeCompanyId: true } });
  if (!holder?.boxOfficeCompanyId) {
    await prisma.notification.create({ data: { userId: r.userId, type: 'REFUND_SENT', title: `Cash refund paid: ${pkr(r.amount)}`, message: `Your refund was paid in cash at the box office (ref ${ref}).`, link: '/my-bookings' } }).catch(() => {});
  }
  return { reference: ref };
}


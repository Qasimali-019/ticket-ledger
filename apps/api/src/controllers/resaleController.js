import { z } from 'zod';
import { breakdown, currentResaleFeePercent, myResaleEarnings, saveMyAccount } from '../services/sellerPayoutService.js';
import { testCheckoutAllowed } from '../services/payments/config.js';
import crypto from 'crypto';
import prisma from '../config/prisma.js';
import { moveRefusal } from '../services/eventTiming.js';
import behaviorService, { BEHAVIOR_ACTIONS } from '../services/behaviorService.js';
import { confirmPurchase, myPurchases, ResaleError, startPurchase } from '../services/resaleService.js';
import { closeOffers, declineOffer, myOffers, offerNext } from '../services/waitlistService.js';

// Schemas
const listTicketSchema = z.object({
  ticketId: z.string().uuid('Invalid ticket ID'),
  resalePrice: z.number().positive('Resale price must be greater than 0'),
});

/**
 * 1. List an owned ticket for secondary resale with anti-scalping price ceiling
 */
export const listTicketForResale = async (req, res) => {
  try {
    const { ticketId, resalePrice } = listTicketSchema.parse(req.body);
    const userId = req.user.id;

    // Fetch ticket with event and seats
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: {
        event: true,
        seat: {
          include: { tier: true },
        },
        resaleListings: {
          where: { status: { in: ['ACTIVE', 'PAUSED'] } },
        },
      },
    });

    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }

    // Postponed or cancelled events can't be resold (buyers wouldn't know the date)
    if (ticket.event.postponedAt || ['CANCELLED', 'COMPLETED'].includes(ticket.event.status)) {
      return res.status(409).json({
        success: false,
        message: ticket.event.postponedAt
          ? 'This event is postponed. You can list your ticket once the new date is announced, or get a refund instead.'
          : `This event is ${ticket.event.status.toLowerCase()}, so its tickets can’t be resold.`,
      });
    }

    // Only before the event starts (eventTiming.js)
    const timing = moveRefusal(ticket.event, 'resold');
    if (timing) return res.status(409).json({ success: false, code: 'EVENT_STARTED_OR_ENDED', message: timing });

    // Verify ownership
    if (ticket.userId !== userId) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not own this ticket.',
      });
    }

    // Verify ticket is active (cannot resell scanned, resold, or cancelled tickets)
    if (ticket.status !== 'ACTIVE') {
      return res.status(400).json({
        success: false,
        message: `Cannot resell ticket with status '${ticket.status}'. Only active, unscanned tickets can be listed.`,
      });
    }

    // Check if already listed
    if (ticket.resaleListings && ticket.resaleListings.length > 0) {
      return res.status(409).json({
        success: false,
        message: ticket.resaleListings[0].status === 'PAUSED'
          ? 'This ticket’s listing was paused because the event moved. Relist it from My listings.'
          : 'This ticket is already actively listed on the secondary marketplace.',
      });
    }

    // Anti-Scalping Ceiling Check: Max 110% of primary original price
    const originalPrice = Number(ticket.price);
    const maxResalePrice = Math.floor(originalPrice * 1.10);

    if (resalePrice > maxResalePrice) {
      return res.status(400).json({
        success: false,
        message: `Anti-scalping violation: Maximum allowed resale price is Rs. ${maxResalePrice.toLocaleString()} (110% of original price Rs. ${originalPrice.toLocaleString()}). The blockchain contract also rejects any resale above this cap.`,
        data: {
          originalPrice,
          maxResalePrice,
          attemptedPrice: resalePrice,
        },
      });
    }

    // Create active Resale Listing. The resale fee in force now is fixed on the listing: the seller is told what
    // they will receive, and a later change of the fee setting does not change it.
    const feePercent = await currentResaleFeePercent();
    const listing = await prisma.resaleListing.create({
      data: {
        ticketId: ticket.id,
        sellerId: userId,
        originalPrice,
        resalePrice,
        maxResalePrice,
        feePercent,
        status: 'ACTIVE',
      },
      include: {
        ticket: {
          include: {
            seat: { include: { tier: true } },
            event: true,
          },
        },
      },
    });

    // Log Audit and Behavior
    await prisma.auditLog.create({
      data: {
        userId,
        action: 'TICKET_LISTED_FOR_RESALE',
        targetType: 'ResaleListing',
        targetId: listing.id,
        details: {
          ticketId: ticket.id,
          originalPrice,
          resalePrice,
          maxResalePrice,
        },
      },
    });

    // Notify Waitlist users for this event
    try {
      const waitlistEntries = await prisma.waitlist.findMany({
        where: { eventId: ticket.eventId },
      });

      if (waitlistEntries.length > 0) {
        const targetWaitlist = waitlistEntries.filter((w) => w.userId !== userId);
        if (targetWaitlist.length > 0) {
          await prisma.notification.createMany({
            data: targetWaitlist.map((w) => ({
              userId: w.userId,
              type: 'RESALE_TICKET_AVAILABLE',
              title: '🎟️ Resale Ticket Available!',
              message: `A resale ticket is now available for ${ticket.event.name} (Tier: ${ticket.seat.tier.name}) at Rs. ${resalePrice.toLocaleString()}!`,
            })),
          });

          await prisma.waitlist.updateMany({
            where: {
              id: { in: targetWaitlist.map((w) => w.id) },
            },
            data: { notified: true },
          });
        }
      }
    } catch (notifyErr) {
      console.error('Failed to notify waitlist users:', notifyErr);
    }

    // Module 13: Track resale_attempted
    behaviorService.trackBehavior({
      req,
      userId,
      action: BEHAVIOR_ACTIONS.RESALE_ATTEMPTED,
      eventId: ticket.eventId,
      metadata: {
        ticketId,
        resalePrice,
        originalPrice: Number(ticket.price),
      },
    });

    await prisma.notification.create({
      data: {
        userId: req.user.id,
        type: 'RESALE_LISTED',
        title: `Ticket listed for resale: ${ticket.event.name}`,
        message: `Your ${ticket.seat.tier.name} ticket is listed on TicketLedger fan resale for Rs. ${resalePrice.toLocaleString()}. You’ll be notified when it sells.`,
      },
    });

    // Waitlisted customers get first access, one at a time (services/waitlistService.js)
    await offerNext(listing.id).catch((e) => console.warn('[waitlist] offer failed:', e.message));
    return res.status(201).json({
      success: true,
      message: (() => {
        const b = breakdown(resalePrice, feePercent);
        return `Ticket listed for Rs. ${resalePrice.toLocaleString()}, within the 110% cap.${b.fee > 0 ? ` If it sells you receive Rs. ${b.sellerReceives.toLocaleString()} (after the ${b.feePercent}% resale fee).` : ''} Waitlisted fans get first access.`;
      })(),
      data: { listing: { ...listing, ...breakdown(resalePrice, feePercent) } },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, message: error.errors[0]?.message });
    }
    console.error('Error listing ticket for resale:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 2. Cancel an active resale listing
 */
export const cancelResaleListing = async (req, res) => {
  try {
    const { listingId } = req.params;
    const userId = req.user.id;

    const listing = await prisma.resaleListing.findUnique({
      where: { id: listingId },
    });

    if (!listing) {
      return res.status(404).json({ success: false, message: 'Resale listing not found' });
    }

    if (listing.sellerId !== userId && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Access denied to this listing' });
    }

    if (!['ACTIVE', 'PAUSED'].includes(listing.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel listing with status '${listing.status}'.`,
      });
    }

    // Not while a buyer is paying for it
    const buying = await prisma.resalePurchase.findFirst({ where: { listingId, status: { in: ['PENDING_PAYMENT', 'PAID', 'TRANSFERRING'] } }, select: { id: true } });
    if (buying) return res.status(409).json({ success: false, code: 'PURCHASE_IN_PROGRESS', message: 'A buyer is paying for this ticket right now, so the listing cannot be cancelled now.' });
    const updated = await prisma.resaleListing.update({
      where: { id: listingId },
      data: { status: 'CANCELLED' },
    });
    await closeOffers(listingId);

    await prisma.notification.create({
      data: {
        userId: req.user.id,
        type: 'RESALE_CANCELLED',
        title: 'Resale listing cancelled',
        message: 'Your resale listing was cancelled and the ticket is back in your wallet as an active pass.',
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Resale listing cancelled. Ticket returned to your active passes.',
      data: { listing: updated },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 3. Discover all active verified resale tickets
 */
export const getMarketListings = async (req, res) => {
  try {
    const { eventId, city, maxPrice, search } = req.query;

    // Only listings for events that have not ended (end time, else 3 hours after the start, else the day after the
    // date: eventTiming's fallbacks): a past event's tickets are never on the market
    const now = new Date();
    const whereClause = {
      status: 'ACTIVE',
      ticket: {
        status: 'ACTIVE',
        event: {
          status: 'PUBLISHED',
          OR: [
            { endsAt: { gt: now } },
            { endsAt: null, startsAt: { gt: new Date(now.getTime() - 3 * 3_600_000) } },
            { endsAt: null, startsAt: null, date: { gte: new Date(now.getTime() - 86_400_000) } },
          ],
        },
      },
    };

    if (eventId) {
      whereClause.ticket.eventId = eventId;
    }

    if (city) {
      whereClause.ticket.event = { ...whereClause.ticket.event, city };
    }

    if (maxPrice) {
      whereClause.resalePrice = { lte: parseFloat(maxPrice) };
    }

    if (search) {
      whereClause.ticket.event = {
        ...whereClause.ticket.event,
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { venue: { contains: search, mode: 'insensitive' } },
        ],
      };
    }

    const listings = await prisma.resaleListing.findMany({
      where: whereClause,
      include: {
        seller: {
          select: { id: true, name: true, city: true },
        },
        ticket: {
          include: {
            event: {
              select: {
                id: true,
                name: true,
                venue: true,
                city: true,
                date: true,
                time: true,
                type: true,
                bannerUrl: true,
              },
            },
            seat: {
              include: {
                tier: { select: { id: true, name: true, price: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const formatted = listings.map((l) => {
      const orig = Number(l.originalPrice);
      const resPrice = Number(l.resalePrice);
      const markupPercent = Math.round(((resPrice - orig) / orig) * 100);

      return {
        id: l.id,
        resalePrice: resPrice,
        originalPrice: orig,
        maxAllowedCeiling: Number(l.maxResalePrice),
        markupPercent,
        status: l.status,
        seller: l.seller,
        event: l.ticket.event,
        seat: {
          id: l.ticket.seat.id,
          section: l.ticket.seat.section,
          row: l.ticket.seat.row,
          seatNumber: l.ticket.seat.seatNumber,
          tierName: l.ticket.seat.tier.name,
        },
        blockchain: {
          tokenId: l.ticket.tokenId,
          contractAddress: l.ticket.contractAddress,
          txHash: l.ticket.txHash,
        },
        createdAt: l.createdAt,
      };
    });

    // Module 13: Track resale_viewed
    behaviorService.trackBehavior({
      req,
      action: BEHAVIOR_ACTIONS.RESALE_VIEWED,
      eventId: eventId || null,
      metadata: {
        city: city || null,
        activeListingsCount: formatted.length,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        totalActiveListings: formatted.length,
        antiScalpingPolicy: 'Resale prices are capped at 110% of face value: checked when listing, and enforced by the TicketLedgerNFT contract on every on-chain resale transfer',
        listings: formatted,
      },
    });
  } catch (error) {
    console.error('Error fetching market listings:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. Retrieve logged-in seller's own listings
 */
export const getMyListings = async (req, res) => {
  try {
    const userId = req.user.id;

    const listings = await prisma.resaleListing.findMany({
      where: { sellerId: userId },
      include: {
        ticket: {
          include: {
            event: true,
            seat: { include: { tier: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({
      success: true,
      data: { listings: listings.map((l) => ({ ...l, ...breakdown(l.resalePrice, l.feePercent) })) },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5. Purchase a secondary market resale ticket
 */
const resaleErr = (res, error) => {
  // retryable: the gateway is still processing; the Safepay return page checks again (pages/SafepayReturn.jsx)
  if (error instanceof ResaleError) return res.status(error.status).json({ success: error.status === 202, code: error.code, message: error.message, retryable: error.status === 503 });
  console.error('Resale error:', error);
  return res.status(500).json({ success: false, message: 'The resale purchase could not be completed.' });
};

/**
 * 4. Buy a resale ticket (scope 6.8): waitlist priority, one buyer at a time, paid through Safepay. Returns the
 * gateway checkout; the ticket moves only after the server verified the payment (POST /purchases/:id/confirm).
 */
export const buyResaleTicket = async (req, res) => {
  try {
    const out = await startPurchase(req.user, req.params.listingId, { paymentMethod: req.body?.paymentMethod || 'SAFEPAY' });
    behaviorService.trackBehavior({ req, userId: req.user.id, action: BEHAVIOR_ACTIONS.TICKET_TRANSFERRED, metadata: { listingId: req.params.listingId, purchaseId: out.purchaseId, stage: 'resale_checkout' } });
    return res.status(201).json({ success: true, message: 'Complete the payment to receive the ticket.', data: out });
  } catch (error) {
    return resaleErr(res, error);
  }
};

/** The server checks the payment with the gateway, then moves the ticket and its NFT. */
export const confirmResalePurchase = async (req, res) => {
  try {
    const out = await confirmPurchase(req.params.purchaseId, req.user.id);
    return res.json({ success: true, message: out.onChain ? 'Payment confirmed. The ticket and its NFT are now yours.' : 'Payment confirmed. The ticket is now yours.', data: out });
  } catch (error) {
    return resaleErr(res, error);
  }
};

export const getMyResalePurchases = async (req, res) => {
  try {
    return res.json({ success: true, data: { purchases: await myPurchases(req.user.id) } });
  } catch (error) {
    return resaleErr(res, error);
  }
};

export const getMyWaitlistOffers = async (req, res) => {
  try {
    return res.json({ success: true, data: { offers: await myOffers(req.user.id) } });
  } catch (error) {
    return resaleErr(res, error);
  }
};

export const declineWaitlistOffer = async (req, res) => {
  try {
    const out = await declineOffer(req.user.id, req.params.offerId);
    return res.json({ success: true, message: out.declined ? 'Passed to the next person on the waitlist.' : 'This offer is no longer open.', data: out });
  } catch (error) {
    return resaleErr(res, error);
  }
};

/**
 * Seller puts a listing paused by a reschedule back on the market (optionally at a new price, still
 * within the 110% cap), now that buyers see the new date.
 */
export const relistResaleListing = async (req, res) => {
  try {
    const listing = await prisma.resaleListing.findUnique({ where: { id: req.params.listingId }, include: { ticket: { include: { event: true } } } });
    if (!listing) return res.status(404).json({ success: false, message: 'Resale listing not found' });
    if (listing.sellerId !== req.user.id) return res.status(403).json({ success: false, message: 'Access denied to this listing' });
    if (listing.status !== 'PAUSED') return res.status(400).json({ success: false, message: 'Only a paused listing can be relisted.' });
    const { event } = listing.ticket;
    if (event.status !== 'PUBLISHED' || event.postponedAt || listing.ticket.status !== 'ACTIVE') {
      return res.status(409).json({ success: false, message: 'This event isn’t on sale right now, so the ticket can’t be relisted yet.' });
    }
    const timing = moveRefusal(event, 'resold');
    if (timing) return res.status(409).json({ success: false, code: 'EVENT_STARTED_OR_ENDED', message: timing });
    const price = req.body?.resalePrice != null ? Number(req.body.resalePrice) : Number(listing.resalePrice);
    if (!(price > 0) || price > Number(listing.maxResalePrice)) {
      return res.status(400).json({ success: false, message: `Choose a price up to Rs. ${Number(listing.maxResalePrice).toLocaleString()} (110% of face value).` });
    }
    const updated = await prisma.resaleListing.update({ where: { id: listing.id }, data: { status: 'ACTIVE', resalePrice: price } });
    await offerNext(listing.id).catch(() => {});
    return res.json({ success: true, message: 'Your ticket is listed again with the new date.', data: { listing: updated } });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /resale/fee?price=: the resale fee for a new listing and what the seller would receive at that price.
 */
export const getResaleFee = async (req, res) => {
  try {
    const feePercent = await currentResaleFeePercent();
    const price = Number(req.query.price);
    return res.json({ success: true, data: { feePercent, ...(price > 0 ? breakdown(price, feePercent) : {}) } });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load the resale fee.' });
  }
};

/** GET /resale/earnings: the seller's resale payouts, totals and payout details (masked). */
export const getMyResaleEarnings = async (req, res) => {
  try {
    return res.json({ success: true, data: await myResaleEarnings(req.user.id) });
  } catch (error) {
    console.error('Resale earnings failed:', error);
    return res.status(500).json({ success: false, message: 'Could not load your resale earnings.' });
  }
};

/** PUT /resale/payout-account: where the seller's resale money goes (needs their password). */
export const putMyPayoutAccount = async (req, res) => {
  try {
    const b = req.body || {};
    const account = await saveMyAccount(req.user, { password: b.password, payoutMethod: b.payoutMethod, accountTitle: b.accountTitle, bankName: b.bankName, iban: b.iban, walletNumber: b.walletNumber });
    return res.json({ success: true, message: 'Payout details saved. Your resale money goes to this account.', data: { account } });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    console.error('Seller payout account failed:', error);
    return res.status(500).json({ success: false, message: 'Could not save your payout details.' });
  }
};

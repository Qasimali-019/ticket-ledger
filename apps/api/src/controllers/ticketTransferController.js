import crypto from 'crypto';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { eventTiming, moveRefusal } from '../services/eventTiming.js';
import behaviorService, { BEHAVIOR_ACTIONS } from '../services/behaviorService.js';
import { acceptTransfer, cancelTransfer, declineTransfer, listTransfers, requestTransfer, TransferError } from '../services/transferService.js';

const transferSchema = z.object({
  ticketId: z.string().uuid('Invalid ticket ID'),
  recipientEmail: z.string().email('Invalid recipient email address'),
});

/**
 * 1. Peer-to-peer transfer (scope 6.8): the holder invites a registered customer. The ticket and its NFT move only
 * when the recipient accepts, and the database shows the new owner only after the on-chain transfer is confirmed
 * (services/transferService.js).
 */
const sendErr = (res, error) => {
  if (error instanceof z.ZodError) return res.status(400).json({ success: false, message: error.errors[0]?.message });
  if (error instanceof TransferError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  console.error('Transfer error:', error);
  return res.status(500).json({ success: false, message: 'The transfer could not be completed.' });
};

export const transferTicketDirectly = async (req, res) => {
  try {
    const { ticketId, recipientEmail } = transferSchema.parse(req.body);
    const out = await requestTransfer(req.user, { ticketId, recipientEmail });
    behaviorService.trackBehavior({ req, userId: req.user.id, action: BEHAVIOR_ACTIONS.TICKET_TRANSFERRED, metadata: { ticketId, requestId: out.id, stage: 'requested' } });
    return res.status(201).json({ success: true, message: `Transfer sent to ${out.recipient.name} (${out.recipient.email}). The ticket stays yours until they accept.`, data: out });
  } catch (error) {
    return sendErr(res, error);
  }
};

export const listMyTransferRequests = async (req, res) => {
  try {
    return res.json({ success: true, data: await listTransfers(req.user) });
  } catch (error) {
    return sendErr(res, error);
  }
};

export const acceptTransferRequest = async (req, res) => {
  try {
    const out = await acceptTransfer(req.user, req.params.id);
    return res.json({ success: true, message: out.onChain ? 'Ticket received. Its NFT is now in your wallet and you have a new QR.' : 'Ticket received. You have a new QR.', data: out });
  } catch (error) {
    return sendErr(res, error);
  }
};

export const declineTransferRequest = async (req, res) => {
  try {
    return res.json({ success: true, message: 'Transfer declined.', data: await declineTransfer(req.user, req.params.id) });
  } catch (error) {
    return sendErr(res, error);
  }
};

export const cancelTransferRequest = async (req, res) => {
  try {
    return res.json({ success: true, message: 'Transfer cancelled.', data: await cancelTransfer(req.user, req.params.id) });
  } catch (error) {
    return sendErr(res, error);
  }
};

/**
 * 2. Join Event Waitlist
 */
export const joinEventWaitlist = async (req, res) => {
  try {
    const { eventId } = req.params;
    const userId = req.user.id;

    const event = await prisma.event.findUnique({
      where: { id: eventId },
    });

    if (!event) {
      return res.status(404).json({ success: false, message: 'Event not found' });
    }
    // The waitlist is for resale tickets, which are sold only before the start of a public, running event
    const timing = eventTiming(event);
    const refusal = !['PUBLISHED', 'PAUSED'].includes(event.status) || event.isHidden
      ? `${event.name} is not open for a waitlist.`
      : timing.ended ? `${event.name} has ended, so its waitlist is closed.`
        : timing.started ? `${event.name} has already started, so no more resale tickets will be listed.`
          : null;
    if (refusal) return res.status(409).json({ success: false, code: 'WAITLIST_CLOSED', message: refusal });

    const waitlistEntry = await prisma.waitlist.upsert({
      where: {
        eventId_userId: { eventId, userId },
      },
      update: {
        notified: false,
      },
      create: {
        eventId,
        userId,
        notified: false,
      },
    });

    const totalCount = await prisma.waitlist.count({
      where: { eventId },
    });

    return res.status(200).json({
      success: true,
      message: `You have joined the waitlist for '${event.name}'. You will be immediately notified when a secondary resale ticket is listed!`,
      data: {
        waitlistId: waitlistEntry.id,
        totalWaitlistCount: totalCount,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 3. Check Event Waitlist Status
 */
export const getEventWaitlistStatus = async (req, res) => {
  try {
    const { eventId } = req.params;
    const userId = req.user.id;

    const entry = await prisma.waitlist.findUnique({
      where: { eventId_userId: { eventId, userId } },
    });

    const totalCount = await prisma.waitlist.count({
      where: { eventId },
    });

    return res.status(200).json({
      success: true,
      data: {
        onWaitlist: Boolean(entry),
        totalWaitlistCount: totalCount,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. Retrieve Transfer & Resale History for a Ticket
 */
export const getTicketTransferHistory = async (req, res) => {
  try {
    const { ticketId } = req.params;

    const history = await prisma.ticketTransferHistory.findMany({
      where: { ticketId },
      include: {
        fromUser: { select: { id: true, name: true, email: true } },
        toUser: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({
      success: true,
      data: {
        totalTransfers: history.length,
        history,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5. Retrieve My Transfer & Resale History (Sent and Received)
 */
export const getMyTransferHistory = async (req, res) => {
  try {
    const userId = req.user.id;

    const sent = await prisma.ticketTransferHistory.findMany({
      where: { fromUserId: userId },
      include: {
        ticket: {
          include: {
            event: { select: { id: true, name: true, date: true, venue: true } },
            seat: { include: { tier: true } },
          },
        },
        toUser: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const received = await prisma.ticketTransferHistory.findMany({
      where: { toUserId: userId },
      include: {
        ticket: {
          include: {
            event: { select: { id: true, name: true, date: true, venue: true } },
            seat: { include: { tier: true } },
          },
        },
        fromUser: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({
      success: true,
      data: {
        sentCount: sent.length,
        receivedCount: received.length,
        sent,
        received,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

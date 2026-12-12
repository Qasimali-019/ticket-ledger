import prisma from '../config/prisma.js';
import nftService, { mintView } from '../services/nftService.js';
import { refundView, ticketStates } from '../services/ticketStatus.js';

// Explorer links only for tokens on Amoy itself (never for simulated tokens or other chains)
import {
  createSignedQRPayload,
  generateQRDataUrl,
  verifyTicketQR,
  buildTicketPDF,
} from '../services/qrTicketService.js';
import { passFor } from '../services/qrPassService.js';
import { freeMoveHistory, freeMoveState } from '../services/freeMoveRules.js';
import { strictEntry, strictEntryInfo } from '../config/strictEntry.js';
import { evaluate } from '../services/checkinService.js';

/**
 * 1. Explicitly mint NFT tickets for an order
 */
export const mintOrderNFTs = async (req, res) => {
  try {
    const { orderId } = req.params;
    const userId = req.user.id;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        tickets: true,
      },
    });

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (order.userId !== userId && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Access denied to this order' });
    }

    if (order.status !== 'SUCCESSFUL') {
      return res.status(400).json({
        success: false,
        message: 'Cannot mint NFT tickets for an unconfirmed or failed order.',
      });
    }

    // Customers retry only tickets whose backoff has passed; an admin may also retry ones given up on
    const isAdmin = req.user.role === 'SUPER_ADMIN';
    const mintResult = await nftService.batchMintOrderTickets(orderId, isAdmin ? { force: true } : { dueOnly: true });
    const waiting = order.tickets.length - mintResult.totalMinted;

    return res.status(200).json({
      success: true,
      message: waiting
        ? `${mintResult.totalMinted} of ${order.tickets.length} NFT tickets minted; the rest will be retried automatically.`
        : nftService.isLive
          ? `${mintResult.totalMinted} NFT ticket(s) minted on-chain.`
          : `${mintResult.totalMinted} NFT record(s) created in ${nftService.mode} mode (not on a blockchain).`,
      data: mintResult,
    });
  } catch (error) {
    console.error('Error minting order NFTs:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 2. Retrieve customer's complete Web3 NFT Ticket collection
 */
export const getMyNFTTickets = async (req, res) => {
  try {
    const userId = req.user.id;

    const tickets = await prisma.ticket.findMany({
      where: {
        userId,
        // Paid tickets only: an unfinished checkout's placeholder tickets are never minted. Refunded and cancelled
        // ones are kept for the History tab (states.stage)
        order: { status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
      },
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
            cardImageUrl: true,
            // For the entry state: cancelled and ended events
            status: true,
            startsAt: true,
            endsAt: true,
            postponedAt: true,
            reentryPolicy: true,
          },
        },
        refund: { select: { status: true, amount: true, method: true, userId: true, processedAt: true, providerRef: true } },
        seat: {
          include: {
            tier: {
              select: { id: true, name: true, price: true },
            },
          },
        },
        order: {
          select: { id: true, userId: true, invoiceNumber: true, paymentMethod: true, status: true, createdAt: true },
        },
        resaleListings: {
          // Paused: the event moved, the seller relists or cancels it
          where: { status: { in: ['ACTIVE', 'PAUSED'] } },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Tickets still waiting for their NFT are minted by the background job; nudge it for this customer
    if (tickets.some((t) => t.status !== 'CANCELLED' && mintView(t).status === 'PENDING')) nftService.retryDueMintsLater({ userId });

    const formattedNFTs = await Promise.all(
      tickets.map(async (t) => {
        const { tokenId, txHash, contractAddress } = t;
        // The managed (custodial) wallet the NFT was minted or moved to; never the personal wallet on the profile,
        // which tickets are not sent to
        const ownerWallet = t.ownerWallet || null;
        const mint = mintView(t);

        const originalPrice = Number(t.price);
        const resalePriceCap = Math.floor((originalPrice * 110) / 100);

        return {
          id: t.id,
          status: t.status,
          price: originalPrice,
          resalePriceCap,
          antiScalpingRule: 'Max 110% of primary price enforced on-chain',
          event: t.event,
          // A ticket received from someone else keeps the buyer's order: its number is not shown to the new holder
          order: t.order.userId === userId ? { id: t.order.id, invoiceNumber: t.order.invoiceNumber } : null,
          seat: {
            id: t.seat.id,
            section: t.seat.section,
            row: t.seat.row,
            seatNumber: t.seat.seatNumber,
            kind: t.seat.kind,
            tierName: t.seat.tier.name,
          },
          blockchain: {
            network: mint.onChain?.network || (mint.simulated ? 'Demo record (not on a blockchain)' : null),
            chainId: mint.onChain?.chainId || null,
            simulated: mint.simulated,
            onChain: mint.onChain,
            tokenId,
            contractAddress,
            ownerWallet,
            txHash,
            polygonscanTxUrl: mint.onChain?.explorerUrl || null,
            polygonscanTokenUrl: mint.onChain?.tokenUrl || null,
            isMinted: mint.isMinted,
            mintStatus: mint.status,
            mintLabel: mint.label,
            isLiveOnChain: nftService.isLive,
          },
          // Payment, entry and NFT are separate facts (services/ticketStatus.js)
          states: ticketStates(t),
          qrNonce: t.qrNonce,
          activeResaleListing: t.resaleListings?.[0] || null,
          refund: refundView(t),
          createdAt: t.createdAt,
        };
      })
    );

    return res.status(200).json({
      success: true,
      data: {
        totalTickets: formattedNFTs.length,
        // Where the ticket NFTs are held: the wallet TicketLedger manages for this customer (null until the first
        // on-chain ticket). The personal wallet linked on the profile is reported separately and holds no tickets.
        walletAddress: (await prisma.custodialWallet.findUnique({ where: { userId }, select: { address: true } }))?.address || null,
        personalWalletAddress: req.user.walletAddress || null,
        tickets: formattedNFTs,
      },
    });
  } catch (error) {
    console.error('Error fetching NFT tickets:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 3. Retrieve single NFT ticket verification details
 */
export const getNFTTicketById = async (req, res) => {
  try {
    const { id } = req.params;

    const ticket = await prisma.ticket.findUnique({
      where: { id },
      include: {
        event: true,
        user: { select: { id: true, name: true, walletAddress: true } },
        seat: { include: { tier: true } },
      },
    });

    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }

    const originalPrice = Number(ticket.price);
    const resalePriceCap = Math.floor((originalPrice * 110) / 100);

    return res.status(200).json({
      success: true,
      data: {
        ticket: {
          id: ticket.id,
          status: ticket.status,
          originalPrice,
          resalePriceCap,
          event: ticket.event,
          seat: ticket.seat,
          blockchain: (() => {
            const mint = mintView(ticket);
            return {
              network: mint.onChain?.network || (mint.simulated ? 'Demo record (not on a blockchain)' : null),
              chainId: mint.onChain?.chainId || null,
              simulated: mint.simulated,
              onChain: mint.onChain,
              tokenId: ticket.tokenId,
              contractAddress: ticket.contractAddress,
              txHash: ticket.txHash,
              ownerWallet: ticket.ownerWallet,
              polygonscanUrl: mint.onChain?.explorerUrl || null,
              mintStatus: mint.status,
              mintLabel: mint.label,
            };
          })(),
        },
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. Digital Ticket & QR Wallet: Customer retrieves all purchased tickets with signed QR & NFT badges
 */
export const getCustomerWallet = async (req, res) => {
  try {
    const userId = req.user.id;

    const tickets = await prisma.ticket.findMany({
      where: {
        userId,
        // Paid tickets only (an unfinished checkout's placeholder tickets have no valid pass)
        order: { status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
      },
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
            cardImageUrl: true,
            // For the entry state: cancelled and ended events
            status: true,
            startsAt: true,
            endsAt: true,
            postponedAt: true,
            reentryPolicy: true,
          },
        },
        refund: { select: { status: true, amount: true, method: true, userId: true, processedAt: true, providerRef: true } },
        seat: {
          include: {
            tier: {
              select: { id: true, name: true, price: true },
            },
          },
        },
        order: {
          select: { id: true, userId: true, paymentMethod: true, status: true, createdAt: true, updatedAt: true, totalAmount: true, paymentTxId: true, invoiceNumber: true },
        },
        resaleListings: {
          // Paused: the event moved, the seller relists or cancels it
          where: { status: { in: ['ACTIVE', 'PAUSED'] } },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Tickets still waiting for their NFT are minted by the background job; nudge it for this customer
    if (tickets.some((t) => t.status !== 'CANCELLED' && mintView(t).status === 'PENDING')) nftService.retryDueMintsLater({ userId });

    // Free moves left per ticket (one gift, closed 24 h before the event, none after a resale: freeMoveRules.js)
    const moveHistory = await freeMoveHistory(tickets.map((t) => t.id));

    const walletTickets = await Promise.all(
      tickets.map(async (t) => {
        const { tokenId, txHash, contractAddress } = t;
        const ownerWallet = t.ownerWallet || null;
        const mint = mintView(t);

        const states = ticketStates(t);
        // Signed gate pass (TL1…) and its manual code; generated on demand, never stored. A ticket in History has no
        // further use at a gate: no pass is sent for it
        const pass = states.stage.tab === 'history' ? null : await passFor(t);
        const qrCodeDataUrl = pass && await generateQRDataUrl(pass.code);
        const originalPrice = Number(t.price);
        const resalePriceCap = Math.floor((originalPrice * 110) / 100);

        return {
          id: t.id,
          status: t.status,
          price: originalPrice,
          resalePriceCap,
          event: t.event,
          seat: {
            id: t.seat.id,
            section: t.seat.section,
            row: t.seat.row,
            seatNumber: t.seat.seatNumber,
            kind: t.seat.kind,
            tierName: t.seat.tier.name,
          },
          nft: {
            tokenId: tokenId || null,
            txHash: txHash || null,
            contractAddress: contractAddress || null,
            // The holder's custodial wallet as recorded at the last on-chain move (null until minted)
            ownerWallet: ownerWallet || null,
            network: mint.onChain?.network || (mint.simulated ? 'Demo record (not on a blockchain)' : null),
            chainId: mint.onChain?.chainId || null,
            simulated: mint.simulated,
            onChain: mint.onChain,
            isMinted: mint.isMinted,
            mintStatus: mint.status,
            mintLabel: mint.label,
            verified: mint.status === 'VERIFIED',
            // Says "verified" only when ownership was read back from the chain
            ownershipBadge: {
              label: mint.label,
              network: mint.onChain?.network || null,
              isOwner: mint.status === 'VERIFIED',
              wallet: mint.status === 'VERIFIED' ? t.nftVerifiedOwner : ownerWallet || null,
            },
            polygonscanUrl: mint.onChain?.explorerUrl || null,
          },
          states,
          qr: pass && {
            tokenRef: pass.tokenRef,
            code: pass.code,
            manualCode: pass.manualCode,
            qrVersion: pass.qrVersion,
            // Strict entry: the rotating passes (one per 30 s); the wallet draws the one for the current time
            live: pass.live,
            nonce: t.qrNonce,
            payload: createSignedQRPayload({
              id: t.id,
              eventId: t.eventId,
              tokenId: tokenId || 0,
              qrNonce: t.qrNonce,
            }),
            qrCodeDataUrl,
          },
          qrNonce: t.qrNonce,
          checkedInAt: t.checkedInAt,
          gate: t.gate,
          activeResaleListing: t.resaleListings?.[0] || null,
          // Whether it can still be transferred or gifted for free (resale is in states.actions)
          freeMove: freeMoveState(t, moveHistory[t.id]),
          refund: refundView(t),
          createdAt: t.createdAt,
          received: t.order.userId !== userId, // came by transfer or resale: the order is the first buyer's
          // For the ticket details view: what was paid, when, how and the references to quote
          order: t.order ? {
            id: t.order.id, status: t.order.status, paymentMethod: t.order.paymentMethod, totalAmount: Number(t.order.totalAmount),
            orderedAt: t.order.createdAt, paidAt: t.order.updatedAt, transactionId: t.order.paymentTxId, invoiceNumber: t.order.invoiceNumber,
          } : null,
        };
      })
    );

    return res.status(200).json({
      success: true,
      data: {
        totalTickets: walletTickets.length,
        // The customer's custodial wallet (created with their first on-chain ticket; the key never leaves the server)
        walletAddress: (await prisma.custodialWallet.findUnique({ where: { userId: req.user.id }, select: { address: true } }))?.address || null,
        // Rotating QR / no printing / ID check, and whether the holder added their CNIC's last 4 digits for it
        strictEntry: strictEntryInfo(),
        idLast4Set: Boolean((await prisma.user.findUnique({ where: { id: req.user.id }, select: { idLast4: true } }))?.idLast4),
        tickets: walletTickets,
      },
    });
  } catch (error) {
    console.error('Error fetching customer wallet:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5. Download Official PDF E-Ticket using PDFKit
 */
export const downloadTicketPDF = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const format = req.query.format === 'standard' ? 'standard' : 'a4';
    const ticket = await prisma.ticket.findUnique({
      where: { id },
      include: {
        event: true,
        seat: { include: { tier: true } },
        user: { select: { id: true, name: true, email: true, walletAddress: true, idLast4: true } },
        order: { select: { status: true } },
      },
    });

    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }

    if (ticket.userId !== userId && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Access denied. You do not own this ticket.' });
    }
    // The PDF carries the gate QR: never for a ticket whose order was not paid (same rule as GET /:id/qr)
    if (!['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(ticket.order?.status)) {
      return res.status(409).json({ success: false, code: 'TICKET_NOT_PAID', message: 'This ticket has not been paid for yet. It can be downloaded once the payment is confirmed.' });
    }

    // Strict entry: a printed ticket is a paper ticket: it carries the holder's name and CNIC digits, and the gate
    // admits it only after staff check the ID (checkinService.idGate). Without the digits there is nothing to check.
    if (strictEntry() && !ticket.user?.idLast4) {
      return res.status(409).json({ success: false, code: 'ADD_CNIC', message: 'Add the last 4 digits of your CNIC to your profile first: they are printed on the ticket and checked at the gate.' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="TicketLedger-${format === 'standard' ? 'Ticket' : 'Pass'}-${ticket.id.slice(0, 8)}.pdf"`);

    await buildTicketPDF(ticket, res, { format });
  } catch (error) {
    console.error('Error generating PDF ticket:', error);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }
};

/**
 * 6. Get real-time signed QR payload for an individual ticket
 */
export const getTicketQR = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const ticket = await prisma.ticket.findUnique({
      where: { id },
      include: {
        event: true,
        seat: { include: { tier: true } },
        order: { select: { status: true } },
      },
    });

    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }

    // The pass is shown to its owner only (wallet and PDF)
    if (ticket.userId !== userId) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }
    if (ticket.order?.status !== 'SUCCESSFUL') {
      return res.status(409).json({ success: false, message: 'This ticket has not been paid for yet.' });
    }

    const pass = await passFor(ticket);
    const qrCodeDataUrl = await generateQRDataUrl(pass.code);

    return res.status(200).json({
      success: true,
      data: {
        ticketId: ticket.id,
        status: ticket.status,
        code: pass.code,
        manualCode: pass.manualCode,
        qrVersion: pass.qrVersion,
        live: pass.live,
        qrCodeDataUrl,
        checkedInAt: ticket.checkedInAt,
        gate: ticket.gate,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 7. Verify QR Code Pass & Validate Nonce Invalidation
 */
export const verifyTicketQRPost = async (req, res) => {
  try {
    const { payload } = req.body;
    if (!payload) {
      return res.status(400).json({ success: false, message: 'Missing QR payload to verify' });
    }

    if (typeof payload === 'string' && payload.startsWith('TL1:')) {
      const verdict = await evaluate(payload, null);
      const valid = verdict.result === 'GREEN';
      return res.status(valid ? 200 : 400).json({
        success: valid,
        valid,
        result: verdict.result,
        reason: verdict.result,
        message: valid ? 'Valid pass: it will be admitted at the gate.' : verdict.reason,
      });
    }

    if (payload?.code && typeof payload.code === 'string') {
      const verdict = await evaluate(payload.code, null);
      const valid = verdict.result === 'GREEN';
      return res.status(valid ? 200 : 400).json({
        success: valid,
        valid,
        result: verdict.result,
        reason: verdict.result,
        message: valid ? 'Valid pass: it will be admitted at the gate.' : verdict.reason,
      });
    }

    // HMAC object payload verification (backwards compatible)
    const verification = await verifyTicketQR(payload);
    return res.status(verification.valid ? 200 : 400).json({
      success: verification.valid,
      valid: verification.valid,
      result: verification.valid ? 'VALID' : 'INVALID',
      reason: verification.reason,
      message: verification.message,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

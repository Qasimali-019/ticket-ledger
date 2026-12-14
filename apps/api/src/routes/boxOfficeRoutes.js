import { Router } from 'express';
import { z } from 'zod';
import { authenticateJWT, loadOrgContext, requirePermission } from '../middlewares/auth.js';
import { codeCheckRateLimiter } from '../middlewares/rateLimit.js';
import * as bo from '../services/boxOfficeService.js';
import { requireBuyerProfile } from '../services/profileCompleteness.js';

/*
 * Box office (services/boxOfficeService.js)
 *   /api/box-office/claim/:code          anyone may look; claiming needs a signed-in account (rate limited)
 *   /api/box-office/desk/...             a sales agent: their quotas, price, sell, their sales, reprint
 *   /api/box-office/manage/...           box-office managers (boxoffice.manage): agents, cash, desk refunds
 */
const router = Router();

const send = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ success: false, message: e.errors[0]?.message || 'Invalid input.' });
    if (e.status) return res.status(e.status).json({ success: false, code: e.code, message: e.message });
    console.error('[Box office]', e);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};

// ---------------------------------------------------------------- claim (buyers)
router.get('/claim/:code', codeCheckRateLimiter, send((req) => bo.previewClaim(req.params.code)));
router.post('/claim/:code', codeCheckRateLimiter, authenticateJWT, requireBuyerProfile, send((req) => bo.claimTicket(req.user, req.params.code)));

// ---------------------------------------------------------------- sales agents
const desk = [authenticateJWT, loadOrgContext, requirePermission('boxoffice.sell', { allowPlatformAdmin: false })];
const saleBody = z.object({
  agentId: z.string().min(1),
  tierId: z.string().min(1),
  quantity: z.coerce.number().int().min(1).max(10),
  buyerName: z.string().max(80).optional(),
  buyerPhone: z.string().max(30).optional(),
  buyerIdLast4: z.string().max(8).optional(),
  buyerEmail: z.string().max(120).optional().nullable(),
  cashReceived: z.union([z.coerce.number().min(0), z.literal('')]).optional().nullable(),
});
router.get('/desk', desk, send((req) => bo.myDesk(req.user)));
// The site menu shows "Sell Tickets" only while this is true
router.get('/desk/access', desk, send((req) => bo.deskAccess(req.user)));
router.post('/desk/quote', desk, send((req) => bo.quote(req.user, saleBody.pick({ agentId: true, tierId: true, quantity: true }).parse(req.body))));
router.post('/desk/sell', desk, send((req) => bo.sell(req.user, saleBody.parse(req.body))));
router.get('/desk/:agentId/sales', desk, send((req) => bo.mySales(req.user, req.params.agentId)));
// Reprint: the seller, or a manager of the organization
router.post('/sales/:id/reprint', authenticateJWT, loadOrgContext, requirePermission([], { allowPlatformAdmin: false }), send((req) => bo.reprint(req.user, req.params.id, req.org)));

// ---------------------------------------------------------------- managers
const manage = [authenticateJWT, loadOrgContext, requirePermission('boxoffice.manage', { allowPlatformAdmin: false })];
const agentBody = z.object({
  eventId: z.string().min(1),
  userId: z.string().min(1),
  label: z.string().max(80),
  quota: z.coerce.number().int(),
  tierIds: z.array(z.string()).max(50).optional(),
});
router.get('/manage', manage, send((req) => bo.overview(req.org)));
router.post('/manage/agents', manage, send((req) => bo.saveAgent(req, req.org, agentBody.parse(req.body))));
router.patch('/manage/agents/:id', manage, send((req) => bo.updateAgent(req, req.org, req.params.id, z.object({ active: z.boolean().optional(), quota: z.coerce.number().int().optional(), label: z.string().max(80).optional() }).parse(req.body))));
router.post('/manage/agents/:id/hand-ins', manage, send((req) => bo.recordHandIn(req, req.org, req.params.id, z.object({ amount: z.coerce.number().positive(), note: z.string().max(200).optional() }).parse(req.body))));
router.get('/manage/sales', manage, send((req) => bo.companySales(req.org, { eventId: req.query.eventId ? String(req.query.eventId) : undefined, agentId: req.query.agentId ? String(req.query.agentId) : undefined })));
router.post('/manage/lookup', manage, send((req) => bo.lookup(req.org, z.object({ code: z.string().min(4).max(40) }).parse(req.body).code)));
router.post('/manage/claims/:id/refund', manage, send((req) => bo.deskRefund(req, req.org, req.params.id, z.object({ note: z.string().max(200).optional() }).parse(req.body || {}))));
router.get('/manage/cash-refunds', manage, send((req) => bo.cashRefunds(req.org)));
router.post('/manage/cash-refunds/:id/paid', manage, send((req) => bo.markCashRefundPaid(req, req.org, req.params.id, z.object({ note: z.string().max(200).optional() }).parse(req.body || {}))));

export default router;

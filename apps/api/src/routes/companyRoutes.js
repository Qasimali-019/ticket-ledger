import express from 'express';
import multer from 'multer';
import { 
  registerCompany, 
  getMyCompany, 
  getAllCompanies, 
  updateCompanyStatus,
  requireApprovedOrganizer 
} from '../controllers/companyController.js';
import { authenticateJWT, requireRole, loadOrgContext } from '../middlewares/auth.js';
import { pendingFinanceReviews, reviewFinance } from '../services/orgProfileService.js';
import { adminPayouts, adminReserves, runPayouts, decide as decidePayout, decideReserve, payoutDetails, payoutReceipt, reserveTotals } from '../services/payoutService.js';
import { sendTestDeposit } from '../services/payoutVerification.js';
import { getSetting } from '../services/systemConfig.js';
import { storeDocument, discardUploads } from '../utils/storage.js';
import { adminSellerPayouts, decideSellerPayout, revealSellerAccount } from '../services/sellerPayoutService.js';
import { AccessError } from '../services/orgAccess.js';
import { requireAdmin } from '../services/adminAccess.js';
import { requireCompleteProfile } from '../services/profileCompleteness.js';

const router = express.Router();

// Verification documents: 1 to 4 files (PDF, PNG, JPG or WebP, 10 MB each)
const MAX_COMPANY_DOCUMENTS = 4;
const DOCUMENT_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: MAX_COMPANY_DOCUMENTS },
  fileFilter: (req, file, cb) => {
    if (DOCUMENT_TYPES.has(file.mimetype)) return cb(null, true);
    const err = new Error(`"${file.originalname}" is not a PDF, PNG, JPG or WebP file.`);
    err.status = 400;
    return cb(err);
  },
});

// `documents` (up to 4) is the current field; `document` (one file) is still accepted from older clients.
// Multer errors (too many files, too large, wrong type) become a 400 with a readable message.
const documentUpload = (req, res, next) =>
  upload.fields([{ name: 'documents', maxCount: MAX_COMPANY_DOCUMENTS }, { name: 'document', maxCount: 1 }])(req, res, (err) => {
    if (!err) return next();
    let message = err.message;
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') message = `You can upload at most ${MAX_COMPANY_DOCUMENTS} documents.`;
    if (err.code === 'LIMIT_FILE_SIZE') message = 'Each document must be 10 MB or smaller.';
    return res.status(400).json({ success: false, message });
  });

// All company routes require authentication
router.use(authenticateJWT);

// Organizer routes
router.post(
  '/register', 
  requireRole('ORGANIZER', 'SUPER_ADMIN'), 
  requireCompleteProfile,
  documentUpload,
  registerCompany
);

// Owners see their company in full; other members see it without verification documents
router.get('/my-company', getMyCompany);

// Route to verify requireApprovedOrganizer guard works
router.get('/guard-check', loadOrgContext, requireApprovedOrganizer, (req, res) => {
  res.json({
    success: true,
    message: 'Authorized! Company is fully APPROVED to create events.',
    company: req.company,
  });
});

// Super Admin governance routes
router.get('/admin/all', requireAdmin('admin.view'), getAllCompanies);
router.patch('/admin/:id/status', requireAdmin('admin.approvals'), updateCompanyStatus);

// Payout details waiting for a check, and the decision (verify / reject with a note)
const adminFail = (res, e, fallback) => (e instanceof AccessError ? res.status(e.status).json({ success: false, message: e.message }) : (console.error(fallback, e), res.status(500).json({ success: false, message: fallback })));
router.get('/admin/finance/pending', requireAdmin('admin.finance'), async (req, res) => {
  try {
    res.json({ success: true, data: { reviews: await pendingFinanceReviews(), testDeposit: Boolean(await getSetting('payoutTestDeposit')) } });
  } catch (e) {
    adminFail(res, e, 'Could not load payout reviews.');
  }
});
router.post('/admin/:id/finance/review', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const status = String(req.body?.status || '');
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    const finance = await reviewFinance(req, req.params.id, { status, note });
    res.json({ success: true, message: status === 'VERIFIED' ? 'Payout details verified.' : 'Payout details rejected. The owners were told why.', data: { finance } });
  } catch (e) {
    adminFail(res, e, 'Could not save the review.');
  }
});

// Test deposit: the amount and code to send to the account (shown once). The organization confirms them.
router.post('/admin/:id/finance/test-deposit', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const deposit = await sendTestDeposit(req, req.params.id);
    res.json({ success: true, message: `Send PKR ${deposit.amount} with the reference ${deposit.code}. The organization confirms it to verify the account.`, data: { deposit } });
  } catch (e) {
    adminFail(res, e, 'Could not start the test deposit.');
  }
});

// A screenshot of the transfer (optional) when marking a payout or a reserve paid: PDF or image, 10 MB
const proofMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single('proof');
const proofUpload = (req, res, next) => proofMulter(req, res, (err) => (err ? res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The screenshot must be 10 MB or smaller.' : err.message }) : next()));
// Stores the screenshot (PAID only) and removes it again if the decision is refused
async function withProof(req, d, fn) {
  const proofUrl = d.action === 'PAID' && req.file ? await storeDocument(req.file, 'payout_proofs') : null;
  try {
    return await fn(proofUrl);
  } catch (e) {
    if (proofUrl) await discardUploads([proofUrl]).catch(() => {});
    throw e;
  }
}
const decisionOf = (req) => ({
  action: String(req.body?.action || ''),
  reference: typeof req.body?.reference === 'string' ? req.body.reference.trim().slice(0, 120) : '',
  reason: typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '',
  amount: req.body?.amount,
});

// Payouts to organizations: the queue, and marking a transfer paid / failed / held
router.get('/admin/payouts', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const status = ['SCHEDULED', 'ON_HOLD', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED'].includes(req.query.status) ? req.query.status : undefined;
    res.json({ success: true, data: { payouts: await adminPayouts({ status }) } });
  } catch (e) {
    adminFail(res, e, 'Could not load payouts.');
  }
});
router.post('/admin/payouts/:id/decide', requireAdmin('admin.finance'), proofUpload, async (req, res) => {
  try {
    const d = decisionOf(req);
    const payout = await withProof(req, d, (proofUrl) => decidePayout(req.user, req.params.id, { ...d, proofUrl }));
    res.json({ success: true, message: { PAID: 'Marked paid. The organizer was told.', FAILED: 'Marked failed. The organizer was told.', HOLD: 'Payout put on hold.', RELEASE: 'Hold released.', RETRY: 'Ready to pay again.' }[d.action] || 'Saved.', data: { payout } });
  } catch (e) {
    adminFail(res, e, 'Could not update the payout.');
  }
});
// Run the payout job now (instead of waiting for the hourly run): new payouts for ended events, due ones ready
// to pay, reserves released. Same rules as the hourly job.
router.post('/admin/payouts/run', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const r = await runPayouts(new Date());
    res.json({ success: true, message: `Done: ${r.created} new payout${r.created === 1 ? '' : 's'}, ${r.due} ready to pay, ${r.reservesDue} reserve${r.reservesDue === 1 ? '' : 's'} released.`, data: r });
  } catch (e) {
    adminFail(res, e, 'Could not run the payout job.');
  }
});
router.get('/admin/payouts/:id/details', requireAdmin('admin.finance'), async (req, res) => {
  try {
    res.json({ success: true, data: await payoutDetails(req.params.id) });
  } catch (e) {
    adminFail(res, e, 'Could not load the payout.');
  }
});
router.get('/admin/payouts/:id/receipt', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const pdf = await payoutReceipt(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="payout-${req.params.id.slice(0, 8)}.pdf"`);
    res.send(pdf);
  } catch (e) {
    adminFail(res, e, 'Could not make the receipt.');
  }
});

// Reserves: the part of each payout TicketLedger holds back, released after payoutReserveDays
router.get('/admin/reserves', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const status = ['HELD', 'DUE', 'PAID', 'USED_UP', 'ON_HOLD'].includes(req.query.status) ? req.query.status : undefined;
    res.json({ success: true, data: { reserves: await adminReserves({ status }), totals: await reserveTotals() } });
  } catch (e) {
    adminFail(res, e, 'Could not load reserves.');
  }
});
router.post('/admin/reserves/:id/decide', requireAdmin('admin.finance'), proofUpload, async (req, res) => {
  try {
    const d = decisionOf(req);
    const reserve = await withProof(req, d, (proofUrl) => decideReserve(req.user, req.params.id, { ...d, proofUrl }));
    res.json({ success: true, message: { PAID: 'Reserve marked paid. The organizer was told.', HOLD: 'Reserve put on hold.', RELEASE: 'Hold released.' }[d.action] || 'Saved.', data: { reserve } });
  } catch (e) {
    adminFail(res, e, 'Could not update the reserve.');
  }
});

// Payouts to resale sellers: the resale price minus TicketLedger's resale fee (services/sellerPayoutService.js)
router.get('/admin/seller-payouts', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const status = ['SCHEDULED', 'ON_HOLD', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED'].includes(req.query.status) ? req.query.status : undefined;
    res.json({ success: true, data: { payouts: await adminSellerPayouts({ status }) } });
  } catch (e) {
    adminFail(res, e, 'Could not load seller payouts.');
  }
});
router.post('/admin/seller-payouts/:id/account', requireAdmin('admin.finance'), async (req, res) => {
  try {
    res.json({ success: true, data: { account: await revealSellerAccount(req.user, req.params.id) } });
  } catch (e) {
    adminFail(res, e, 'Could not show the account.');
  }
});
router.post('/admin/seller-payouts/:id/decide', requireAdmin('admin.finance'), async (req, res) => {
  try {
    const action = String(req.body?.action || '');
    const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim().slice(0, 120) : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    const payout = await decideSellerPayout(req.user, req.params.id, { action, reference, reason });
    res.json({ success: true, message: { PAID: 'Marked paid. The seller was told.', FAILED: 'Marked failed. The seller was told.', HOLD: 'Payout put on hold. The seller was told.', RELEASE: 'Hold released.', RETRY: 'Ready to pay again.' }[action] || 'Saved.', data: { payout } });
  } catch (e) {
    adminFail(res, e, 'Could not update the seller payout.');
  }
});

export default router;

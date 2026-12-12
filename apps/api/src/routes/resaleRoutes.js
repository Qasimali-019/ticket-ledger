import { Router } from 'express';
import { requireAuth, optionalAuth } from '../middlewares/auth.js';
import { authRateLimiter } from '../middlewares/rateLimit.js';
import {
  listTicketForResale,
  cancelResaleListing,
  getMarketListings,
  getMyListings,
  buyResaleTicket,
  confirmResalePurchase,
  getMyResalePurchases,
  getMyWaitlistOffers,
  declineWaitlistOffer,
  relistResaleListing,
  getResaleFee,
  getMyResaleEarnings,
  putMyPayoutAccount,
} from '../controllers/resaleController.js';
import { requireBuyerProfile } from '../services/profileCompleteness.js';

const router = Router();

// Public discovery
router.get('/market', optionalAuth, getMarketListings);

// Protected endpoints
router.post('/list', requireAuth, listTicketForResale);
router.post('/cancel/:listingId', requireAuth, cancelResaleListing);
router.get('/my-listings', requireAuth, getMyListings);
router.post('/buy/:listingId', requireAuth, requireBuyerProfile, buyResaleTicket);
router.post('/purchases/:purchaseId/confirm', requireAuth, confirmResalePurchase);
router.get('/purchases', requireAuth, getMyResalePurchases);
router.get('/offers', requireAuth, getMyWaitlistOffers);
router.post('/offers/:offerId/decline', requireAuth, declineWaitlistOffer);
router.post('/relist/:listingId', requireAuth, relistResaleListing);

// Resale fee and seller payouts (services/sellerPayoutService.js). Saving payout details checks the password,
// so it is rate-limited like sign-in.
router.get('/fee', optionalAuth, getResaleFee);
router.get('/earnings', requireAuth, getMyResaleEarnings);
router.put('/payout-account', requireAuth, authRateLimiter, putMyPayoutAccount);

export default router;

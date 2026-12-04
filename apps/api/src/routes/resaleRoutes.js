import { Router } from 'express';
import { requireAuth, optionalAuth } from '../middlewares/auth.js';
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
} from '../controllers/resaleController.js';

const router = Router();

// Public discovery
router.get('/market', optionalAuth, getMarketListings);

// Protected endpoints
router.post('/list', requireAuth, listTicketForResale);
router.post('/cancel/:listingId', requireAuth, cancelResaleListing);
router.get('/my-listings', requireAuth, getMyListings);
router.post('/buy/:listingId', requireAuth, buyResaleTicket);
router.post('/purchases/:purchaseId/confirm', requireAuth, confirmResalePurchase);
router.get('/purchases', requireAuth, getMyResalePurchases);
router.get('/offers', requireAuth, getMyWaitlistOffers);
router.post('/offers/:offerId/decline', requireAuth, declineWaitlistOffer);
router.post('/relist/:listingId', requireAuth, relistResaleListing);

export default router;

import paymentService from './services/paymentService.js';
import express from 'express';
import { handleStripeWebhook } from './services/stripeWebhookService.js';
import { handleSafepayWebhook } from './services/safepayWebhookService.js';
import { verifyTicketRef, verifyToken, VerifyError } from './services/chainVerifyService.js';
import cors from 'cors';
import { corsOrigin } from './config/cors.js';
import morgan from 'morgan';
import dotenv from 'dotenv';
import { redisConnected } from './config/redis.js';
import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import companyRoutes from './routes/companyRoutes.js';
import eventRoutes from './routes/eventRoutes.js';
import seatRoutes from './routes/seatRoutes.js';
import bookingRoutes from './routes/bookingRoutes.js';
import ticketRoutes from './routes/ticketRoutes.js';
import resaleRoutes from './routes/resaleRoutes.js';
import checkinRoutes from './routes/checkinRoutes.js';
import contactRoutes from './routes/contactRoutes.js';
import gateRoutes from './routes/gateRoutes.js';
import mlRoutes from './routes/mlRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import behaviorRoutes from './routes/behaviorRoutes.js';
import intentAnalyticsRoutes from './routes/intentAnalyticsRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import staffRoutes from './routes/staffRoutes.js';
import orgRoutes from './routes/orgRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import giftRoutes from './routes/giftRoutes.js';
import boxOfficeRoutes from './routes/boxOfficeRoutes.js';
import { publicConfig as publicSiteConfig } from './controllers/adminConsoleController.js';
import venueRoutes from './routes/venueRoutes.js';
import wishlistRoutes from './routes/wishlistRoutes.js';
import prebookRoutes from './routes/prebookRoutes.js';
import mediaRoutes from './routes/mediaRoutes.js';

dotenv.config();

const app = express();

// Behind the production proxy chain only nginx is trusted (TRUST_PROXY=1): nginx works out the client address
// itself and sends one X-Forwarded-For value. Off unless TRUST_PROXY is set; a hop count, never `true` (spoofable).
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// Middlewares
app.use(cors({
  origin: corsOrigin,
  credentials: true,
}));
// Stripe webhooks need the RAW body to verify the signature: mounted before the JSON parser.
// Evidence only: it never changes orders, payments or tickets (services/stripeWebhookService.js).
app.post('/api/payments/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  try {
    const { status, body } = await handleStripeWebhook({ rawBody: req.body, signature: req.headers['stripe-signature'] });
    return res.status(status).json(body);
  } catch (e) {
    console.error('[stripe webhook]', e.message);
    return res.status(500).json({ received: false }); // Stripe retries
  }
});
// Safepay webhooks: the RAW body (any content type) for the HMAC-SHA512 signature, also before the JSON parser.
// Evidence only, like Stripe's (services/safepayWebhookService.js).
app.post('/api/payments/safepay/webhook', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  try {
    const { status, body } = await handleSafepayWebhook({ rawBody: req.body, signature: req.headers['x-sfpy-signature'] });
    return res.status(status).json(body);
  } catch (e) {
    console.error('[safepay webhook]', e.message);
    return res.status(500).json({ received: false }); // Safepay retries
  }
});
// Venue plans can be larger than the default 100kb body limit (scoped to these routes only)
app.use('/api/venues', express.json({ limit: '2mb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// System Health Check
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    project: 'TicketLedger API',
    module: 'Module 1 - Project Setup & Architecture',
    timestamp: new Date().toISOString(),
    services: {
      api: 'healthy',
      redis: redisConnected ? 'connected' : 'offline/awaiting_docker',
      environment: process.env.NODE_ENV || 'development',
    },
  });
});

// Static file serving for uploaded documents & media
// Support attachments are private: never served from the public folder (see /api/support/attachments/:id)
app.use('/uploads/support', (req, res) => res.status(404).end());
app.use('/uploads', express.static('uploads'));
// Uploaded pictures and videos kept in R2, served from this address
app.use('/api/media', mediaRoutes);

// API Routes
// Which payment methods can take a payment now (the checkout pages show only these as selectable). Public.
app.get('/api/payments/methods', (req, res) => {
  const a = paymentService.availability();
  res.json({ success: true, data: { methods: Object.entries(a).map(([method, v]) => ({ method, available: v.available, test: Boolean(v.test), mode: v.mode || null, reason: v.available ? null : v.reason })) } });
});
// Public NFT verification (no sign-in): on-chain facts read from the contract, no personal data
const verifyReply = (fn) => async (req, res) => {
  try {
    return res.json({ success: true, data: await fn(req) });
  } catch (e) {
    if (e instanceof VerifyError) return res.status(e.status).json({ success: false, code: e.code, message: e.message });
    console.error('[verify]', e.message);
    return res.status(500).json({ success: false, message: 'Verification failed.' });
  }
};
app.get('/api/verify/nft/:tokenId', verifyReply((req) => verifyToken(req.params.tokenId, { withHistory: req.query.history !== '0' })));
app.get('/api/verify/ticket/:ref', verifyReply((req) => verifyTicketRef(req.params.ref)));
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/companies', companyRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/seats', seatRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/resale', resaleRoutes);
app.use('/api/gate', gateRoutes);
app.use('/api/checkin', checkinRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/ml', mlRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/behavior', behaviorRoutes);
app.use('/api/analytics', intentAnalyticsRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/org', orgRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/gifts', giftRoutes);
app.use('/api/box-office', boxOfficeRoutes);
// Site-wide settings every visitor needs (banner, organizer registration open)
app.get('/api/site-config', publicSiteConfig);
app.use('/api/venues', venueRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/prebook', prebookRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/organizer', adminRoutes);

// Root welcome endpoint
app.get('/', (req, res) => {
  res.json({
    name: 'TicketLedger Monorepo API',
    documentation: '/docs',
    healthCheck: '/api/health',
    version: '1.0.0',
    modules: ['Module 1: Setup', 'Module 2: Authentication & RBAC'],
  });
});

// 404 handler
app.use((req, res, next) => {
  res.status(404).json({
    success: false,
    message: `API endpoint ${req.originalUrl} not found`,
  });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled API Error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error',
  });
});

export default app;

import http from 'http';
import { Server } from 'socket.io';
import app from './app.js';
import { connectRedis } from './config/redis.js';
import { corsOrigin } from './config/cors.js';
import { setIO } from './config/socket.js';
import { installSocketAuth } from './services/socketAccess.js';
import { deviceAuthStatus } from './config/gateDeviceAuth.js';
import { pruneSyncBatches } from './services/gateDiagnosticsService.js';
import { retryRefunds } from './services/refundService.js';
import nftService, { MINTABLE } from './services/nftService.js';
import { notifyAdmins } from './services/notificationService.js';
import { r2 } from './config/objectStorage.js';
import { getPublicKey } from './services/qrPassService.js';
import { assertSecrets } from './config/security.js';
import { paymentStartupProblems } from './services/payments/config.js';
import prisma from './config/prisma.js';
import { runLifecycleJobs } from './services/eventLifecycleService.js';
import { escalateOverdue } from './services/supportService.js';
import { runAutoRecovery, runIntentReminders } from './services/recoveryService.js';
import { reconcilePayments } from './services/paymentRecoveryService.js';
import { processNftSyncTasks } from './services/nftSyncService.js';
import { reconcileTransfers } from './services/transferService.js';
import { reconcilePurchases } from './services/resaleService.js';
import { expireOffers } from './services/waitlistService.js';
import { expireStaleHolds } from './services/venueService.js';
import { runPayouts } from './services/payoutService.js';
import { runSellerPayouts } from './services/sellerPayoutService.js';
import { runScheduledBroadcasts } from './services/broadcastService.js';
import { applyPhases, runScheduledPublishing } from './services/eventToolsService.js';
import { completeEndedEvents } from './services/eventTiming.js';
import { processGateAdvice } from './services/gateAdviceJob.js';
import { runMlJobs } from './services/ml/jobs.js';
import { runEventReminders } from './services/eventReminderJob.js';
import { runDutyEnded, runDutyReminders, runGateTraffic } from './services/gateNotices.js';

const PORT = process.env.PORT || 5000;

const server = http.createServer(app);

// Initialize Socket.io
export const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    credentials: true,
  },
});
setIO(io);

// Authenticated rooms (user, event, supervisors); anonymous sockets only get public broadcasts
installSocketAuth(io);
io.on('connection', (socket) => {
  console.log(`⚡ Socket client connected: ${socket.id}${socket.data.userId ? ' (signed in)' : ''}`);
  socket.on('disconnect', () => {
    console.log(`🔌 Socket client disconnected: ${socket.id}`);
  });
});

// Start Server
const databaseName = () => {
  try {
    return new URL(process.env.DATABASE_URL).pathname.slice(1);
  } catch {
    return '';
  }
};

/**
 * DEPLOY_ENV keeps staging and production apart: a production API never runs on a *staging* database or the
 * *-test buckets, and a staging API never runs on anything else. Returns the problem, or null.
 */
export function deploymentProblem(env = process.env) {
  if (env.STORAGE_DRIVER !== 'r2') return 'STORAGE_DRIVER=r2 is required in production';
  const deployEnv = env.DEPLOY_ENV;
  if (!['staging', 'production'].includes(deployEnv)) return 'DEPLOY_ENV must be "staging" or "production"';
  let dbName = '';
  try { dbName = new URL(env.DATABASE_URL).pathname.slice(1); } catch { /* reported below */ }
  if (!dbName) return 'DATABASE_URL has no database name';
  const isTest = (b) => /-test$/.test(b || '');
  const buckets = [env.R2_PUBLIC_BUCKET, env.R2_PRIVATE_BUCKET];
  if (deployEnv === 'production' && /staging/i.test(dbName)) return `a production API cannot use the "${dbName}" database`;
  if (deployEnv === 'production' && buckets.some(isTest)) return 'a production API cannot use the test R2 buckets';
  if (deployEnv === 'staging' && !/_staging$/.test(dbName)) return `a staging API must use a *_staging database, not "${dbName}"`;
  if (deployEnv === 'staging' && !buckets.every(isTest)) return 'a staging API must use the *-test R2 buckets';
  return null;
}

async function startServer() {
  // Unsafe secrets stop the server here, not on the first login or ticket
  assertSecrets();
  // Production keeps uploads only in Cloudflare R2 (the stack has no upload volumes), signs gate passes with
  // QR_SIGNING_PRIVATE_KEY, and never mixes staging with production: stop here instead of failing later
  if (process.env.NODE_ENV === 'production') {
    const problem = deploymentProblem();
    if (problem) {
      console.error(`❌ ${problem}.`);
      process.exit(1);
    }
    r2();           // throws, naming any missing R2_* variable
    getPublicKey(); // throws without QR_SIGNING_PRIVATE_KEY
    console.log(`🧭 Deployment: ${process.env.DEPLOY_ENV}, database "${databaseName()}", buckets ${process.env.R2_PUBLIC_BUCKET} / ${process.env.R2_PRIVATE_BUCKET}`);
  }
  // Payment configuration: a live/test mix-up, or live mode without everything it needs, stops the server
  const payments = paymentStartupProblems();
  if (payments.fatal.length) {
    console.error(`❌ Payment configuration refused: ${payments.fatal.join(' | ')}`);
    process.exit(1);
  }
  for (const w of payments.warnings) console.warn(`⚠️ Payments: ${w}`);
  const gateAuth = deviceAuthStatus();
  console.log(`🔐 Gate device auth: ${gateAuth.mode} (configured: ${gateAuth.configured}; enforced for every device from ${gateAuth.deadline})`);
  await connectRedis();
  // Minting mode (live / simulation / disabled) and the read-only chain checks (config/chain.js)
  const minting = await nftService.configure();
  if (minting.mode === 'disabled') {
    const waiting = await prisma.ticket.count({ where: { ...MINTABLE, mintStatus: 'PENDING' } }).catch(() => 0);
    if (waiting) {
      await notifyAdmins({
        type: 'ADMIN_MINT_DISABLED',
        title: `NFT minting is disabled (${waiting} paid ticket${waiting === 1 ? '' : 's'} waiting)`,
        message: `The tickets are paid and valid at the gate, but no NFTs will be issued until this is fixed: ${minting.problems.join(' ')}`,
        link: '/admin/event-approvals?tab=issuance',
      }).catch(() => {});
    }
  }

  // Hourly: retry failed refunds, cancel events postponed too long, remind holders before refund windows close
  const hourly = async () => {
    try {
      await retryRefunds();
      await runLifecycleJobs();
      await escalateOverdue();
      await runPayouts();
      // Resale sellers: what each completed resale owes its seller (price − resale fee)
      await runSellerPayouts().catch((e) => console.error('[Seller payouts] failed:', e.message));
      // Gate upload log older than 90 days (scan records themselves are never removed)
      await pruneSyncBatches();
    } catch (e) {
      console.error('[Lifecycle jobs] failed:', e.message);
    }
  };
  setTimeout(hourly, 60 * 1000).unref();
  setInterval(hourly, 60 * 60 * 1000).unref();

  // Every 2 minutes: mint paid tickets whose NFT failed or is still waiting (backoff per ticket, admins alerted)
  const mints = () => nftService.retryDueMints().catch((e) => console.error('[NFT retry job] failed:', e.message));
  setTimeout(mints, 30 * 1000).unref();
  setInterval(mints, 2 * 60 * 1000).unref();

  // Every 15 minutes: automatic abandoned-checkout reminders (organizations that turned them on)
  const recovery = () => Promise.all([
    runAutoRecovery().catch((e) => console.error('[Recovery job] failed:', e.message)),
    runScheduledBroadcasts().catch((e) => console.error('[Broadcast job] failed:', e.message)),
  ]);
  setTimeout(recovery, 90 * 1000).unref();
  setInterval(recovery, 15 * 60 * 1000).unref();

  // Every 2 minutes: automatic purchase-intent emails (always on). Score 75+ or a left checkout, then 10 minutes
  // without activity, not bought, event on sale; one per customer and event a week (services/recoveryService.js)
  const intentReminders = () => runIntentReminders().then((r) => r.sent && console.log('[Intent reminders]', JSON.stringify(r))).catch((e) => console.error('[Intent reminders] failed:', e.message));
  setTimeout(intentReminders, 75 * 1000).unref();
  setInterval(intentReminders, 2 * 60 * 1000).unref();

  // Every 5 minutes: captured payments are never abandoned. Lapsed checkouts with a real provider payment are
  // checked with the provider (paid -> confirmed), and failed ones that were paid anyway are refunded and flagged
  // (services/paymentRecoveryService.js). Runs before the abandoned-checkout reminders look at FAILED orders.
  const paymentReconciliation = () => reconcilePayments({ expire: expireStaleHolds })
    .then((r) => (r.events || r.refunded || r.settled || r.flagged) && console.log('[Payment reconciliation]', JSON.stringify(r)))
    .catch((e) => console.error('[Payment reconciliation] failed:', e.message));
  setTimeout(paymentReconciliation, 60 * 1000).unref();
  setInterval(paymentReconciliation, 5 * 60 * 1000).unref();

  // Every minute: blockchain consistency (scope 6 / 6.8). Refunds / admissions pushed to the contract, transfer
  // invitations expired and interrupted moves finished from the chain's owner, resale purchases completed or
  // expired, waitlist offers moved on to the next customer.
  const chainJobs = () => Promise.all([
    processNftSyncTasks().then((r) => (r.sent || r.failed) && console.log('[NFT sync]', JSON.stringify(r))).catch((e) => console.error('[NFT sync] failed:', e.message)),
    reconcileTransfers().then((r) => (r.completed || r.failed) && console.log('[Transfers]', JSON.stringify(r))).catch((e) => console.error('[Transfers] failed:', e.message)),
    reconcilePurchases().then((r) => (r.completed || r.expired) && console.log('[Resale purchases]', JSON.stringify(r))).catch((e) => console.error('[Resale purchases] failed:', e.message)),
    expireOffers().catch((e) => console.error('[Waitlist offers] failed:', e.message)),
  ]);
  setTimeout(chainJobs, 50 * 1000).unref();
  setInterval(chainJobs, 60 * 1000).unref();

  // Every 5 minutes: ticket sale phases (early bird → regular…) and events whose scheduled publication has come
  // …and events whose end has passed: marked COMPLETED, their open resale listings closed (services/eventTiming.js)
  // …and the gate staff of events that have just ended, whose scanner app then closes the event
  const eventJobs = () => Promise.all([
    runDutyEnded().then((r) => r.sent && console.log('[Duty ended]', JSON.stringify(r))).catch((e) => console.error('[Duty ended] failed:', e.message)),
    applyPhases().catch((e) => console.error('[Sale phases] failed:', e.message)),
    runScheduledPublishing().catch((e) => console.error('[Scheduled publishing] failed:', e.message)),
    completeEndedEvents().then((r) => r.completed && console.log('[Event end] completed', JSON.stringify(r))).catch((e) => console.error('[Event end] failed:', e.message)),
  ]);
  setTimeout(eventJobs, 45 * 1000).unref();
  setInterval(eventJobs, 5 * 60 * 1000).unref();

  // Every minute: gate advice runs still queued (normally sent right after the request; this picks up runs left
  // by a restart or queued on another server). Each person gets the same advice at most once (gateAdviceJob.js).
  const gateAdvice = () => processGateAdvice().then((r) => r.runs && console.log('[Gate advice]', JSON.stringify(r))).catch((e) => console.error('[Gate advice] failed:', e.message));
  setTimeout(gateAdvice, 20 * 1000).unref();
  setInterval(gateAdvice, 60 * 1000).unref();

  // Every 15 minutes: ML shadow scoring (finished visits, gates before events), blind fraud-review sampling,
  // and attaching real outcomes to past predictions. Logs only: never changes orders, tickets, payments,
  // accounts or gate admission. Safe on several servers (the database rejects duplicates).
  const mlJobs = () => runMlJobs().then((r) => console.log('[ML jobs]', JSON.stringify(r))).catch((e) => console.error('[ML jobs] failed:', e.message));
  setTimeout(mlJobs, 3 * 60 * 1000).unref();
  setInterval(mlJobs, 15 * 60 * 1000).unref();

  // Every 30 minutes: event reminder emails (15, 7, 5, 3 days before and on the day) to ticket holders, and to
  // earlier buyers of the organizer while tickets are available. Sent 9:00–21:00 PKT, never twice to anyone.
  const reminders = () => runEventReminders().then((r) => (r.holders || r.winback) && console.log('[Event reminders]', JSON.stringify(r))).catch((e) => console.error('[Event reminders] failed:', e.message));
  setTimeout(reminders, 2 * 60 * 1000).unref();
  setInterval(reminders, 30 * 60 * 1000).unref();

  // Gate staff (services/gateNotices.js): every minute, a warning when a gate is at its capacity; every 10 minutes,
  // reminders the day before and 3 hours before an event they work at. Nobody gets the same one twice.
  const traffic = () => runGateTraffic().then((r) => r.alerts && console.log('[Gate traffic]', JSON.stringify(r))).catch((e) => console.error('[Gate traffic] failed:', e.message));
  setTimeout(traffic, 25 * 1000).unref();
  setInterval(traffic, 60 * 1000).unref();
  const duty = () => runDutyReminders().then((r) => r.sent && console.log('[Duty reminders]', JSON.stringify(r))).catch((e) => console.error('[Duty reminders] failed:', e.message));
  setTimeout(duty, 100 * 1000).unref();
  setInterval(duty, 10 * 60 * 1000).unref();

  server.listen(PORT, () => {
    console.log(`🚀 TicketLedger Express API is running on http://localhost:${PORT}`);
    console.log(`📡 Socket.io server ready on port ${PORT}`);
    console.log(`🩺 Health check: http://localhost:${PORT}/api/health`);
  });
}

// Process-level resilience guards
process.on('unhandledRejection', (reason, promise) => {
  console.error('⚠️ Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ Uncaught Exception:', err);
});

// Only start when run directly
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { server };


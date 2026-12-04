-- Safepay payment method (services/payments/safepayProvider.js) and database-enforced webhook idempotency
-- (services/safepayWebhookService.js). Additive only: no table, column or data is changed or removed.

-- New payment method value. Existing values (STRIPE, JAZZCASH, EASYPAISA, MOCK) are unchanged.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'SAFEPAY';

-- One processed row per Safepay webhook event token (concurrent re-deliveries cannot both be processed), and one
-- "payment.succeeded" row per tracker (a re-send under a new event token is still a duplicate). Partial indexes,
-- like AuditLog_stripe_event_unique: they cannot be written in schema.prisma and exist only here.
CREATE UNIQUE INDEX "AuditLog_safepay_event_unique" ON "AuditLog" ("targetId") WHERE action = 'SAFEPAY_EVENT' AND "targetType" = 'SafepayEvent';
CREATE UNIQUE INDEX "AuditLog_safepay_tracker_succeeded_unique" ON "AuditLog" ("targetId") WHERE action = 'SAFEPAY_TRACKER_SUCCEEDED' AND "targetType" = 'SafepayTracker';

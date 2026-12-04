# Safepay integration

Status: 2026-12-04. Sandbox integration built and unit-tested; not yet run against a real sandbox transaction.

## How it works

| Step | Where | What happens |
|---|---|---|
| Initiate | `POST /api/bookings/initiate` (or `/bookings/cart/checkout`) with `paymentMethod: SAFEPAY` | Server creates one Safepay tracker per order (`POST /order/payments/v3/`, amount in paisa, `metadata.order_id`), stores it in `order.paymentRef` (or the checkout group's), gets a checkout token (`POST /client/passport/v1/token`) and returns the hosted checkout URL. A retry reuses the unpaid tracker; if Safepay cannot be asked about the existing tracker, no second one is created. |
| Pay | Safepay hosted checkout (`/embedded/`) | The customer pays on Safepay. |
| Return | `/payment/safepay/order|cart/<id>` and `.../cancelled` (web) | The page asks the server to confirm. The `?tracker=` Safepay appends is ignored; the URLs have no query of their own, so it cannot corrupt the id. |
| Confirm | `POST /api/bookings/confirm` (or `/bookings/cart/confirm`) | Server fetches the order's **stored** tracker (`GET /reporter/api/v1/payments/{tracker}`) and requires: same tracker, `environment` = `SAFEPAY_MODE`, state `TRACKER_ENDED`, `metadata.order_id` (when present) = this order, `quote_amount` = total × 100, currency `PKR`. Only then is the order paid. |
| Webhook | `POST /api/payments/safepay/webhook` | Evidence only (never confirms an order), like Stripe's. HMAC-SHA512 over the configured signed bytes, timing-safe; one row per event token and one "succeeded" per tracker (unique indexes); amount, currency, state, order and merchant key checked. |
| Refund | refund job / late-payment refund | `SAFEPAY_REFUNDS=manual` (default): reported as failed with a dashboard instruction; admins are notified. `api`: `POST /order/payments/v3/{tracker}/refund` with `{amount, currency}`. |

Sources: Safepay docs (safepay-docs.netlify.app: webhooks, money, fetch tracker, tracker states, refund) and the
official libraries (safepay-python `client.py` / `webhooks.py`, node-core `Order/Cancel.ts`, `RequestSender.ts`).

## Configuration (`apps/api/.env`, never committed)

| Variable | Value |
|---|---|
| `SAFEPAY_MODE` | `sandbox` (or `production`, which also requires `NODE_ENV=production`) |
| `SAFEPAY_SECRET_KEY` | Dashboard → Developers → API keys: secret key (server only, `X-SFPY-MERCHANT-SECRET`) |
| `SAFEPAY_PUBLIC_KEY` | Dashboard → API keys: the `sec_...` key (`merchant_api_key`) |
| `SAFEPAY_WEBHOOK_SECRET` | Dashboard → Developers → Endpoints → View shared secret |
| `SAFEPAY_WEBHOOK_SIGNED_PAYLOAD` | `raw` until confirmed (see below); `json` or `data` only if the capture shows it |
| `SAFEPAY_WEBHOOK_DIAGNOSE` | `on` while testing, `off` after |
| `SAFEPAY_REFUNDS` | `manual` until the refund API is verified in sandbox |
| `FRONTEND_URL` | where Safepay sends the customer back (already set) |

Dashboard endpoint (sandbox): `https://<ngrok host>/api/payments/safepay/webhook`, version 2.0.0, events
`payment.succeeded`, `payment.failed`, `payment.refunded`.

## Database

Migration `20261204120000_safepay_payment_method`: adds `SAFEPAY` to `PaymentMethod` and two partial unique
indexes on `AuditLog` (event token; tracker succeeded). Additive only.

## Still needs a real sandbox transaction / webhook

1. **Signed bytes.** Safepay's libraries disagree (raw body / re-serialised JSON / `body.data`). With
   `SAFEPAY_WEBHOOK_DIAGNOSE=on`, a refused delivery logs which format would have matched. Set
   `SAFEPAY_WEBHOOK_SIGNED_PAYLOAD` to that one format, then turn diagnose off.
2. **Fetch-tracker response shape.** The code reads `data.tracker` (Python library) or `data` (docs example) and
   the amount from `purchase_totals.quote_amount`. If the real response differs, confirmation fails closed
   (the customer sees "not confirmed"; nothing is marked paid). Check the first sandbox confirmation.
3. **`metadata.order_id` in the fetch response** (optional check: only enforced when present).
4. **Webhook `data` fields** (`tracker`, `state`, `amount`, `currency`, `metadata`) as in the docs' `payment.succeeded`
   example; and whether `merchant_api_key` in the event equals the `sec_` key.
5. **Refund endpoint and body**, and whether a refund within 24 h must be a reversal instead. No idempotency key is
   documented: keep `SAFEPAY_REFUNDS=manual` until verified.
6. **Checkout URL parameters** (`/embedded/?tbt&tracker&environment&source=hosted&redirect_url&cancel_url&order_id`)
   from the Python library; confirm the hosted page opens and returns to `/payment/safepay/order/<id>`.

## Tests

`node --test test_safepay.mjs` (apps/api): initiation, verification and every mismatch, refunds, webhook
signature (strict format), duplicates, amount and currency mismatches, route order. No network or database.

## Payment recovery (all providers with a real payment: Stripe, Safepay)

`apps/api/src/services/paymentRecoveryService.js`. A captured payment is never silently abandoned:

| When | What happens |
|---|---|
| Hold expiry (`venueService.expireStaleHolds`) | Before a PENDING order with a real payment is failed, the provider is asked. Paid: confirmed through the normal verification (the order still owns its seats). Processing / provider unreachable: kept PENDING (at most 24 h after the hold), asked again at most once a minute. Not paid: expired as before. |
| Every 5 min (`server.js`) | Lapsed PENDING orders with a payment get the same check even if nobody opens the seat map. FAILED orders of the last 48 h with a payment are checked: paid anyway → existing late-payment refund (manual for Safepay, admins notified), once; a paid cart still open is settled as a whole. |
| Confirmation fails but the provider has a mismatching payment | `PAYMENT_CAPTURED_UNCONFIRMED` audit + one admin alert per order. |
| Signed Safepay `payment.succeeded` | After the reply, the server fetches the tracker itself and confirms (or settles / refunds). The webhook body alone never confirms. |
| Abandoned-checkout reminders | Skip orders whose money was or may have been captured (until reconciliation recorded "not paid"). |

Audit actions: `PAYMENT_RECOVERED`, `PAYMENT_RECONCILED` (one row per FAILED order, updated), `PAYMENT_CAPTURED_UNCONFIRMED`.
Tests: `node --test test_payment_recovery.mjs`.

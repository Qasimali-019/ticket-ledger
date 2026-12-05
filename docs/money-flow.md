# Money flow: who is paid what, and where it shows

Every payment goes to TicketLedger's gateway accounts (Stripe, Safepay). TicketLedger keeps its fees and pays the
rest out. There is no bank API: the finance team makes each transfer outside the app and records its reference.

## Primary ticket sales: organizers

For each event, after it ends (`services/payoutService.js`, hourly job):

```
ticket sales (after discounts) + service fees + tax collected − refunds − platform fee
```

- **Platform fee:** 5% of ticket sales by default (admin setting `platformFeePercent`, 0–30%). This is TicketLedger's
  income from primary sales.
- **Service fees and tax:** set by the organizer (Checkout settings), passed on to the organizer.
- **Due:** by the organization's payout schedule (3 days after the event, weekly or monthly). Held while its payout
  details are not verified.

| Who | Where |
|---|---|
| Organizer | Organization → **Payouts** tab (`/organizer/organization?tab=payouts`): paid, on the way, on hold; per event sales, fees and tax, refunds, platform fee, payout and reference; "Coming up" for events not yet ended. Organizer dashboard: gross, refunds, platform fee, net revenue |
| Admin | **Finance** (`/admin/finance`) and **Payouts → Organizers** (`/admin/payouts`) |

## Fan resale: sellers (added 2026-12-05)

The buyer pays TicketLedger the resale price (Safepay). TicketLedger owes the seller
(`services/sellerPayoutService.js`):

```
resale price − resale fee
```

- **Resale fee:** 5% of the resale price by default (admin setting `resaleFeePercent`, 0–30%). TicketLedger's income
  from resale. It is **fixed on the listing** when the seller lists the ticket (`ResaleListing.feePercent`), and the
  listing form shows "Buyer pays / resale fee / You receive". A later change of the setting applies only to new
  listings. Listings made before the fee existed carry none.
- **Record:** one `ResaleSellerPayout` per completed resale purchase, written in the same database transaction that
  hands the ticket to the buyer (and by the hourly job for any completed sale without one).
- **Due:** 3 days after the sale. **On hold** until the seller adds payout details (bank IBAN, JazzCash or EasyPaisa).
  Saving them needs the seller's password and is rate-limited. Numbers are encrypted at rest (`financeCrypto.js`) and
  shown masked, except to a finance admin who presses "Show account" (audited, `SELLER_PAYOUT_ACCOUNT_REVEALED`).
- **Statuses:** ON_HOLD → SCHEDULED → PROCESSING (due; admins notified) → PAID with the transfer reference, or FAILED
  with a reason → RETRY. Admins can also HOLD and RELEASE (not a hold that waits for the seller's details). The seller
  is notified at each step and when their payout details change.
- **Refund of a resold ticket** (event cancelled): the buyer gets the resale price back (the organizer pays face
  value, TicketLedger any premium, `refundService.js`). The seller's payout is not cancelled: they sold a valid ticket.

| Who | Where |
|---|---|
| Seller | Profile → **Payments & refunds** → "Resale earnings" (`/profile?tab=payments`): sent, on the way, on hold; payout details form; one row per sale with price, fee and what they receive. The "sold" notification states the fee and amount |
| Admin | **Payouts → Resale sellers** (`/admin/payouts?view=sellers`): show account, mark paid with reference, failed, retry, hold, release |

## What TicketLedger earns

`/admin/finance` → **TicketLedger earned** = platform fee on ticket sales + resale fees, for the chosen period
(`financeOverviewService.js`). "Needs attention" links to resale seller payouts that are ready to pay.

## API

| Endpoint | Who |
|---|---|
| `GET /api/resale/fee?price=` | anyone: current resale fee and what a seller would receive at that price |
| `GET /api/resale/earnings` | the seller |
| `PUT /api/resale/payout-account` | the seller (password) |
| `GET /api/companies/admin/seller-payouts?status=` | finance admin |
| `POST /api/companies/admin/seller-payouts/:id/account` | finance admin (reveal, audited) |
| `POST /api/companies/admin/seller-payouts/:id/decide` | finance admin: `PAID` (reference), `FAILED` / `HOLD` (reason), `RELEASE`, `RETRY` |

Tests: `apps/api/test_resale_seller_payouts.mjs` (8 tests, `*_verify` copy only) and `test_resale.mjs` step 9 (fee on
the listing, payout recorded with the sale, seller sees it).
Migration: `20261205180000_resale_seller_payouts` (additive; `rollback.sql` beside it).

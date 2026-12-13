# TicketLedger

**Event ticketing for Pakistan that stops fake tickets and black-market resale.**
Concerts, sports, festivals and stage shows: online sales with seat maps, NFT-backed tickets on Polygon, a
rotating QR that a screenshot cannot copy, CNIC-checked paper tickets, a box office for cash sales, a native gate
scanner that works offline, controlled resale, and organizer payouts with a refund reserve.

> Final Year Project. Live (test data) at **https://ticketledger.tech**. Blockchain runs on the Polygon **Amoy
> testnet**; payments run in **sandbox** mode.

---

## What it does

| For | What they get |
|---|---|
| **Customers** | Browse events, pick seats on 2D/3D venue plans, pay with Safepay or card, keep tickets in a wallet with a live QR, download a printable ticket, transfer, gift or resell (max 110% of the price), refunds and payment history |
| **Organizers** | Create events with ticket tiers, venues and dates (booked venue dates are blocked), team roles, discount codes, promotions, purchase-intent and abandoned-checkout insights with automatic reminder emails, demand forecasts, box office, gate management, payouts and an Earnings statement with PDF receipts |
| **Sales agents** | Sell tickets in person for cash within a quota; tickets stay in the organization's custody until the buyer claims them with a one-time code |
| **Gate staff** | A native Android/iOS scanner (and a web scanner): green / yellow / red results, CNIC check for paper tickets, re-entry rules, offline scanning with upload later, live gate alerts |
| **Admins** | Approvals for organizers and events, payout account checks (bank letter), paying organizers with a confirmation breakdown, a 5% refund reserve, finance overview, system settings, AI monitor, audit log |

### Anti-black-market rules ("strict entry")
- **Rotating QR**: the wallet QR changes every 30 seconds and is signed; a screenshot or photo stops working within a minute.
- **Paper needs ID**: printed and box-office tickets carry the holder's name and CNIC last 4 digits and never open the gate alone. Staff check the CNIC and tap "ID matches". A random share of phone tickets is checked too.
- **Buyers are known**: buying or receiving a ticket needs a full name, phone and CNIC digits on the profile.
- **Limited free moves**: one free transfer or gift per ticket, closing 24 hours before the event, never after a resale. Resale is capped at 110%.
- **Used tickets never move**: a ticket scanned in at the gate can't be transferred, gifted or resold.
- **New-device code**: customers signing in on a new browser confirm with an emailed code.

### Money flow
Customers pay TicketLedger. After each event the organizer is owed ticket sales + fees + tax − refunds − the
platform fee. TicketLedger keeps a **reserve** (5% of each event's amount by default) for refunds that arrive later
and pays it back after the reserve period. Payout accounts need a bank letter and admin verification; every
transfer is recorded with its reference, exact amount and an optional screenshot. All rates and waiting periods are
admin settings. Details: [docs/money-flow.md](docs/money-flow.md).

### AI features (shadow mode)
Eight models (purchase intent, abandoned checkout, fraud, customer behaviour, recommendations, demand, attendance,
crowd flow) run in **shadow mode**: they score in the background and are compared with the current rules, while the
rules make every real decision. See the AI monitor in the admin console and [docs/ml-step6-integration.md](docs/ml-step6-integration.md).

---

## Repository layout

```
apps/
  api/            Node.js + Express API: Prisma (PostgreSQL), Redis, Socket.io, payments, NFTs, jobs, tests
  web/            React + Vite web app: customer site, organizer studio, admin console, web gate scanner
  ml-service/     Python FastAPI service: scikit-learn models, training and evaluation
  venue-core/     Venue layout geometry, seat generation and validation shared by the API and the web app
mobile/
  gate-scanner/   Expo (React Native) gate scanner for gate staff: online and offline scanning, push alerts
contracts/        Solidity (Hardhat) ticket NFT contract with transfer rules and the 110% resale cap
deploy/           Docker stack, nginx template, backups and the release runbook
docs/             Architecture, database, API, money flow, blockchain, ML and demo guides
explainers/       Interactive explainers (blockchain, ML models)
infra/            docker-compose for local PostgreSQL and Redis
```

## Tech stack

| Layer | Technology |
|---|---|
| Web | React 18, Vite, Tailwind CSS, React Router, Three.js (3D venues), Leaflet (maps), Socket.io client |
| API | Node.js, Express, Prisma ORM, PostgreSQL 16, Redis, Socket.io, Zod, PDFKit, Nodemailer |
| Blockchain | Solidity ERC-721 on Polygon Amoy (testnet), ethers.js, custodial wallets, Ed25519-signed QR passes |
| Payments | Safepay (sandbox), Stripe (test mode), cash at the box office |
| ML | Python, FastAPI, scikit-learn, pandas |
| Mobile | Expo / React Native, SQLite (offline scans), Expo push notifications |
| Storage | Cloudflare R2 (public media and private documents) |
| Deployment | Docker images built by GitHub Actions (GHCR), Docker Swarm stack on Dokploy, nginx |

---

## Running it locally

**Needs:** Node.js 20+, Python 3.10+, PostgreSQL 16 and Redis 7 (or Docker for both).

```bash
# 1. Database and Redis
docker compose -f infra/docker-compose.yml up -d

# 2. Install (npm workspaces)
npm install

# 3. API  (copy apps/api/.env.example to apps/api/.env and fill it in)
cd apps/api
npx prisma migrate deploy
npm run seed            # demo data
npm run create-admin    # first super admin
npm run dev             # http://localhost:5000  (health: /api/health)

# 4. Web
cd ../web
npm run dev             # http://localhost:5173

# 5. ML service (optional: the rules work without it)
cd ../ml-service
python -m venv .venv && .venv/Scripts/activate   # Windows; use .venv/bin/activate elsewhere
pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000

# 6. Gate scanner app (optional)
cd ../../mobile/gate-scanner
npm install && npx expo start
```

Without Polygon keys the API runs NFTs in **simulation** mode; without payment keys only the test payment method is
available. All variables are listed in `apps/api/.env.example`.

## Tests

```bash
cd apps/api
node --test test_org_profile_checkout.mjs      # one suite in-process
bash scripts/test-server-suites.sh <dump> <label>   # HTTP suites against a sandboxed copy of the database
```

The sandboxed runner restores a throwaway `*_verify` database and blocks real email, payments, uploads and
blockchain calls before any test runs. The ML service has its own tests (`pytest` in `apps/ml-service`) and the
mobile app `npm test`.

## Deployment

Pushing to the `deployment` branch builds the API, web and ML images and asks Dokploy to deploy them. Pushes that
add a database migration are built but not deployed automatically: back up, migrate, then deploy, as described in
[deploy/ticketledger/RELEASE.md](deploy/ticketledger/RELEASE.md).

## Documentation

- [Architecture](docs/architecture.md) · [Database schema](docs/database-schema.md) · [API reference](docs/api-reference.md)
- [Money flow and payouts](docs/money-flow.md) · [Safepay integration](docs/safepay-integration.md)
- [Blockchain architecture](docs/blockchain-architecture.md) · [Gate operations](docs/gate-operations-rollout.md)
- [ML datasets and training](docs/ml-dataset-training.md) · [ML model operations](docs/ml-model-ops.md)
- [Demo script](docs/FYP_DEMO_SCRIPT.md)

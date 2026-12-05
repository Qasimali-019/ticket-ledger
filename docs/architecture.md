# TicketLedger System Architecture

## 1. Overview
TicketLedger is a next-generation decentralized ticketing ecosystem designed for Pakistani sports (cricket, kabaddi, football) and music concerts. It combines Solidity ERC721 smart contracts on Polygon Amoy with Node.js Express APIs, React frontend, atomic Redis seat locking, and a FastAPI machine learning service.

## 2. High-Level Architecture Diagram

```
+-------------------------------------------------------------+
|                     Client Tier (React Vite)                |
|  - Customer Web Portal        - Organizer Dashboard         |
|  - Gate Staff QR Scanner      - Super Admin Portal          |
|  - MetaMask Web3 Wallet       - Socket.io Real-time Client  |
+------------------------------+------------------------------+
                               | HTTPS / WSS
                               v
+-------------------------------------------------------------+
|                 Application Backend (Node.js/Express)       |
|  - JWT & Role-Based Auth Guard                              |
|  - Seat Reservation Engine (Redis Atomic 10-min TTL Lock)   |
|  - Secure Dynamic QR Generator (HMAC Signed + Nonce)        |
|  - Payments: Stripe (fail-closed), test checkout (dev only) |
|  - Blockchain Minting Dispatcher (Ethers.js -> Polygon Amoy)|
|  - Real-Time Socket.io Server                               |
+---------------+------------------------------+---------------+
                |                              |
                v                              v
+-------------------------------+  +---------------------------+
|    Database & Cache Tier      |  |  FastAPI ML Tier (SHADOW) |
|  - PostgreSQL 16 (Relational) |  |  - Scores in background   |
|  - Redis 7 (Seat Locking)     |  |  - Never decides anything |
|  - Prisma ORM Data Access     |  |  - Rules decide (in API)  |
+-------------------------------+  +---------------------------+
                |
                v
+-------------------------------------------------------------+
|           Blockchain Tier (Polygon Amoy Testnet)            |
|  - TicketLedgerNFT.sol v2 (ERC721 ownership, owner-signed   |
|    transfers, 110% resale cap enforced in the contract)     |
|  - ResaleMarketplace.sol (Enforces Max 110% Resale Cap)     |
+-------------------------------------------------------------+
```

## 3. Technology Stack Alignment

| Component | Technology | Rationale |
| :--- | :--- | :--- |
| **Frontend** | React 18, Vite, Tailwind CSS | Fast HMR, responsive UI, component-driven architecture |
| **Backend API** | Express.js, Node.js | Scalable asynchronous I/O, rich ecosystem for Web3/QR/PDF |
| **Database** | PostgreSQL 16 + Prisma ORM | ACID compliance for financial orders, strict relational constraints |
| **Cache & Lock** | Redis 7 | Sub-millisecond atomic key expirations for 10-minute seat reservations |
| **Blockchain** | Polygon Amoy testnet (Solidity ERC721) | Free testnet, independently verifiable ownership, transfer rules and 110% cap enforced in Solidity; customers use custodial wallets (no MetaMask, crypto or gas) |
| **ML Engine** | Python FastAPI, Scikit-learn | Shadow-only models (Step 6): logged next to the rules, shown to staff as labelled experimental aggregates; every decision is made by rules in the API (docs/ml-step6-integration.md) |
| **Payments** | Stripe (fail-closed), Mock (development only) | JazzCash / EasyPaisa disabled until real integrations exist (R0); live payments not enabled |
| **Real-time** | Socket.io | Live seat occupancy updates, gate check-in counts |
| **Documents/QR** | PDFKit, QRCode | Cryptographically verifiable dynamic ticket payloads & PDF downloads |

## 4. Security & Anti-Fraud Architecture
1. **Anti-Scalping (110% Resale Cap)**: checked by the API when a ticket is listed, and enforced by `TicketLedgerNFT.sol` itself: the only transfer function, `transferWithAuthorization`, reverts `ResalePriceAboveCap` when the price exceeds the cap stored at mint, and the standard ERC-721 transfer and approval functions are disabled. See [blockchain-architecture.md](blockchain-architecture.md).
2. **Replay-Attack Resistant QR**: QR codes are not static; they contain a cryptographic signature, dynamic nonce, and timestamp that invalidate immediately upon gate scan or resale transfer.
3. **Atomic Double-Booking Prevention**: Seats are reserved with Redis `SET key value NX EX 600` before PostgreSQL order creation.

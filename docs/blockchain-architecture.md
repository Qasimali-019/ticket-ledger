# TicketLedger: blockchain architecture (scope 6, 6.7, 6.8)

> PostgreSQL handles transactional ticketing operations, while blockchain provides independently verifiable NFT
> ownership and Solidity-enforced transfer restrictions. Ed25519 signatures protect QR authenticity and support
> offline ticket validation. The architecture uses each technology for the problem it is best suited to solve.

Status as of 2026-12-05: implemented, tested end to end against a real local blockchain (Hardhat node) and a copy
of the database, and **deployed to Polygon Amoy**. The development API runs in *live* mode:

| | |
|---|---|
| Contract (TicketLedgerNFT v2) | [`0xa75ff8457C7a0c693F3f1138078dC83dc6ADc39d`](https://amoy.polygonscan.com/address/0xa75ff8457C7a0c693F3f1138078dC83dc6ADc39d), chain 80002, deploy block 54588943 |
| Owner (authorizes relayers; key kept off the API server) | `0x5b924e80223F0F6A7957eca57954c9Da2c405729` |
| Relayer (`NFT_MINTER_PRIVATE_KEY`, pays gas) | `0xF171b3c48Df2a764Cc157d3C2C8D504542F6550a`, authorized in block 54590079 |
| Real NFTs | tokens #1-#8: the upcoming tickets that had SIMULATED records (PSL Final 3, FYP 2, Soul Fest 2, Atif Aslam 1), each verified by reading the owner back from the chain; the 9th (Cultural Fest) waits for relayer POL |

Tickets of the QA event "Venue QA Cricket Final" (1,698 demo orders) and of past events keep their **SIMULATED**
label: never deleted, never shown as on-chain. Minting them would cost about 150 test POL (see "Costs").

## 1. Who does what

| Concern | Handled by | Why |
|---|---|---|
| Seats, orders, payments, refunds, gate decisions, audit | PostgreSQL (Prisma) | Transactions, locking, speed, privacy |
| Who owns a ticket, independently checkable | `TicketLedgerNFT` ERC-721 on Polygon Amoy | Anyone can read it without trusting TicketLedger |
| Transfer rules (no free transfers, 110% resale cap, no transfer of used / invalidated tickets) | The Solidity contract | Enforced even if the API or database is bypassed |
| QR authenticity, offline entry | Ed25519 signature on the pass | Verifiable on a gate device with only the public key |
| Payment | Safepay (hosted checkout, server-side verification) | The chain carries no money: prices are recorded in PKR paisa |

No personal data goes on-chain: the token stores event / tier / seat identifiers, prices and a fingerprint
(`keccak256(ticketId:eventId:seatId:price)`); owners are custodial wallet addresses that are not linked to names
anywhere public.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Customer
    W[Web app: wallet, resale, transfers] 
    V[Public verify page /verify-ticket]
  end
  subgraph API[Express API]
    B[Booking + Safepay] --> M[nftService: mint queue]
    T[transferService] --> C[nftService.transferOnChain]
    R[resaleService + waitlistService] --> T
    G[checkinService: gate] --> GC[nftService.gateCheck]
    RF[refundService] --> Q[NftSyncTask queue]
    G --> Q
    WS[walletService: custodial keys AES-256-GCM]
    X[chainVerifyService]
  end
  DB[(PostgreSQL)]
  CH[[TicketLedgerNFT v2 on Polygon Amoy]]
  SP[(Safepay)]
  W --> B & T & R
  B <--> SP
  R <--> SP
  M -->|relayer: mintTicket| CH
  C -->|relayer submits owner-signed EIP-712 transfer| CH
  Q -->|invalidateTicket / markUsed| CH
  GC -->|ticketState read| CH
  X -->|reads + event logs| CH
  V --> X
  WS -.signs EIP-712.-> C
  API <--> DB
```

Keys:

| Key | Where | Can do |
|---|---|---|
| Contract owner (`DEPLOYER_PRIVATE_KEY`) | Off the API server | Authorize / revoke relayers |
| Relayer (`NFT_MINTER_PRIVATE_KEY`) | API server env | Mint, invalidate, mark used, *submit* transfers; pays testnet gas. **Cannot move a ticket alone**: the contract requires the current owner's signature |
| Customer custodial keys | `CustodialWallet.encryptedKey`, AES-256-GCM under `WALLET_ENCRYPTION_KEY`, the wallet address as associated data | Sign EIP-712 transfer authorizations, server-side only; never sent to the browser, never stored or logged in plain text |
| Ed25519 pass key (`QR_SIGNING_PRIVATE_KEY`) | API server env | Sign QR passes; gates hold only the public key |

## 3. The contract (`contracts/contracts/TicketLedgerNFT.sol`, v2)

- ERC-721 (OpenZeppelin 5), one token per seat key (`seatToTokenId`), price and **resale cap stored at mint**
  (`originalPrice * 11000 / 10000`, PKR paisa).
- **All standard transfer paths are closed**: `transferFrom`, `safeTransferFrom` revert `TransfersRestricted`;
  `approve` / `setApprovalForAll` revert `ApprovalsDisabled`; burning reverts.
- The only way a ticket moves: `transferWithAuthorization(tokenId, to, price, deadline, signature)`, callable by an
  authorized relayer, which checks in order: not invalidated, not used, deadline, recipient, **`price <= resalePriceCap`**
  (`ResalePriceAboveCap`), and that `signature` is the *current owner's* EIP-712 signature over
  `TicketTransfer(tokenId, to, price, nonce, deadline)` with a per-token nonce (no replay). Emits
  `TicketTransferred(tokenId, from, to, price, isResale)`.
- `invalidateTicket` (refund / cancellation) and `markUsed` (first gate admission); `ticketState(tokenId)` returns
  owner, invalidated, used, fingerprint, nonce, transfer count for verifiers.

## 4. Flows

**Issuance.** Payment confirmed → ticket rows → mint queue (advisory lock, retries with backoff, admin alert) →
`mintTicket` to the buyer's own custodial wallet (created on first need) → receipt → owner and fingerprint read back
→ `nftVerifiedAt` set. Only a mined transaction plus a matching read-back makes the wallet say **NFT verified**.

**NFT status shown to customers** (`services/ticketStatus.js`): PENDING · FAILED (issuance delayed, retried) ·
SIMULATED (development record, never on a chain, no explorer link) · RECORDED (minted, not yet read back) ·
VERIFIED (mined + read back) · INVALIDATED (confirmed on-chain invalidation) · WAIVED.

**QR.** `TL2.<ticketId>.<eventId>.<qrVersion>.<chainId-tokenId | 0>.<Ed25519 signature>`. The token reference is
inside the signed text, so it cannot be swapped. Older `TL1` passes remain valid. A transfer increments
`qrVersion`: the previous QR is rejected (`OLD_QR`) online and offline.

**Gate (6.7).** Online scan: signature, event, version, payment, timing, tier and gate rules (database), then
`gateCheck` against the chain (2 s timeout, 10 s cache, outside the database transaction):

| Chain answer | Result |
|---|---|
| Token exists, fingerprint matches, owner = holder's custodial wallet, not invalidated, not used | GREEN, `chain.status = VERIFIED` |
| Token missing / invalidated / fingerprint mismatch / wrong owner / already used on-chain | **RED** |
| Chain unreachable, NFT not minted yet, simulation mode | Decided on the database + signature, shown as **"not verified"** (decision 2026-12-04: admit, mark unverified) |
| Already admitted (database) | YELLOW |

Admission is atomic (conditional update: concurrent scans admit once) and queues `markUsed` on-chain. Every scan
row stores `chainStatus` / `chainDetail`. **Offline** scans use only the Ed25519 signature and the downloaded
list, are recorded as `chainStatus = OFFLINE`, and the scanner says so explicitly.

**Peer-to-peer transfer (6.8).** Sender invites by email (`TicketTransferRequest`, 48 h) → recipient accepts →
row locked (PROCESSING; one open request per ticket, partial unique index) → re-checks → sender's custodial key
signs → relayer submits → receipt → **owner read back** → only then the database moves the ticket, writes history
with the tx hash, increments `qrVersion` (old QR dead), new manual code. A crash between chain and database is
finished by `reconcileTransfers` from the on-chain owner. Declined / expired / cancelled invitations move nothing.
Gifts use the same path.

**Controlled resale + waitlist (6.8).** Listing ≤ 110% (API check) → waitlisted customers get it one at a time for
`WAITLIST_OFFER_MINUTES` (offer rows kept as history; decline or expiry moves to the next; nobody left → open to
all) → buyer starts a `ResalePurchase` (one active per listing) → pays on Safepay → server verifies the tracker,
amount and currency → owner-signed on-chain transfer **at the paid price** (the contract rejects anything above the
cap) → database. If the transfer cannot be completed, admins are alerted to refund the payment (Safepay refunds are
made in the Safepay dashboard unless `SAFEPAY_REFUNDS=api`), the buyer is told, and the listing is offered again.
Seller proceeds are recorded (`RESALE_SELLER_PROCEEDS_DUE` audit) for payout.

**Refund.** Ticket CANCELLED in the database at once (gate refuses it) → `INVALIDATE` sync task → `invalidateTicket`
on-chain with retries → `nftInvalidatedAt` + tx hash → wallet shows INVALIDATED; transfers revert.

**Public verification.** `GET /api/verify/nft/:tokenId` and `GET /api/verify/ticket/:ref` (no sign-in), page
`/verify-ticket/:tokenId`. Owner, invalidated / used flags, prices, cap, fingerprint and the full event history come
from contract reads and logs; TicketLedger's record is a separate "for comparison" block. No names or emails.

## 5. Compliance matrix

| Requirement | Implementation | Evidence |
|---|---|---|
| Tickets as styled cards, unique Ed25519 QR per ticket | `WalletPass`, `qrPassService.signPass` | `test_gate_scanner`, `test_gate_security` |
| QR carries ticket ID, event ID, QR version, token reference | TL2 pass format | e2e: "purchase → genuine NFT…" asserts the TL2 string |
| PDF download | `/tickets/:id/pdf` | `test_ticket_pdf` |
| Accurate NFT details and statuses (SIMULATED … INVALIDATED) | `ticketStatus.nftState`, wallet "NFT ownership" section | e2e mint, refund tests |
| Verified only after confirmed tx + read-back | `mintOne` read-back; transfers read back the owner | e2e; `test_mint_resolution` |
| Gate: database + blockchain, GREEN / YELLOW / RED, used marked, offline distinguished | `checkinService.scan` + `nftService.gateCheck`, `markUsed` sync, `chainStatus` | e2e gate tests (9), `test_gate_*` (10 suites) |
| Invitations, on-chain first, owner read-back, QR increment | `transferService` | e2e transfer tests (4) |
| Transfer restrictions + 110% cap **in Solidity** | `transferWithAuthorization`, `_update`, disabled approvals | Hardhat 24 tests; e2e "contract rejects PKR 3,300.01" |
| Controlled resale paid via Safepay | `resaleService` | e2e resale tests; `test_safepay` |
| Priority waitlist, reservation window, next on decline / expiry, history | `waitlistService`, `WaitlistOffer` | e2e waitlist test |
| One wallet per customer, encrypted keys, never in the frontend | `walletService` | e2e asserts encrypted format and distinct wallets |
| No MetaMask, crypto or gas for customers | Relayer pays testnet gas; custodial signing | flows above |
| Public verification from the contract | `chainVerifyService`, `/verify-ticket` | e2e verification test |
| Free resources only, no mainnet | Amoy faucet, public RPC; deploy script refuses other chains | `contracts/scripts/deploy.cjs` |
| Existing features preserved | Regression suites | see "Test results" |

## 6. Test results (2026-12-04, server suites 2026-12-05)

- Contract: `cd contracts && npx hardhat test` → 24 passing.
- End to end on a real local chain + DB copy: `cd apps/api && node --test test_nft_chain_e2e.mjs` → 21/21 (run
  repeatedly). It starts a Hardhat node, deploys v2, and drives the real services; only Safepay's HTTP API is faked.
- Regression (in-process suites, DB copy `ticketledger_chain_verify`): gate ×10, payment ×3, Safepay, mint ×3,
  ticket PDF, auth, event timing ×2, health, org checkout, seats, step5: all passing.
- Server suites (sandboxed server in simulation mode, fresh DB copy, no e-mail / chain / payment calls):
  `test_booking` 11/11, `test_digital_wallet` 10/10, `test_nft_minting` 8/8, `test_resale` 11/11,
  `test_transfer_resale` 13/13. Run them next to a live dev API with
  `API_PORT=5050 FILES="test_resale.mjs …" bash apps/api/scripts/test-server-suites.sh <backup.dump> <label>`.
  They now expect the 6.8 behaviour: a transfer is an invitation that moves nothing until the recipient accepts;
  a resale ticket moves only after a verified Safepay payment (run in the test process with a Safepay stand-in,
  `apps/api/test_fixtures/fakeSafepay.js`, because the sandbox server has no Safepay keys; over HTTP the server
  refuses with 503 and nothing moves); NFT fields are checked against the ticket's real state (a simulated record
  never shows a contract, chain or explorer link; "verified" only after an on-chain read-back).
- Amoy (2026-12-05): 8 real mints; on-chain `ownerOf` equals the database owner for every one.

## 7. Demonstration (reviewers)

Local, no testnet needed:

1. `cd contracts && npx hardhat test`: show `ResalePriceAboveCap`, `TransfersRestricted`, `ApprovalsDisabled`.
2. `cd apps/api && node --test test_nft_chain_e2e.mjs`: every scope item against a real chain, ~25 s.

Live on Amoy: buy a ticket (Safepay sandbox) → wallet shows *NFT verified* with token, contract
and explorer link → open **Verify publicly** in a private window → transfer to a second account, accept there →
the verify page shows the `Transferred` event and the new owner, the first QR is refused → list it, buy it from a
waitlisted account through Safepay → `resale at PKR …` in the history → scan at the gate (GREEN, "verified
on-chain"), scan again (YELLOW) → refund another ticket → INVALIDATED on the verify page, RED at the gate.

## 8. Deployment (done 2026-12-05; free testnet only)

1. Create two wallets yourself (owner, relayer); fund both from the Polygon Amoy faucet. Never paste keys into chat.
2. `contracts/.env`: `DEPLOYER_PRIVATE_KEY` and `POLYGON_AMOY_RPC=https://polygon-amoy-bor-rpc.publicnode.com`
   (`rpc-amoy.polygon.technology` did not resolve here). `npx hardhat run scripts/deploy.cjs --network amoy` →
   note the address and deploy block.
3. `NFT_CONTRACT=0x… MINTER=<relayer address> npx hardhat run scripts/set-minter.cjs --network amoy` (dry run), then
   again with `EXECUTE=1`.
4. API `.env`: `POLYGON_AMOY_RPC`, `NFT_CHAIN_ID=80002`, `TICKET_NFT_CONTRACT_ADDRESS`, `NFT_DEPLOY_BLOCK`,
   `NFT_MINTER_PRIVATE_KEY` (relayer), `WALLET_ENCRYPTION_KEY` (backed up), `NFT_MIN_PRIORITY_GWEI=30`, then
   `npx prisma migrate deploy` and restart; the log must say `minting mode: live`.
5. Upcoming tickets with SIMULATED records: back up the database, then `node scripts/mint-upcoming-simulated.mjs`
   (dry run: list, estimated POL, relayer balance), then `--apply`. `--skip-event=<id>` leaves an event's tickets
   SIMULATED (used for the QA event); `--limit=<n>` caps the number. The API's retry job mints the queued tickets.

**Fees.** Polygon does not mine a transaction tipping under 25 gwei, and its base fee swings between blocks. With
the default estimate the first deploy and set-minter were sent at a 37.8 gwei max fee and stayed pending (they
were replaced at the same nonces). All senders now tip at least 30 gwei with a max fee of at least
2 × base + tip and 2 × gas price: the relayer (`applyFeeFloor` in `nftService.js`) and the owner scripts
(`contracts/scripts/fees.cjs`). Only the cap rises; a mined transaction pays base fee + tip.

**Costs (measured 2026-12-05, ~60 gwei).** Deploy ≈ 2.76M gas ≈ 0.22 POL. A mint ≈ 1.45M gas ≈ 0.087 POL (the token
URI and seat strings are stored on-chain), and each send needs gas limit × max fee (≈ 0.165 POL) in the relayer
balance up front. Faucets give a little POL a day, so the relayer can mint only a handful of tickets a day;
mints that cannot be paid stay PENDING (ticket still valid at the gate) and retry with backoff.

## 9. Limitations

- Custodial model: TicketLedger holds the customers' keys (encrypted). There is no export to self-custody yet;
  losing `WALLET_ENCRYPTION_KEY` loses every wallet (back it up).
- Polygon Amoy is a testnet: free, can be reset, public RPCs rate-limit (log history reads in chunks).
- Gas is paid by one relayer wallet funded from a faucet; if it runs dry, mints / transfers queue and retry. At
  ~0.087 POL a mint the faucet limits how many tickets can be minted a day (see "Costs").
- The on-chain seat attribute stays the original seat if an organizer later moves a ticket to another seat (the
  database and gate use the new seat; the fingerprint keeps matching).
- Resale seller payouts and refunds are processed manually (Safepay has no split payouts; refunds are recorded).
- Online gate checks add up to `GATE_CHAIN_TIMEOUT_MS` (2 s) when the chain is slow; then the ticket is admitted
  on the database check, marked "not verified".
- Past events keep their SIMULATED records (never deleted, never shown as on-chain).
- The optional personal wallet on the profile (MetaMask) is kept, but tickets are never sent to it.

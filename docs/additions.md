# Additions: timing, gate attendance, limitations, new ML ideas, 2D → 3D, blockchain

Written 2026-11-28 from the code. Companion to `docs/AI_STUDY_GUIDE.md`.

Contents
1. How long before the event does the organizer know how many people will arrive?
2. Gate attendance: what is counted and how it feeds back
3. Limitations (honest list)
4. What else we can add in ML (including new ideas)
5. What turns the organizer's 2D plan into the customer's 3D view
6. Blockchain: what it does here, and could the database do everything?

---

## 1. When does the organizer know how many people will arrive?

There are three different numbers, available at different times.

| Number | Question | When it is available | Where |
|---|---|---|---|
| Demand forecast | How many tickets will **sell**? | Before publishing (rule, instantly), at sales open, then every hour while on sale | Demand forecast page |
| Expected attendance | Of the tickets sold, how many people will **come**? | Any time there are tickets (computed live); a snapshot is logged **22-24 h before** the start | Gates → Live tab |
| Expected arrivals per gate | **When** and **through which gate** do they come, per 5 minutes? | Rule chart immediately (once gates have a capacity per hour); the model is scored once, **between 26 h and 30 min before** the start | Gates → Live tab, and the 3D crowd view |
| Gate load plan | Which gate will be overloaded, and where to send people? | Any time; "Right now: divert arrivals" runs from **90 min before to 4 h after** the start, refreshed every minute | Gates → Live tab |

### Example: concert on Saturday 20:00, 2,000 tickets sold so far, 3 gates

| When | What the organizer sees |
|---|---|
| Monday (event being created) | Demand rule: "about 1,100 tickets in the first 48 hours", with the "Why this estimate" factors |
| Any day after sales start | Expected attendance = live tickets × show rate. e.g. 2,000 × 87% = **about 1,740 people** |
| Friday 18:00 - Saturday 18:00 | Background job scores the crowd: arrivals per gate per 5-minute slot from 18:30 to 20:55 |
| Friday ~20:00 | Attendance snapshot logged (rule show rate + model's view per ticket) |
| Saturday 18:30 onwards | Live: each gate's real entries in the last 15 minutes (refreshed every minute), "Gate A is at 130%: direct about 600 people an hour to Gate C" |
| After the event | Final attended count, real scans vs expected (amber line on the chart) |

So the earliest **reliable** arrival picture is about **1 day before** the event. The attendance number
(how many come) is available as soon as tickets exist, but it keeps changing while tickets are still sold.

### How the arrival rule works (`apps/api/src/services/ml/crowd.js`)

```
arrivals at gate G in slot S = tickets sold × show rate × arrival curve[S] × gate G's share of capacity
```

- **Arrival curve:** the average share of people who arrived in each 5-minute slot at past finished events of
  the same type. If there are too few past events, a flat curve and 85% show rate are used.
- **Gate share:** gate capacity per hour ÷ total capacity of all gates. A gate without a capacity is never
  guessed; the panel asks the organizer to set it.

---

## 2. Gate attendance

### What counts as "attended"
- A ticket's **first admission** with a GREEN scan sets `checkedInAt`.
- Re-entries do not count again. A reversed admission (staff undo) clears it.
- Refunded tickets and old records of transferred/resold tickets are not counted.

### Show rate (`apps/api/src/services/ml/attendanceBaseline.js`)
1. Past finished events of the **same type** with at least 200 tickets → their check-in share.
2. Otherwise all past events with at least 200 tickets.
3. Otherwise a fixed rule: 88.5% (cricket 92.4%, concerts 86.8%, kabaddi 89.1%), +2 points in Lahore/Karachi,
   kept between 65% and 98%.

The page shows which basis was used ("from 1,240 past concert tickets" vs "standard estimate").

### The loop (this is how the app "learns" without a model)
```
event finishes ──► check-ins counted ──► show rate and arrival curve of that event type update
       ▲                                                   │
       └──────────── next event's estimate uses them ◄─────┘
```
Example: on day one the app says 86.8% for concerts (fixed rule). After 3 real concerts with 900 tickets, 720
of them scanned, it switches to the real 80%, and the arrival curve becomes the real shape (e.g. most people
arriving 20-40 minutes before the start).

**Admission never uses any of these numbers.** A valid ticket is always let in.

---

## 3. Limitations

### Data
- **All models are trained on synthetic data.** They prove the pipeline works, not that the predictions are
  right for real Pakistani audiences.
- **No real outcomes yet.** Months of genuine sales are needed before any fair test (e.g. 100 buyers + 100
  non-buyers, 50 confirmed frauds, 30 finished events in the test period).
- **One country only (PK).** The columns are ready for others, but no data exists.
- **New event types are mapped to old ones** for the older models (hockey → football, qawwali/theatre/
  conference → concert), because v0 was trained on six categories.
- **Important causes are not recorded:** artist popularity, marketing spend, weather, traffic, exams, holidays,
  cricket match importance.

### Crowd and attendance
- The crowd model is scored **once per event** (26 h - 30 min before). Tickets sold after that are not in the
  logged prediction (the rule chart on the page is recomputed live, the model's logged line is not).
- Arrival depends on things the app cannot see: rain, road closures, a delayed opening act, transport.
- Gate capacity is whatever the organizer types in. A wrong capacity gives a wrong load plan.
- The show rate is per event type, not per person. Group bookings (one person buying 6) behave differently.

### Fraud
- The rule only looks at 3 signals (checkout speed, clicks per minute, rapid seat locks). A slow, careful bot
  that behaves like a human passes it.
- The fraud model was **worse** than the rule on synthetic data, so it stays in shadow.
- Fraud labels need humans: the blind review must have enough reviewed orders before anything can be measured.

### Product and operations
- Models **never decide**; that is a deliberate safety limit, not a bug.
- Recommendations are a rule (popular vs your categories/cities), off by default. No real recommender model.
- Explanations ("top 3 reasons") change one input at a time and ignore interactions.
- `auto_retrain.py` exists but is **not scheduled**. Someone must run export + retrain.
- The ML service is a separate Python process with short timeouts (300 ms request path, 2 s shadow). When it is
  down the app still works, but nothing is shadow-scored.

---

## 4. What else we can add in ML

Ordered from "easy, uses data we already have" to "new and ambitious". Each line says what data it needs.

### A. Quick wins (data already collected)
| Idea | What it does | Data |
|---|---|---|
| **Time-to-sell-out** | "At this pace, Gold sells out in about 3 days." | hourly sales (`demand_hourly` snapshots) |
| **Gate staffing forecast** | "Gate A needs 4 scanners between 19:20 and 19:50." Turns the crowd forecast into staff numbers | crowd forecast + scans per scanner per minute |
| **Queue-time prediction** | "Expected wait at Gate B: 12 minutes" shown to fans | crowd forecast + gate capacity (simple queue theory, M/M/c) |
| **Scan anomaly detection** | Flags unusual patterns: many failed scans at one gate, one device scanning too fast | scan logs |
| **Resale demand** | Which events will have strong resale (helps the fan resale page) | resale listings + sold-out events |

### B. Medium (needs a few months of real data)
| Idea | What it does | Concept to study |
|---|---|---|
| **Price suggestions per tier** | "Raising Silver by PKR 300 likely loses ~5% of sales" | price elasticity, causal inference |
| **Uplift model for reminders** | Send the discount only to people it actually changes (not those who would buy anyway) | uplift modelling, A/B tests |
| **Real recommender** | "People who bought this also bought..." | collaborative filtering, matrix factorisation, implicit feedback |
| **Bandit for the exploration slot** | Learns which new events deserve the extra slot | multi-armed bandits (Thompson sampling) |
| **Bot rings (graph ML)** | Accounts sharing phones/browsers form clusters; score the cluster, not one account | graph analytics, community detection |
| **Refund / cancellation risk** | Which orders are likely to ask for refunds | classification, survival analysis |
| **Organizer risk** | Organizers likely to cancel or have payout disputes | classification with few samples |

### C. New ideas (would make TicketLedger stand out)
| Idea | What it does | Notes |
|---|---|---|
| **Seat view-quality score** | Uses the **3D geometry** (distance to stage/pitch, angle, height, sight screens) to give each seat a "view score". Then: "Best view for PKR 4,000" | We already have every seat's 3D position. Mostly geometry, then learn from what people pick |
| **Best-seat-for-budget recommendation** | Combines view score + price + friends' seats together | ranking / learning-to-rank |
| **LLM assistant for organizers** | "Write my event description", "How many tickets did I sell in Lahore last month?" (natural language → database query) | LLM API, tool use; must never invent numbers: answers come from real queries |
| **Support chatbot (Urdu + English)** | Answers "where is my ticket / how do refunds work" from the help pages | retrieval-augmented generation (RAG) |
| **Crowd density from gate cameras** | Counts people in the queue from a camera image, corrects the arrival forecast live | computer vision; strong privacy rules needed |
| **Weather-aware forecasts** | Outdoor events: rain lowers walk-ups and changes arrival time | external weather API as a feature |
| **Review / feedback sentiment** | Summarises post-event feedback for organizers | NLP, sentiment analysis |

Rule for all of them, the same as today: **shadow first, compare with a rule, decide only after a fair test on
real data.**

---

## 5. What turns the 2D plan into 3D

There is **no AI and no 3D modelling software** involved. The 3D view is **calculated from the same 2D plan**
every time the page opens. Nothing is hand-made per stadium.

### Step 1 — the organizer draws in 2D (`apps/web/src/pages/VenueEditor.jsx`)
Each **section** in the plan stores:
- a shape: rectangle, arc (curved stand) or polygon, with position and rotation;
- rows: number of rows, seats per row, row labels, aisles, blocked seats, spacing, curve;
- a **level** (1 = lower tier, 2 = upper tier...);
- a booking type: seats, tables or general admission;
- optional 3D settings: roof, hospitality boxes, team colours.

The plan also has a **feature**: cricket pitch, football field, stage or screen.
All of this is saved as one JSON document (`VenueLayout.data`).

### Step 2 — seats are generated (`apps/venue-core/src/generate.js`)
`generateSection()` turns a section's settings into exact seat positions `(x, y)` and stable seat keys
(e.g. `North:B:5`). The **same function** runs in the editor, the customer map and the API, so the three can
never disagree about which seats exist.

### Step 3 — 2D becomes 3D (`apps/web/src/components/venue/Venue3D.jsx`, Three.js 0.160)
| 2D (plan) | 3D (scene) |
|---|---|
| seat `(x, y)` on the flat plan | world position `(x, height, z)` |
| row number | **height**: `h0 + rowIndex × rise` (the rake: each row higher than the one in front) |
| level 2 | built on top of level 1 (`base` = the top of the lower tier) |
| section outline | an extruded concrete terrace (or carpet for hospitality) |
| feature = cricket/football | pitch, lines, sight screens, trees |
| feature = stage/screen | theatre or conference hall: stage, curtains, screen, walls (`hallScene.js`) |
| seat direction | each seat is turned to face the pitch, the arc's centre or the stage |

Rake values: a stadium stand rises half a row-spacing per row; a theatre's stalls rise gently (0.22) and its
balconies more steeply (0.45).

Speed trick: thousands of seats are drawn as one **InstancedMesh** (one draw call), not thousands of objects.

### Step 4 — interaction
- **OrbitControls** let the customer rotate and zoom the camera.
- A **Raycaster** finds which seat was clicked. That seat has the same key as in 2D, so the normal
  hold / release / checkout API calls are used. The 3D view only draws; the server decides availability.
- Seat colours: blue = yours, amber = held by someone else, grey = sold.

### Example
Organizer draws section "North": rectangle, 8 rows × 12 seats, level 1, facing a cricket pitch.
- venue-core generates seat B5 at plan position (410, 120).
- Venue3D puts it at height `0.6 + 1 × rise` (row B is the second row), turns it towards the pitch, and colours
  it by its tier.
- The customer clicks it in 3D → the same `North:B:5` hold request as clicking it on the 2D map.

The same 3D scene is reused for gate supervisors in `CrowdHall3D.jsx`: every seat is coloured by how loaded
its gate will be in the chosen 5-minute slot (green OK, amber busy, red over capacity).

### Concepts to study
3D coordinate systems, meshes and geometry, extrusion, instancing, raycasting, camera projection, WebGL,
Three.js basics, deterministic procedural generation.

---

## 6. Blockchain: why, and could the database do everything?

### What the blockchain does here
- **Contract:** `contracts/contracts/TicketLedgerNFT.sol`, an **ERC-721 NFT** contract (OpenZeppelin), on
  **Polygon Amoy** (a test network).
- **After payment**, the backend mints one NFT per ticket (`apps/api/src/services/nftService.js`). It stores:
  event id, tier, seat, original price, **resale price cap (110%)**, a ticket fingerprint (hash), invalidated
  yes/no, mint time.
- `seatToTokenId` makes it impossible to mint the **same seat twice** for an event, even by a bug in the backend.
- Refund → the token is **invalidated** on chain. Resale/transfer → old token invalidated, new one reissued.
- Customers without a crypto wallet: the NFT goes to the **platform custodian wallet**.
- Safety: the API's minter key can only mint and invalidate; it can never be the contract owner. Mints retry
  with backoff (1 min … 2 h); failures go to an admin queue. `scripts/verify-onchain-tickets.mjs` reads tokens
  back from the chain to verify them.
- **Entry at the gate does not depend on the chain.** The signed QR pass works even if the chain is down.

### Honest answer: could the database do everything?
**For running the app, yes, and in TicketLedger it already does.** The database is the source of truth for
payments, tickets, seats, entry and refunds. Even the **110% resale cap is enforced by the API**
(`apps/api/src/controllers/resaleController.js`), not by the chain. The contract stores the cap and has a
`validateResalePrice` check, but transfers are not blocked on chain and the API does not call it.

So the blockchain is **not needed to make the app work**. What it adds is **trust that does not depend on
TicketLedger**:

| Question | Database only | With blockchain |
|---|---|---|
| Can the platform quietly edit a ticket's price or seat later? | Yes (an admin or attacker with DB access) | The chain record cannot be changed; the edit would not match |
| Can anyone outside verify a ticket is real? | Only by trusting TicketLedger's API | Anyone can read the public contract |
| Can one seat be sold twice? | Prevented by our code (if the code is right) | Also prevented by the contract itself |
| If TicketLedger shuts down, does proof of the ticket survive? | No | Yes, the record stays on the chain |
| Can the fan own the ticket in their own wallet? | No | Yes (if they connect a wallet) |
| Speed and cost | Instant, free | Seconds to minutes, small fee (gas) per mint |
| Privacy | Private | Public (only ids and hashes are stored, no names) |

### What blockchain does **not** solve
- Cash scalping outside the platform (someone sells the QR in person).
- With the custodian wallet, the platform still controls most NFTs, so the "fan owns it" benefit is weaker.
- The ticket data can still be wrong if wrong data was minted (garbage in, garbage out).

### Possible improvements
1. Enforce the 110% cap **in the contract**, by checking price in an on-chain resale function, so it holds
   even outside our app. Then the message "blocked on-chain" in `resaleController.js` would be true;
   today it is enforced by the API only, so that wording overstates it.
2. Cheaper alternative: instead of one NFT per ticket, publish one **Merkle root** (a single hash of all
   tickets of the day) on chain. Anyone can still prove a ticket was in the list.
3. Move from Amoy (test network) to Polygon mainnet only after a security audit of the contract.

### One-line viva answer
"The database runs the system; the blockchain is a public, tamper-evident receipt of every ticket: unique seat,
original price and resale cap, which anyone can verify without trusting us."

### Concepts to study
Hashing (SHA-256, keccak256), public/private keys and wallets, smart contracts, ERC-721 (NFT standard), gas,
testnet vs mainnet, custodial vs non-custodial wallets, Merkle trees, immutability vs privacy.

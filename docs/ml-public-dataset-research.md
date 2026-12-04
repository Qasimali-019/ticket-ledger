# Real-world datasets for the 8 ML models: research and experiments

Status: 2026-12-04, final. All figures checked against the generated reports and every experiment re-run (see
[Verification](#verification-2026-12-04)). Goal agreed with the team: for **every** model, look for a real, openly licensed dataset, check
its features and labels, adapt it to the model's task and train / evaluate wherever it fits. Document the models with
no suitable dataset.

**Rules for all of this work**
- These are **experiments, separate from production.** Public data is data-source class `PUBLIC`: `ml.train` refuses
  it, nothing here is registered, promoted or used by the app. (The synthetic-vs-real comparison below trains its own
  throw-away models; it does not touch the app's registered models.)
- No dataset below is ticketing data from Pakistan (none exists openly). Results show whether the **method** and the
  **kind of signal** carry over to genuinely recorded behaviour, not how the TicketLedger models perform.
- Raw files are git-ignored. Re-create them with `apps/ml-service/scripts/fetch_public_datasets.py` (each folder gets
  a `manifest.json` with the source, license, citation and SHA-256 hashes).
- Run: `python -m ml.public_experiment [intent|fraud]` and `python -m ml.public_analogues [name|all]` with the
  ml-service venv. Reports are written to `apps/ml-service/reports/public/`. Each run takes under a minute.

## Summary

| # | Model | Dataset (license) | Adapted as | Result vs baseline | Status |
|---|---|---|---|---|---|
| 1 | Purchase intent | UCI Online Shoppers (CC BY 4.0) | session → bought | AUC 0.67 (honest variant); top-10% buyer share 0.38 vs rule 0.22 | **Done** (2026-11-26) |
| 2 | Fraud: card-testing / rare fraud | ULB card fraud (OpenML, citation) | transaction → fraud | 85% of frauds caught at <1% false flags; AUC 0.99; rule catches 1% | **Done** (method check) |
| 2b | Fraud: bots | Web robot detection logs, Zenodo (CC BY 4.0) | session → bot | Timing features only: AUC 0.95, 92% precision at 1% false flags; volume/speed rule AUC 0.19 | **Done** (new) |
| 3 | Attendance (no-show) | Hotel booking demand, Antonio et al. 2019 (CC BY 4.0) | booking active 24 h before arrival → did not turn up | AUC 0.70 vs rule 0.51; per-night no-show error 1.15 vs 1.31 | **Done** (new) |
| 3b | Attendance, context only | Medical appointments no-show, Mendeley (CC BY 4.0) | appointment → no-show | AUC 0.49: no signal without lead time or person history | **Done**: negative result |
| 4 | Demand at sales open (48 h) | Hotel booking demand (CC BY 4.0) | night's total bookings, predicted 120 days ahead | WAPE 0.26 vs 0.32 (same-weekday average) | **Done** (new, weak analogue) |
| 5 | Demand after publication (next 24 h) | Hotel booking demand (CC BY 4.0) | bookings in next 24 h / 7 days from sales so far | 24 h: 1.38 vs 1.31 (too sparse); 7 days: **0.79 vs 0.93** | **Done** (new) |
| 6 | Crowd flow | MTA hourly subway entries at stadium stations (NY Open Data) **+ game start times** | entries per hour around the start | Ridership fetched (52,500 station-hours); no usable start times | **Not run: stays synthetic** (documented) |
| 7 | Abandonment (session) | OTTO train split (CC BY 4.0): clicks, carts, orders | **cart-level analogue only**: cart add → item / any order within 24 h, item within 7 days | AUC 0.70 vs rule 0.59; top-10% abandon share 0.92 vs 0.76; calibration error 0.007 | **Done** (new) |
| 8 | Abandoned checkout (at start) | OTTO (CC BY 4.0) | **cannot be labelled**: OTTO has no checkout-start event; covered only by the same cart-level analogue | – | **Documented limitation** |

## Per model

### 1. Purchase intent: UCI Online Shoppers (done earlier)
12,330 sessions of one online shop, label = purchase. Split by month (train Feb–Sep, calibrate Oct, test Nov–Dec).
`PageValues` leaks the outcome, so the honest variant leaves it out: **AUC 0.67, top-10% buyer share 0.38** against
0.22 for the app's rule shape. Report: `online_shoppers.md`.

### 2. Fraud
**Card fraud (done earlier):** 284,807 transactions, 492 frauds. Same method as the app (chronological split,
calibration, threshold fixed at 1% false flags). The model catches 85% of frauds; flagging the largest amounts catches
1%. Report: `credit_card_fraud.md`.

**Bots (new):** 67,352 labelled sessions of a university library search engine (20% bots). Two variants: only the
timing / volume features the app also records, and all 35 features (adds content and navigation features).

| Features | AUC | Flags at 1% false flags: precision / bots caught |
|---|---|---|
| Timing only | 0.947 | 0.92 / 0.29 |
| All 35 | 0.996 | 0.95 / 0.93 |
| Rule: many requests at short intervals | 0.188 | 0.03 / 0.01 |

The threshold is fixed on the calibration split for 1% false flags. On the test split it gives 0.64% false flags
(timing only) and 1.1% (all features).

**Finding:** the median bot session is one request; humans make 30. Bots that spread out look quieter than people
per session, so a speed/volume rule ranks them *below* humans. This supports the app's design: the rule catches
machine-speed bots, and the model with account links and history is needed for the spread-out ones.
Caveat: no timestamps, so the split is random and the numbers are optimistic. Report: `web_robot_bots.md`.

### 3. Attendance (no-show)
**Hotel bookings (new):** 119,390 bookings for two Portuguese hotels, 2015–2017. Adapted to the app's moment (a ticket
24 h before the event): bookings still active then = check-outs, no-shows and cancellations in the last day (77,884
rows; 3.7% / 2.7% did not turn up in train / test). Features are what a ticket has at that time: lead time, the
person's earlier cancellations and stays, group size, price, channel, deposit, special requests. Left out on purpose:
`country` (filled in at check-in, a known leak), `assigned_room_type` (given at check-in).
**AUC 0.70** (the rule using earlier cancellations: 0.51). The top 10% of scores hold 3x the base rate of no-shows.
Calibration error 0.007. Per arrival night, the expected no-shows are closer to the actual than base rate × bookings
(mean error 1.15 vs 1.31). Report: `hotel_attendance.md`.

**Medical appointments (new, negative):** 49,593 appointments, 2016–2022. Only context is recorded (time of day,
weather, specialty, age), no lead time and no patient history. **AUC 0.49**, and the no-show rate jumps from 6.9%
(train) to 15.4% (test, 2021–22). Lesson: context alone does not predict no-shows; the person's own history and the
booking's lead time do. Report: `medical_no_show.md`.

### 4. Demand at sales open
No open ticket-sales dataset with the first 48 hours exists (searched: ticket marketplaces, SeatGeek / Gametime
snapshots, Broadway grosses, football attendance; none is openly licensed with sales timing). Closest analogue: each
hotel night as an "event". Predict its total bookings 120 days ahead from its calendar and the demand of nights
already finished (like an event's type, date and the organizer's past events). 1,236 nights.
**WAPE 0.26 vs 0.32** for the same-weekday average. A weak analogue (two hotels, one market).
Report: `hotel_demand_open.md`.

A closer analogue was considered: MLB games 2022–2024 with real attendance (≈7,000 events, ESPN's public schedule
API). Not used: ESPN refuses the fetch script, and no other source was pursued within the deadline.

### 5. Demand after publication (next 24 h)
Same hotel data as booking curves: at points while a night is on sale (every 7 days, up to 120 days before), predict
the bookings in the next window from bookings so far, cancellations so far and the recent pace.

| Window | Model WAPE | Pace baseline WAPE | Points with 0 bookings |
|---|---|---|---|
| Next 24 h | 1.38 | 1.31 | 77% |
| Next 7 days | **0.79** | 0.93 | 31% |

Two hotels sell a few rooms per night per day, so the 24-hour label is mostly zero and nothing beats the pace there.
Over 7 days the sales-so-far signal clearly helps. Report: `hotel_demand_next.md`.

### 6. Crowd flow
No public gate-scan data exists. The closest real arrival data: **MTA hourly subway entries** at 161 St–Yankee Stadium
and Mets–Willets Point, 2022–2024 (fetched: 52,500 station-hours, NY Open Data). Joined with game start times, these
give real arrival curves around an event start (hourly, not per 5 minutes; station entries include non-fans).
**Not run.** No source of event start times was reachable: MLB's schedule API is refused by this network's DNS,
ESPN's public API refuses the fetch script (HTTP 403) and Retrosheet is unreachable. Without start times the hourly
entries cannot be labelled relative to an event, so crowd flow stays on the synthetic v0 data. The ridership data and
its fetch code are kept, so the experiment can be added later from a schedule file (date, start time, venue).

### 7 and 8. Abandonment (session) and abandoned checkout (at checkout start)
**OTTO** (CC BY 4.0): a German webshop, 12.9 M users' complete activity over 4 weeks (train split), with three event
types only: clicks, carts and orders (orders of one checkout share a timestamp). Only distributed through Kaggle.

What OTTO can and cannot label (checked against the dataset README):
- **Supported: cart abandonment.** A cart add followed by no order of that item within 24 h (and within 7 days), and a
  user-level version (no order at all within 24 h). This is the analogue used for **both** app models.
- **Not supported: checkout abandonment.** There is no checkout-start, payment or cart-removal event; only completed
  checkouts appear as orders. The app's labels ("abandoned after starting checkout", "abandoned checkout at its
  start") cannot be built from OTTO, so model 8 has no genuine real-data label.
- **Train split, not test:** the test split is the following week (in the competition version it was truncated).
  Train sessions overlapping the test week were trimmed, so carts whose 24 h / 7 day window runs past the end of
  train have no observable outcome; they are dropped, not counted as abandoned.
- Other quirks: orders of items carted before the data period have no cart; a removed cart item looks the same as a
  forgotten one.

Method (`run_otto_cart_abandonment` in `ml/public_analogues.py`): a 5% sample of users (every 20th id; about 650k
users, 11 M events), streamed so only sampled lines are parsed. Week 1 only builds item statistics, week 2 trains,
week 3 calibrates, week 4 tests, so no row's outcome is part of its own item features. Features are what is known at
the cart add: the user's earlier clicks, carts and orders, recent activity, clicks on the item, time since the last
event, and the item's week-1 popularity and order rate.

**Results** (644,989 users, 10.8 M events, 844,997 cart adds over 28 days; report `otto_cart_abandonment.md`):

| Label (1 = abandoned) | Test carts | Abandon rate | Model AUC | Rule AUC | Top-10% abandon share (model / rule) | Brier (base rate) | Calibration error |
|---|---|---|---|---|---|---|---|
| Item not ordered within 24 h | 170,113 | 71.8% | **0.704** | 0.592 | 0.92 / 0.76 | 0.181 (0.203) | 0.007 |
| No order at all within 24 h | 170,113 | 60.5% | **0.694** | 0.607 | 0.84 / 0.66 | 0.213 (0.240) | 0.011 |
| Item not ordered within 7 days | 210,823 | 68.7% | **0.687** | 0.582 | 0.89 / 0.72 | 0.195 (0.216) | 0.010 |

Rule: the user has no earlier order and did not click the item before adding it. The 7-day label is tested on
week 3 (no week-4 cart has 7 days of future). Most carts here are abandoned (61–72%), so the useful part is the
ranking: the top 10% of scores are 92% abandoned carts, against 76% for the rule; calibrated probabilities beat the
base rate (lower Brier).
Rejected: Retailrocket (Kaggle, license not confirmed), Coveo SIGIR 2021 (research agreement), Zenodo "Fashion
E-Commerce Customer Churn" (CC BY 4.0 but synthetic: generated names and e-mail domains), Kaggle synthetic shops.

## Synthetic vs real vs combined (2026-12-03)

For the six models with a real dataset, the synthetic v0 file and the real dataset were mapped to the **same shared
features and label**, and three models were trained: synthetic only, real only, and combined (each source given equal
total weight). All three are tested on the **same held-out real test period**. Full report with the column mapping per
model: `apps/ml-service/reports/public/comparison.md` (run `python -m ml.public_compare all`, about 3 minutes).

| Model | Real test rows | Score | Synthetic only | Real only | Combined |
|---|---|---|---|---|---|
| Purchase intent | 4,725 | AUC | **0.67** | 0.60 | 0.60 |
| Fraud (bots) | 13,471 | AUC | 0.64 | **0.92** | 0.91 |
| Attendance (no-show) | 15,577 | AUC | 0.40 | 0.64 | **0.66** |
| Abandonment (cart-level) | 170,113 | AUC | 0.55 | **0.62** | 0.60 |
| Demand at sales open | 309 | WAPE (lower is better) | 0.33 | **0.30** | 0.32 |
| Demand next 24 h | 7,128 | WAPE (lower is better) | 2.18 | **1.37** | 1.44 |

What it shows:
- The synthetic data carries real signal for intent (0.67, better than the small real training set of 7,056 sessions),
  bots (0.64) and abandonment (0.55), and comes close on demand at sales open.
- For attendance the synthetic patterns run the other way on real data (AUC below 0.5) for the shared features; adding
  real rows fixes it, and combined is slightly best.
- Where enough real rows exist, real-only wins; combining adds little. This supports the plan to retrain on genuine
  TicketLedger data once it exists (`ML_GENUINE_FROM`).
- Month was left out for intent: the real data covers one year, so the test months are never seen in training (with
  month, real-only AUC falls from 0.60 to 0.54; re-checked 2026-12-04).
- Only the shared features are used, so these scores are below the full-feature results in the table above.
- Crowd flow and checkout abandonment (model 8) have no real comparison, for the reasons in sections 6 and 8.

## Why OTTO gives AUC 0.70 alone but 0.62 in the comparison

The two results are **not in conflict**. They use the same 170,113 week-4 test carts, the same label (item not
ordered within 24 h) and the same train / calibration weeks. They differ in the **features**:

- The standalone experiment (`otto_cart_abandonment.md`, AUC 0.704) uses all **16** features OTTO can give at the
  cart add: the user's earlier clicks, carts and orders, days active, recent activity (last hour / day, time since the
  last event, item carted before), clicks on the item and the item's week-1 popularity and order rate.
- The comparison (`comparison.md`, real-only AUC 0.622) may only use the **5** features that also exist in the
  synthetic file (item views, earlier purchases, first-time buyer, hour, weekday). Otherwise the synthetic-only and
  combined models could not be scored on the real test carts.

Ablation on the cached cart rows (`python -m ml.public_otto_ablation`, report `otto_feature_ablation.md`):

| Run | Test AUC |
|---|---|
| Standalone setup, all 16 features (= published standalone) | 0.704 |
| Comparison setup, all 16 features | 0.706 |
| Standalone setup, 5 shared features | 0.620 |
| Comparison setup, 5 shared features (= published real-only) | 0.622 |
| 5 shared + item popularity | 0.645 |
| 5 shared + recent session activity | 0.647 |
| 5 shared + user history (earlier clicks, carts, orders, days active) | 0.662 |

Swapping the training setup changes AUC by 0.002 at most. Dropping from 16 to 5 features costs 0.08, and every
feature group adds part of it back. **0.70 is the cart-abandonment result. 0.62 is only for comparing the three
cases with each other.** The comparison's synthetic-only 0.55 also crosses labels (trained on "started checkout, did
not pay", tested on "carted, not ordered"), so it is a weaker test of the synthetic data than for the other models.

## Coverage of all 8 models

| # | Model | Real-data experiment (full features) | Synthetic vs real vs combined | Why incomplete |
|---|---|---|---|---|
| 1 | Purchase intent | Yes: Online Shoppers | Yes | – |
| 2 | Fraud | Yes: card fraud + web-robot bots | Yes (bots) | Card fraud has anonymised features (V1–V28) that cannot be mapped to the synthetic file, so only bots are compared |
| 3 | Attendance | Yes: hotel bookings (+ medical, negative) | Yes (hotel) | – |
| 4 | Demand at sales open | Yes: hotel nights (weak analogue) | Yes | – |
| 5 | Demand next 24 h | Yes: hotel booking curves | Yes (24 h) | – |
| 6 | Crowd flow | **No** | **No** | Real arrival counts were fetched (MTA hourly entries at two stadium stations), but no reachable source gave event start times, so no row can be placed relative to a start and nothing can be labelled. Also hourly counts, not per 5 minutes, and station entries include non-fans. Stays synthetic. |
| 7 | Abandonment (session) | Yes: OTTO, cart-level analogue | Yes (cart-level) | The real label is cart-level, not session / checkout-level (see label limits below) |
| 8 | Abandoned checkout (at start) | **No genuine label** | **No** | Needs a "checkout started" event. OTTO and the other shop logs considered (Retailrocket, Coveo, Online Shoppers) record views, cart actions and purchases, but none records a checkout start, so this label cannot be built from them. The cart-level OTTO result (model 7) is the closest evidence. Stays synthetic. |

All 8 models are covered: 6 have real-data results and a three-way comparison, and 2 (crowd flow, checkout
abandonment) are documented as synthetic-only, with the reason and what would unblock them (a schedule file with
date, start time and venue for crowd flow; any open log with a checkout-start event for model 8).

## Label limitations: what each real label does and does not measure

Every real label is an **analogue**. The table states the gap between it and the app's label, so no result is read
as more than it is.

| Model | App label | Real label used | Gaps that limit the result |
|---|---|---|---|
| Purchase intent | Paid order for the event within 7 days of the session (`purchased_7d`) | `Revenue`: the session itself ended with a purchase (Online Shoppers) | Same session vs within 7 days: later purchases count as "no" in the real data. One shop, one year. `PageValues` leaks the outcome, so it is excluded and 0.67 is the honest score (0.82 with it). Test months (Nov–Dec) have twice the training buyer rate (20.7% vs 11.6%), a seasonal shift. |
| Fraud | Bot or scalper checkout as a reviewer would decide (`is_fraud`) | Card fraud: labelled fraudulent card transactions. Bots: `ROBOT` web session (library search engine) | Neither real dataset has scalpers (humans buying to resell), so the scalper part of the app's label is untested. Card fraud features are anonymised, so it checks the method only. Bot sessions have no timestamps: random split, optimistic numbers. Bot ≠ buyer: sessions are searches, not purchases. |
| Attendance | Ticket valid at the event not checked in (`1 - checked_in`) | Hotel booking still active 24 h before arrival that was a No-Show **or cancelled in the last day** | Last-day cancellations are counted as "did not turn up", which a ticket usually cannot do. `previous_cancellations` stands in for earlier no-shows (cancellations are not no-shows). Bookings are rooms for several nights and often groups, not single seats. Low base rate (2.7% test, 3.7% train): the AUC rests on about 410 test positives. Medical data: label is a true no-show, but there is no lead time or person history, so its 0.49 says only that context alone is not enough. |
| Demand at sales open | Tickets sold in the first 48 h / capacity | A hotel night's **total** arrivals, predicted 120 days ahead / the most arrivals of any training night | Not a 48-hour window: hotels have no "sales open" moment, so total demand stands in for early demand. "Capacity" is a proxy (busiest training night), not room count. Arrivals per night, not occupancy. 1,236 nights from two hotels: 309 test nights, so WAPE differences of ±0.03 are within noise. |
| Demand next 24 h | Tickets sold in the next 24 h | Hotel bookings made in the next 24 h for a night, sampled every 7 days up to 120 days before | Hotels sell a few rooms per night per day: 77% of 24 h labels are 0, much sparser than event ticket sales, so the 24 h WAPE (1.38 vs pace 1.31) is not a fair test. The 7-day window (0.79 vs 0.93) shows the signal. Cancellations are known in the real data but not mapped to the synthetic side. |
| Abandonment (models 7 and 8) | 7: started checkout, did not pay. 8: abandoned at checkout start | Cart add with no order of that item (or none at all) within 24 h / 7 days (OTTO) | Cart-level, not checkout-level: carting is a weaker commitment than starting checkout, so most carts are abandoned (61–72% vs the app's checkout-level rate). No payment or cart-removal event: a removed item looks the same as a forgotten one. Orders of items carted before the data period have no cart. Carts whose window runs past the data end are dropped, not counted as abandoned. Model 8 has no real label at all. |

These are limits of the open data, not errors in the experiments. Each is stated where its result is reported. The
fix is the one already planned: retrain on genuine TicketLedger data once it exists (`ML_GENUINE_FROM`), where the
labels are exact.

## Verification (2026-12-04)

- Every experiment except the OTTO stream was re-run from the fetched raw files: `ml.public_experiment` (intent,
  card fraud), `ml.public_analogues` (bots, hotel attendance, medical no-show, both hotel demand tasks) and
  `ml.public_compare all`. All JSON and Markdown reports came out **byte-identical** to the committed ones (seeded).
- The OTTO standalone result was reproduced from its cached cart rows (AUC 0.7039, same as the report). The 11.3 GB
  re-stream was not repeated.
- Every figure in this document was checked against the JSON reports. Corrections made: bot sessions 67,352 (was
  67,351); intent with month falls from 0.60 (not 0.63) to 0.54, also fixed in `ml/public_compare.py` and the
  regenerated `comparison.md`; the bots threshold note above.
- Separation from production: these modules only write to `reports/public/`. `ml.train` refuses `PUBLIC` data and
  no experiment model is registered or promoted. `reports/v0/` and the model registry were not changed.

## Reproducing

- OTTO needs a Kaggle API token. The fetch script uses the official `kaggle` package (installed in the ml-service
  venv only), which reads `KAGGLE_API_TOKEN` (or `~/.kaggle/access_token`, or the legacy `kaggle.json`); the script
  never reads or stores the token itself. `python scripts/fetch_public_datasets.py --only otto_recsys` downloads the
  11.3 GB train file (1.86 GB transfer).
- Everything else: `python scripts/fetch_public_datasets.py`, then `python -m ml.public_analogues all` and
  `python -m ml.public_experiment`. For the OTTO feature ablation (needs the cached cart rows): `python -m ml.public_otto_ablation`.

## Not done (out of scope for this round)
- **Crowd flow on real data:** needs event start times (see section 6).
- **Checkout abandonment on real data:** no open dataset records checkout starts (see sections 7 and 8).

## Files
- `apps/ml-service/scripts/fetch_public_datasets.py`: catalogue with license, citation and suitability of every
  dataset, including the rejected ones (`--list`).
- `apps/ml-service/ml/public_experiment.py` (intent, card fraud), `apps/ml-service/ml/public_analogues.py` (bots,
  hotel attendance, medical no-show, both hotel demand tasks, OTTO cart abandonment).
- `apps/ml-service/ml/public_compare.py`: synthetic vs real vs combined on shared features (reads the cached OTTO
  cart rows `data/public/otto_recsys/cart_rows.csv`, written by `python -m ml.public_analogues otto_cart_abandonment`).
- `apps/ml-service/ml/public_otto_ablation.py`: why the OTTO standalone and comparison AUCs differ (feature ablation).
- `apps/ml-service/reports/public/*.md|json`: one report per experiment.

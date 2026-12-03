# Real-world datasets for the 8 ML models: research and experiments

Status: 2026-12-03. Goal agreed with the team: for **every** model, look for a real, openly licensed dataset, check
its features and labels, adapt it to the model's task and train / evaluate wherever it fits. Document the models with
no suitable dataset.

**Rules for all of this work**
- These are **experiments, separate from production.** Public data is data-source class `PUBLIC`: `ml.train` refuses
  it, nothing here is registered, promoted, compared with app models or used by the app.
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
| 6 | Crowd flow | MTA hourly subway entries at stadium stations (NY Open Data) **+ game start times** | entries per hour around the start | Ridership fetched (52,500 station-hours). **Start times blocked** | **Waiting for a decision** |
| 7 | Abandonment (session) | OTTO train split (CC BY 4.0): clicks, carts, orders | **cart-level analogue only**: cart add → item / any order within 24 h, item within 7 days | code ready, tested on dummy data | **Waiting: Kaggle token in this session** |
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

**Bots (new):** 67,351 labelled sessions of a university library search engine (20% bots). Two variants: only the
timing / volume features the app also records, and all 35 features (adds content and navigation features).

| Features | AUC | Flags at 1% false flags: precision / bots caught |
|---|---|---|
| Timing only | 0.947 | 0.92 / 0.29 |
| All 35 | 0.996 | 0.95 / 0.93 |
| Rule: many requests at short intervals | 0.188 | 0.03 / 0.01 |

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

A better analogue was prepared: MLB games 2022–2024 with real attendance (≈7,000 events, from ESPN's public
schedule API). It is not fetched: see "Decisions needed".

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
The start times are the missing piece; see "Decisions needed".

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
Rejected: Retailrocket (Kaggle, license not confirmed), Coveo SIGIR 2021 (research agreement), Zenodo "Fashion
E-Commerce Customer Churn" (CC BY 4.0 but synthetic: generated names and e-mail domains), Kaggle synthetic shops.

## Decisions needed

1. **Kaggle token for OTTO (model 7; model 8 has no valid label).** The fetch script uses the official `kaggle`
   package (installed in the ml-service venv only), which reads `KAGGLE_API_TOKEN` (or `~/.kaggle/access_token`, or the
   legacy `kaggle.json`); the script never reads or stores the token itself. Download: `python
   scripts/fetch_public_datasets.py --only otto_recsys` (~11 GB, on the D: drive).
2. **Game start times for crowd flow (and the better demand analogue).**
   - MLB's own schedule API (`statsapi.mlb.com`) is refused by this network's DNS ("Query refused").
   - ESPN's public schedule API refuses the fetch script (HTTP 403).
   - Retrosheet is unreachable from this network.
   Options: allow one of these (for example MLB's API through another DNS, or ESPN), or provide a schedule file
   (game date, start time, venue), or keep crowd flow synthetic and document it.

## Files
- `apps/ml-service/scripts/fetch_public_datasets.py`: catalogue with license, citation and suitability of every
  dataset, including the rejected ones (`--list`).
- `apps/ml-service/ml/public_experiment.py` (intent, card fraud), `apps/ml-service/ml/public_analogues.py` (bots,
  hotel attendance, medical no-show, both hotel demand tasks).
- `apps/ml-service/reports/public/*.md|json`: one report per experiment.

# Synthetic vs real vs combined: comparison for the models with a real dataset

Development experiment, separate from production (nothing registered or used by the app). For each model the synthetic v0 file and the real public dataset are mapped to the **same shared features and label**; three models are trained and all are tested on the **same held-out real test period**:

- **Case 1, synthetic only:** trained on the synthetic v0 rows.
- **Case 2, real only:** trained on the real training period.
- **Case 3, combined:** synthetic + real training rows, each source given equal total weight.

Yes/no models: **AUC** is the main score (0.5 = guessing, 1.0 = perfect). **Accuracy** is at a 0.5 probability cut-off and is shown next to the accuracy of always guessing the more common answer, because with rare outcomes a high accuracy can mean nothing. Count models: **WAPE** = total absolute error / total actual (lower is better; 0.30 = off by 30% overall).

## Yes/no models (tested on real data)

| Model | Real test rows | Outcome rate | AUC: synthetic / real / combined | Accuracy: synthetic / real / combined | Always-majority accuracy |
|---|---|---|---|---|---|
| Purchase intent | 4,725 | 20.7% bought | 0.6667 / 0.6023 / 0.6037 | 0.381 / 0.7934 / 0.792 | 0.7934 |
| Fraud (automated buyers) | 13,471 | 20.0% fraud / bot | 0.644 / 0.9155 / 0.9087 | 0.6923 / 0.8537 / 0.849 | 0.7996 |
| Attendance (no-show) | 15,577 | 2.7% did not turn up | 0.3966 / 0.6403 / 0.6628 | 0.9706 / 0.9734 / 0.9735 | 0.9734 |
| Abandonment (session; cart-level on real data) | 170,113 | 71.8% abandoned | 0.5526 / 0.6218 / 0.5969 | 0.282 / 0.7168 / 0.6445 | 0.7182 |

## Count models (tested on real data)

| Model | Real test rows | WAPE: synthetic / real / combined | Mean error: synthetic / real / combined |
|---|---|---|---|
| Demand at sales open | 309 | 0.3264 / 0.2983 / 0.3184 | 29.712 / 27.159 / 28.985 |
| Demand after publication (next 24 h) | 7,128 | 2.178 / 1.3742 / 1.441 | 0.904 / 0.571 / 0.598 |

## What the results show

- **Purchase intent:** best on real test data: synthetic only (AUC 0.6667); synthetic only 0.6667, real only 0.6023, combined 0.6037.
- **Fraud (automated buyers):** best on real test data: real only (AUC 0.9155); synthetic only 0.644, real only 0.9155, combined 0.9087.
- **Attendance (no-show):** best on real test data: combined (AUC 0.6628); synthetic only 0.3966, real only 0.6403, combined 0.6628.
- **Demand at sales open:** best on real test data: real only (WAPE 0.2983); synthetic only 0.3264, real only 0.2983, combined 0.3184.
- **Demand after publication (next 24 h):** best on real test data: real only (WAPE 1.3742); synthetic only 2.178, real only 1.3742, combined 1.441.
- **Abandonment (session; cart-level on real data):** best on real test data: real only (AUC 0.6218); synthetic only 0.5526, real only 0.6218, combined 0.5969.

How to read this:
- A synthetic-only AUC above 0.5 means the patterns written into the synthetic generator also exist in real behaviour; below 0.5 (attendance) means the real relationship runs the other way for those shared features.
- Synthetic-only accuracy is low for intent and abandonment because the synthetic outcome rates differ from the real ones, so a 0.5 cut-off is in the wrong place. AUC does not depend on the cut-off.
- With rare outcomes (attendance, 2.7% no-shows) every case is about as accurate as always answering "turns up"; only AUC separates them.
- Next-24-hour hotel demand is mostly 0 or 1 booking per night, so WAPE is above 1 for all cases; compare the cases with each other, not with the other models.
- Only the shared features are used here, so these numbers are lower than the full-feature results in the other reports in this folder.

## Which dataset each model used, and how it was made to fit

### Purchase intent

- **Synthetic:** `behavior_sequences.csv`, label purchased_7d (paid order for the event within 7 days) (100,000 rows).
- **Real:** Online Shoppers Purchasing Intention Dataset (CC BY 4.0 (Creative Commons Attribution 4.0 International); credit required), label Revenue (the session ended with a purchase) (7,056 train / 549 calibration / 4,725 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| views | event_views | ProductRelated (product pages viewed) |
| duration_s | session_duration_seconds | sum of the three page-type durations |
| returning | customer_prior_sessions > 0 | VisitorType = Returning_Visitor |
| weekend | ts on Saturday/Sunday | Weekend |

Not mapped (exists on one side only): synthetic: price, seat selections, days to event, checkout started; real: PageValues (leaks the outcome), bounce/exit rates; both: month (the real data covers one year, so the Nov-Dec test months are never seen in training; with month the real-only AUC falls from 0.60 to 0.54).

### Fraud (automated buyers)

- **Synthetic:** `fraud_purchases.csv`, label is_fraud (bot and scalper checkouts, as a reviewer would decide) (51,500 rows).
- **Real:** Web robot detection - Server logs (labelled sessions with features) (CC BY 4.0 (Zenodo record metadata, checked 2026-12-03)), label ROBOT (bot web session) (40,410 train / 13,471 calibration / 13,471 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| rate_per_min | clicks_per_minute | NUMBER_OF_REQUESTS / TOTAL_DURATION x 60 |
| duration_s | checkout_duration_seconds | TOTAL_DURATION |
| night | ts hour 00-05 | NIGHT share >= 0.5 |

Not mapped (exists on one side only): synthetic: account links, order history, payment failures, seat attempts; real: page types, HTTP codes, content features.

### Attendance (no-show)

- **Synthetic:** `attendance_no_show.csv`, label 1 - checked_in (150,000 rows).
- **Real:** Hotel booking demand datasets (two Portuguese hotels, arrivals Jul 2015 - Aug 2017) (CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday), label No-Show, or cancelled in the last day (hotel booking still active 24 h before arrival) (46,730 train / 15,577 calibration / 15,577 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| lead_days | days_before_event_purchased | lead_time |
| weekday | day_of_week | arrival weekday |
| month | event_start month | arrival month |
| party | tickets_in_order | adults + children + babies |
| price_rel | ticket_price_rel | adr / hotel's median adr (training period) |
| prior_no_shows | customer_prior_no_shows | previous_cancellations |
| prior_attended | customer_prior_attended | previous_bookings_not_canceled |
| repeat | customer_prior_tickets > 0 | is_repeated_guest |

Not mapped (exists on one side only): synthetic: tier, start hour, transfers, event size; real: deposit, channel, special requests, meal.

### Demand at sales open

- **Synthetic:** `event_demand.csv`, label sales_48h / venue_capacity (first-48 h sell-through) (5,000 rows).
- **Real:** Hotel booking demand datasets (two Portuguese hotels, arrivals Jul 2015 - Aug 2017) (CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday), label a night's total bookings / hotel capacity, predicted 120 days ahead (927 train / 0 calibration / 309 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| weekday | day_of_week | arrival weekday |
| month | start_month | arrival month |
| history_rate | organizer_past_sell_through_48h | average of the last 8 same-weekday nights / capacity |

Not mapped (exists on one side only): synthetic: price, event type, city, lead days, start hour; real: none beyond the calendar.

### Demand after publication (next 24 h)

- **Synthetic:** `demand_hourly.csv`, label sales_next_24h / venue_capacity (60,000 rows).
- **Real:** Hotel booking demand datasets (two Portuguese hotels, arrivals Jul 2015 - Aug 2017) (CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday), label bookings in the next 24 h / hotel capacity (21,402 train / 0 calibration / 7,128 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| days_left | days_until_event | days before the night |
| sold_rate | sell_through_so_far | bookings so far / capacity |
| last24_rate | sold_last_24h / venue_capacity | bookings in the last day / capacity |
| weekday | day_of_week | arrival weekday |
| month | start_month | arrival month |

Not mapped (exists on one side only): synthetic: price, organizer history, hours since sales open; real: cancellations so far.

### Abandonment (session; cart-level on real data)

- **Synthetic:** `behavior_sequences.csv (sessions that started checkout)`, label checkout_abandoned (started checkout, did not pay) (19,318 rows).
- **Real:** OTTO session dataset, train split (4 weeks of complete user activity: clicks, carts, orders) (CC BY 4.0 (dataset README, checked 2026-12-03); code MIT), label cart add with no order of that item within 24 h (OTTO has no checkout-start event) (215,129 train / 210,823 calibration / 170,113 test rows).

| Shared feature | Synthetic column | Real column (adapted) |
|---|---|---|
| item_views | event_views | clicks on the item before the cart add |
| prior_purchases | customer_prior_purchases | earlier order checkouts (distinct order times) |
| first_time | customer_prior_purchases = 0 | no earlier order |
| hour | ts hour | cart hour |
| weekday | ts weekday | cart weekday |

Not mapped (exists on one side only): synthetic: price, seat selections, days to event, session length; real: item popularity, recent cart activity.

## Models without a real-data comparison

- **Crowd flow:** no reachable source of event start times, so real arrival data could not be labelled (see docs/ml-public-dataset-research.md, section 6). Synthetic only.
- **Abandoned checkout (at checkout start):** no open dataset records checkout starts. Synthetic only; the cart-level comparison above is the closest real analogue.

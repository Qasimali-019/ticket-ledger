# PUBLIC analogue: cart abandonment on OTTO (train split)

**Source:** Philipp Normann, Sophie Baumeister & Timo Wilm (2023). OTTO Recommender Systems Dataset. https://github.com/otto-de/recsys-dataset License: CC BY 4.0 (dataset README, checked 2026-12-03); code MIT. A German webshop, not ticketing; experiment only.

Sample: every 20th user (644,989 users, 10,828,497 events, 844,997 cart adds over 28.0 days).
Split: week 1: item statistics only; week 2: train; week 3: calibration; week 4: test (carts whose outcome window runs past the end of the data are dropped).

| Label (1 = abandoned) | Test rows | Abandon rate | AUC | Avg precision | Top-10% share | Brier (base rate) | Calibration error | Rule AUC |
|---|---|---|---|---|---|---|---|---|
| Item not ordered within 24 h | 170,113 | 71.8% | 0.7039 | 0.847 | 0.9167 | 0.18098 (0.20279) | 0.0073 | 0.5915 |
| No order at all within 24 h | 170,113 | 60.5% | 0.6938 | 0.7562 | 0.8353 | 0.21295 (0.23985) | 0.0113 | 0.6069 |
| Item not ordered within 7 days | 210,823 | 68.7% | 0.687 | 0.8138 | 0.8917 | 0.19484 (0.21561) | 0.0097 | 0.5817 |

Rule: no earlier order by this user, and the item was not clicked before the cart add.
The 7-day label needs 7 days of future, so no week-4 cart qualifies: it trains on days 7-10, calibrates on days 11-13 and tests on week 3 (days 14-20).

**Limits.** OTTO records clicks, carts and orders only. There is no checkout-start, payment or cart-removal event, so the app's two abandonment labels (abandoned after starting checkout; abandoned checkout at its start) cannot be built: this is the cart-level analogue for both. Orders of items carted before the data period have no cart; carts removed from the basket look the same as forgotten ones.

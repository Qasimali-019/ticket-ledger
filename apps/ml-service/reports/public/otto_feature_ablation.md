# OTTO: why the standalone and the comparison results differ

Same carts, label (item not ordered within 24 h) and split (week 2 train, week 3 calibration, week 4 test: 170,113 test carts, 71.8% abandoned). Only the features and the training setup change.

| Run | Test AUC |
|---|---|
| Standalone setup, all 16 features (the published standalone result) | 0.7039 |
| Comparison setup, all 16 features | 0.7059 |
| Standalone setup, 5 shared features | 0.6198 |
| Comparison setup, 5 shared features (the published real-only case) | 0.6218 |
| Standalone setup, 5 shared + item popularity (week-1 clicks, carts, order rate) | 0.6453 |
| Standalone setup, 5 shared + recent session activity (events/carts last 1 h / 24 h, time since last event, item carted before) | 0.6467 |
| Standalone setup, 5 shared + user history (earlier clicks, carts, orders, days active) | 0.6618 |

Standalone setup: `ml.public_analogues._classifier` (up to 400 trees, early stopping). Comparison setup: `ml.public_compare._fit_clf` (300 trees, no early stopping, equal source weights; with one source the weights are all 1).

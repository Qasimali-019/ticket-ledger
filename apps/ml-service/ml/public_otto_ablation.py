"""
Why the standalone OTTO result (AUC 0.70) is higher than the real-only case of the comparison (AUC 0.62).
Development experiment only; nothing here is registered or used by the app.

Both runs use the same carts, label (item not ordered within 24 h) and split (week 2 train, week 3 calibration,
week 4 test). They differ in two things: the feature set (16 OTTO features vs the 5 shared with the synthetic file)
and the training setup (ml.public_analogues._classifier vs ml.public_compare._fit_clf). This script swaps one at a
time and adds feature groups back to the 5 shared features.

    python -m ml.public_otto_ablation

Reads the cached cart rows (data/public/otto_recsys/cart_rows.csv, written by
`python -m ml.public_analogues otto_cart_abandonment`), writes reports/public/otto_feature_ablation.json / .md.
"""

import json
import os

import pandas as pd

from . import metrics
from .public_analogues import OUT, _classifier, _load
from .public_compare import _fit_clf

FULL = ["hour", "weekday", "prior_clicks", "prior_carts", "prior_orders", "prior_order_batches", "days_active", "events_last_1h",
        "carts_last_1h", "carts_last_24h", "clicks_on_item", "item_carted_before", "secs_since_prev", "item_clicks_w1",
        "item_carts_w1", "item_order_rate_w1"]
SHARED = ["item_views", "prior_purchases", "first_time", "hour", "weekday"]
GROUPS = {
    "item popularity (week-1 clicks, carts, order rate)": ["item_clicks_w1", "item_carts_w1", "item_order_rate_w1"],
    "recent session activity (events/carts last 1 h / 24 h, time since last event, item carted before)":
        ["events_last_1h", "carts_last_1h", "carts_last_24h", "secs_since_prev", "item_carted_before"],
    "user history (earlier clicks, carts, orders, days active)": ["prior_clicks", "prior_carts", "prior_orders", "days_active"],
}


def main(seed=0):
    _, d = _load("otto_recsys")
    df = pd.read_csv(os.path.join(d, "cart_rows.csv"))
    x = df[df["observable_24h"]].copy()
    x = x.assign(y=x["ab_item_24h"], item_views=x["clicks_on_item"], prior_purchases=x["prior_order_batches"],
                 first_time=(x["prior_order_batches"] == 0).astype(int))
    tr, ca, te = x[x["day"].between(7, 13)], x[x["day"].between(14, 20)], x[x["day"] >= 21]
    y = te["y"].to_numpy()

    def auc(feats, setup):
        if setup == "standalone":
            p = _classifier(tr, ca, te, feats, [], y="y", seed=seed)[1]
        else:
            p = _fit_clf([tr], [ca], feats, seed)(te[feats])
        return round(metrics.auc(y, p), 4)

    rows = [("Standalone setup, all 16 features (the published standalone result)", auc(FULL, "standalone")),
            ("Comparison setup, all 16 features", auc(FULL, "compare")),
            ("Standalone setup, 5 shared features", auc(SHARED, "standalone")),
            ("Comparison setup, 5 shared features (the published real-only case)", auc(SHARED, "compare"))]
    rows += [(f"Standalone setup, 5 shared + {g}", auc(SHARED + f, "standalone")) for g, f in GROUPS.items()]
    res = {"label": "ab_item_24h (item not ordered within 24 h)", "rows": {"train": len(tr), "calibration": len(ca), "test": len(te)},
           "abandon_rate_test": round(float(y.mean()), 4), "shared_features": SHARED, "full_features": FULL,
           "auc": {name: v for name, v in rows}}
    L = ["# OTTO: why the standalone and the comparison results differ", "",
         "Same carts, label (item not ordered within 24 h) and split (week 2 train, week 3 calibration, week 4 test: "
         f"{len(te):,} test carts, {y.mean():.1%} abandoned). Only the features and the training setup change.", "",
         "| Run | Test AUC |", "|---|---|"]
    L += [f"| {name} | {v} |" for name, v in rows]
    L += ["", "Standalone setup: `ml.public_analogues._classifier` (up to 400 trees, early stopping). Comparison setup: "
          "`ml.public_compare._fit_clf` (300 trees, no early stopping, equal source weights; with one source the weights are all 1)."]
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "otto_feature_ablation.json"), "w") as fh:
        json.dump(res, fh, indent=2)
    with open(os.path.join(OUT, "otto_feature_ablation.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")
    return res


if __name__ == "__main__":
    print(json.dumps(main()["auc"], indent=2))

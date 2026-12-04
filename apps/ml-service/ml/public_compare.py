"""
Synthetic vs real vs combined (development experiment; nothing here is registered or used by the app).

For each model that has a real public dataset, the synthetic v0 file and the real dataset are mapped to the SAME
shared features (the columns that mean the same thing in both) and the same label, then three models are trained:

    Case 1  synthetic only      trained on the synthetic v0 rows
    Case 2  real only           trained on the real training period
    Case 3  combined            synthetic + real training rows, each source given equal total weight

All three are tested on the SAME held-out real test period (the newest real data), so the cases are comparable.
Each case is calibrated on its own sources (case 1 on later synthetic rows, case 2 on the real calibration period,
case 3 on both), so no case sees real test data.

    python -m ml.public_compare [intent|fraud_bots|attendance|demand_open|demand_next|abandonment|all]

Writes reports/public/compare_<model>.json and reports/public/comparison.md / comparison.json (all models).
The synthetic-only results on synthetic test data with all features come from reports/v0/ (the app's v0 training).
"""

import json
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.isotonic import IsotonicRegression

from . import metrics
from .public_analogues import OUT, PUBLIC, _hotels, _load, _nights, DAY_MS

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYN = os.path.join(BASE, "data")
V0 = os.path.join(BASE, "reports", "v0")
WEEKDAY = {d: i for i, d in enumerate(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])}


def _syn(name, cols):
    df = pd.read_csv(os.path.join(SYN, f"{name}.csv"), usecols=cols)
    df["_t"] = pd.to_datetime(df["ts"], utc=True)
    return df.sort_values("_t", kind="stable").reset_index(drop=True)


def _syn_split(df, frac=0.8):
    n = int(len(df) * frac)
    return df.iloc[:n], df.iloc[n:]


# ---------------------------------------------------------------------------------------------
# Feature mappings: each returns synthetic train/cal, real train/cal/test, the shared features and the mapping table
# ---------------------------------------------------------------------------------------------
def spec_attendance():
    s = _syn("attendance_no_show", ["ts", "event_start", "day_of_week", "days_before_event_purchased", "tickets_in_order", "ticket_price_rel",
                                    "customer_prior_tickets", "customer_prior_attended", "customer_prior_no_shows", "checked_in"])
    s = s.assign(lead_days=s["days_before_event_purchased"], weekday=s["day_of_week"].map(WEEKDAY), month=pd.to_datetime(s["event_start"]).dt.month,
                 party=s["tickets_in_order"], price_rel=s["ticket_price_rel"], prior_no_shows=s["customer_prior_no_shows"],
                 prior_attended=s["customer_prior_attended"], repeat=(s["customer_prior_tickets"] > 0).astype(int), y=1 - s["checked_in"])
    man, h = _hotels()
    late = (h["reservation_status"] == "Canceled") & ((h["arrival"] - h["status_date"]).dt.days <= 1)
    r = h[(h["reservation_status"] != "Canceled") | late].sort_values("arrival", kind="stable").reset_index(drop=True)
    n = len(r)
    med_adr = r.iloc[: int(n * 0.6)].groupby("hotel")["adr"].median()
    r = r.assign(lead_days=r["lead_time"], weekday=r["arrival"].dt.dayofweek, month=r["arrival"].dt.month,
                 party=r["adults"] + r["children"].fillna(0) + r["babies"], price_rel=r["adr"] / r["hotel"].map(med_adr),
                 prior_no_shows=r["previous_cancellations"], prior_attended=r["previous_bookings_not_canceled"], repeat=r["is_repeated_guest"],
                 y=(r["reservation_status"] != "Check-Out").astype(int))
    st, sc = _syn_split(s)
    return dict(name="attendance", model="Attendance (no-show)", task="clf", positive="did not turn up", real=man, syn_file="attendance_no_show.csv",
                syn_label="1 - checked_in", real_label="No-Show, or cancelled in the last day (hotel booking still active 24 h before arrival)",
                feats=["lead_days", "weekday", "month", "party", "price_rel", "prior_no_shows", "prior_attended", "repeat"],
                mapping=[("lead_days", "days_before_event_purchased", "lead_time"), ("weekday", "day_of_week", "arrival weekday"),
                         ("month", "event_start month", "arrival month"), ("party", "tickets_in_order", "adults + children + babies"),
                         ("price_rel", "ticket_price_rel", "adr / hotel's median adr (training period)"),
                         ("prior_no_shows", "customer_prior_no_shows", "previous_cancellations"),
                         ("prior_attended", "customer_prior_attended", "previous_bookings_not_canceled"),
                         ("repeat", "customer_prior_tickets > 0", "is_repeated_guest")],
                not_mapped="synthetic: tier, start hour, transfers, event size; real: deposit, channel, special requests, meal",
                syn_tr=st, syn_ca=sc, real_tr=r.iloc[: int(n * 0.6)], real_ca=r.iloc[int(n * 0.6): int(n * 0.8)], real_te=r.iloc[int(n * 0.8):], v0="attendance")


def spec_intent():
    s = _syn("behavior_sequences", ["ts", "event_views", "session_duration_seconds", "customer_prior_sessions", "purchased_7d"])
    s = s.assign(views=s["event_views"], duration_s=s["session_duration_seconds"], returning=(s["customer_prior_sessions"] > 0).astype(int),
                 weekend=s["_t"].dt.dayofweek.isin([5, 6]).astype(int), month=s["_t"].dt.month, y=s["purchased_7d"])
    man, d = _load("online_shoppers")
    r = pd.read_csv(os.path.join(d, "online_shoppers_intention.csv"))
    months = {"Feb": 2, "Mar": 3, "May": 5, "June": 6, "Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12}
    r = r.assign(views=r["ProductRelated"], duration_s=r["Administrative_Duration"] + r["Informational_Duration"] + r["ProductRelated_Duration"],
                 returning=(r["VisitorType"] == "Returning_Visitor").astype(int), weekend=r["Weekend"].astype(str).str.upper().eq("TRUE").astype(int),
                 month=r["Month"].map(months), y=r["Revenue"].astype(str).str.upper().eq("TRUE").astype(int))
    st, sc = _syn_split(s)
    return dict(name="intent", model="Purchase intent", task="clf", positive="bought", real=man, syn_file="behavior_sequences.csv",
                syn_label="purchased_7d (paid order for the event within 7 days)", real_label="Revenue (the session ended with a purchase)",
                # month is NOT used: the real data covers one year, so the test months (Nov-Dec) never appear in training
                feats=["views", "duration_s", "returning", "weekend"],
                mapping=[("views", "event_views", "ProductRelated (product pages viewed)"),
                         ("duration_s", "session_duration_seconds", "sum of the three page-type durations"),
                         ("returning", "customer_prior_sessions > 0", "VisitorType = Returning_Visitor"),
                         ("weekend", "ts on Saturday/Sunday", "Weekend")],
                not_mapped="synthetic: price, seat selections, days to event, checkout started; real: PageValues (leaks the outcome), "
                           "bounce/exit rates; both: month (the real data covers one year, so the Nov-Dec test months are never seen in "
                           "training; with month the real-only AUC falls from 0.60 to 0.54)",
                syn_tr=st, syn_ca=sc, real_tr=r[r["month"] <= 9], real_ca=r[r["month"] == 10], real_te=r[r["month"] >= 11], v0="intent")


def spec_fraud_bots(seed=0):
    s = _syn("fraud_purchases", ["ts", "checkout_duration_seconds", "clicks_per_minute", "is_fraud"])
    s = s.assign(rate_per_min=s["clicks_per_minute"], duration_s=s["checkout_duration_seconds"], night=s["_t"].dt.hour.between(0, 5).astype(int), y=s["is_fraud"])
    man, d = _load("web_robot_detection")
    r = pd.read_csv(os.path.join(d, "simple_features.csv"))
    r = r.assign(rate_per_min=r["NUMBER_OF_REQUESTS"] / np.maximum(r["TOTAL_DURATION"], 1.0) * 60.0, duration_s=r["TOTAL_DURATION"],
                 night=(r["NIGHT"] >= 0.5).astype(int), y=r["ROBOT"].astype(int))
    rng = np.random.default_rng(seed)
    part = np.empty(len(r), dtype=int)
    for k in (0, 1):
        ids = rng.permutation(np.flatnonzero(r["y"] == k))
        part[ids[: int(0.6 * len(ids))]], part[ids[int(0.6 * len(ids)): int(0.8 * len(ids))]], part[ids[int(0.8 * len(ids)):]] = 0, 1, 2
    st, sc = _syn_split(s)
    return dict(name="fraud_bots", model="Fraud (automated buyers)", task="clf", positive="fraud / bot", real=man, syn_file="fraud_purchases.csv",
                syn_label="is_fraud (bot and scalper checkouts, as a reviewer would decide)", real_label="ROBOT (bot web session)",
                feats=["rate_per_min", "duration_s", "night"],
                mapping=[("rate_per_min", "clicks_per_minute", "NUMBER_OF_REQUESTS / TOTAL_DURATION x 60"),
                         ("duration_s", "checkout_duration_seconds", "TOTAL_DURATION"), ("night", "ts hour 00-05", "NIGHT share >= 0.5")],
                not_mapped="synthetic: account links, order history, payment failures, seat attempts; real: page types, HTTP codes, content features",
                syn_tr=st, syn_ca=sc, real_tr=r[part == 0], real_ca=r[part == 1], real_te=r[part == 2], v0="fraud")


def _hotel_caps(h, until):
    """A hotel's 'capacity' for rates: its largest number of bookings for one night in the training period."""
    n = _nights(h)
    return n[n["arrival"] <= until].groupby("hotel")["bookings"].max()


def spec_demand_open(horizon=120):
    s = _syn("event_demand", ["ts", "day_of_week", "start_month", "venue_capacity", "organizer_past_sell_through_48h", "sales_48h"])
    s = s.assign(weekday=s["day_of_week"].map(WEEKDAY), month=s["start_month"], history_rate=s["organizer_past_sell_through_48h"],
                 cap=s["venue_capacity"], y=s["sales_48h"] / s["venue_capacity"])
    man, h = _hotels()
    nights = _nights(h)
    rows = []
    for hotel, g in nights.groupby("hotel"):
        ser = g.set_index("arrival")["bookings"]
        for night, val in ser.items():
            past = ser[ser.index <= night - pd.Timedelta(days=horizon)]
            if len(past) < 56:
                continue
            rows.append({"hotel": hotel, "arrival": night, "bookings": val, "weekday": night.dayofweek, "month": night.month,
                         "past_wd_8": past[past.index.dayofweek == night.dayofweek].iloc[-8:].mean()})
    r = pd.DataFrame(rows).sort_values("arrival", kind="stable").reset_index(drop=True)
    n = len(r)
    caps = _hotel_caps(h, r.iloc[int(n * 0.75) - 1]["arrival"])
    r = r.assign(cap=r["hotel"].map(caps), history_rate=r["past_wd_8"] / r["hotel"].map(caps), y=r["bookings"] / r["hotel"].map(caps))
    st, sc = _syn_split(s)
    return dict(name="demand_open", model="Demand at sales open", task="reg", real=man, syn_file="event_demand.csv",
                syn_label="sales_48h / venue_capacity (first-48 h sell-through)",
                real_label=f"a night's total bookings / hotel capacity, predicted {horizon} days ahead",
                feats=["weekday", "month", "history_rate"],
                mapping=[("weekday", "day_of_week", "arrival weekday"), ("month", "start_month", "arrival month"),
                         ("history_rate", "organizer_past_sell_through_48h", "average of the last 8 same-weekday nights / capacity")],
                not_mapped="synthetic: price, event type, city, lead days, start hour; real: none beyond the calendar",
                syn_tr=st, syn_ca=sc, real_tr=r.iloc[: int(n * 0.75)], real_ca=r.iloc[: 0], real_te=r.iloc[int(n * 0.75):], v0="demand")


def spec_demand_next(step=7, max_days=120):
    s = _syn("demand_hourly", ["ts", "day_of_week", "start_month", "venue_capacity", "days_until_event", "sold_last_24h", "sell_through_so_far", "sales_next_24h"])
    s = s.assign(days_left=s["days_until_event"], sold_rate=s["sell_through_so_far"], last24_rate=s["sold_last_24h"] / s["venue_capacity"],
                 weekday=s["day_of_week"].map(WEEKDAY), month=s["start_month"], cap=s["venue_capacity"], y=s["sales_next_24h"] / s["venue_capacity"])
    man, h = _hotels()
    h = h[h["lead_time"] <= max_days + 1]
    rows = []
    for (hotel, night), g in h.groupby(["hotel", "arrival"]):
        made = (night - g["booked"]).dt.days.to_numpy()
        for d in range(max_days, 0, -step):
            rows.append({"hotel": hotel, "arrival": night, "days_left": d, "weekday": night.dayofweek, "month": night.month,
                         "sold": int((made > d).sum()), "last_1d": int(((made > d) & (made <= d + 1)).sum()), "next": int((made == d).sum())})
    r = pd.DataFrame(rows).sort_values("arrival", kind="stable").reset_index(drop=True)
    cut = r["arrival"].quantile(0.75)
    caps = _hotel_caps(h, cut)
    c = r["hotel"].map(caps)
    r = r.assign(cap=c, sold_rate=r["sold"] / c, last24_rate=r["last_1d"] / c, y=r["next"] / c)
    st, sc = _syn_split(s)
    return dict(name="demand_next", model="Demand after publication (next 24 h)", task="reg", real=man, syn_file="demand_hourly.csv",
                syn_label="sales_next_24h / venue_capacity", real_label="bookings in the next 24 h / hotel capacity",
                feats=["days_left", "sold_rate", "last24_rate", "weekday", "month"],
                mapping=[("days_left", "days_until_event", "days before the night"), ("sold_rate", "sell_through_so_far", "bookings so far / capacity"),
                         ("last24_rate", "sold_last_24h / venue_capacity", "bookings in the last day / capacity"),
                         ("weekday", "day_of_week", "arrival weekday"), ("month", "start_month", "arrival month")],
                not_mapped="synthetic: price, organizer history, hours since sales open; real: cancellations so far",
                syn_tr=st, syn_ca=sc, real_tr=r[r["arrival"] <= cut], real_ca=r.iloc[:0], real_te=r[r["arrival"] > cut], v0="demand_hourly")


def spec_abandonment():
    s = _syn("behavior_sequences", ["ts", "event_views", "customer_prior_purchases", "checkout_started", "checkout_abandoned"])
    s = s[s["checkout_started"] == 1]
    s = s.assign(item_views=s["event_views"], prior_purchases=s["customer_prior_purchases"], first_time=(s["customer_prior_purchases"] == 0).astype(int),
                 hour=s["_t"].dt.hour, weekday=s["_t"].dt.dayofweek, y=s["checkout_abandoned"])
    man, d = _load("otto_recsys")
    path = os.path.join(d, "cart_rows.csv")
    if not os.path.exists(path):
        raise FileNotFoundError(path)
    r = pd.read_csv(path, usecols=["day", "hour", "weekday", "clicks_on_item", "prior_order_batches", "observable_24h", "ab_item_24h"])
    r = r[r["observable_24h"]]
    r = r.assign(item_views=r["clicks_on_item"], prior_purchases=r["prior_order_batches"], first_time=(r["prior_order_batches"] == 0).astype(int), y=r["ab_item_24h"])
    st, sc = _syn_split(s)
    return dict(name="abandonment", model="Abandonment (session; cart-level on real data)", task="clf", positive="abandoned", real=man,
                syn_file="behavior_sequences.csv (sessions that started checkout)", syn_label="checkout_abandoned (started checkout, did not pay)",
                real_label="cart add with no order of that item within 24 h (OTTO has no checkout-start event)",
                feats=["item_views", "prior_purchases", "first_time", "hour", "weekday"],
                mapping=[("item_views", "event_views", "clicks on the item before the cart add"),
                         ("prior_purchases", "customer_prior_purchases", "earlier order checkouts (distinct order times)"),
                         ("first_time", "customer_prior_purchases = 0", "no earlier order"), ("hour", "ts hour", "cart hour"),
                         ("weekday", "ts weekday", "cart weekday")],
                not_mapped="synthetic: price, seat selections, days to event, session length; real: item popularity, recent cart activity",
                syn_tr=st, syn_ca=sc, real_tr=r[r["day"].between(7, 13)], real_ca=r[r["day"].between(14, 20)], real_te=r[r["day"] >= 21], v0="abandonment")


SPECS = {"intent": spec_intent, "fraud_bots": spec_fraud_bots, "attendance": spec_attendance, "demand_open": spec_demand_open,
         "demand_next": spec_demand_next, "abandonment": spec_abandonment}


# ---------------------------------------------------------------------------------------------
# Training and scoring
# ---------------------------------------------------------------------------------------------
def _equal_weights(*parts):
    """Each source gets the same total weight, whatever its row count."""
    return np.concatenate([np.full(len(p), 1.0 / max(len(p), 1)) for p in parts]) * sum(len(p) for p in parts) / len(parts)


def _fit_clf(train_parts, cal_parts, feats, seed=0):
    X = pd.concat([p[feats] for p in train_parts]); y = np.concatenate([p["y"].to_numpy() for p in train_parts])
    model = HistGradientBoostingClassifier(max_leaf_nodes=31, min_samples_leaf=40, l2_regularization=1.0, learning_rate=0.06, max_iter=300,
                                           random_state=seed).fit(X, y, sample_weight=_equal_weights(*train_parts))
    Xc = pd.concat([p[feats] for p in cal_parts]); yc = np.concatenate([p["y"].to_numpy() for p in cal_parts])
    iso = IsotonicRegression(out_of_bounds="clip", y_min=0, y_max=1).fit(model.predict_proba(Xc)[:, 1], yc, sample_weight=_equal_weights(*cal_parts))
    return lambda X: iso.predict(model.predict_proba(X)[:, 1])


def _fit_reg(train_parts, feats, seed=0):
    X = pd.concat([p[feats] for p in train_parts]); y = np.concatenate([p["y"].to_numpy() for p in train_parts])
    model = HistGradientBoostingRegressor(loss="poisson", max_iter=300, learning_rate=0.05, min_samples_leaf=20, random_state=seed)
    model.fit(X, y, sample_weight=_equal_weights(*train_parts))
    return model.predict


def _clf_scores(y, p):
    pred = (p >= 0.5).astype(int)
    majority = max(y.mean(), 1 - y.mean())
    return {"auc": round(metrics.auc(y, p), 4), "accuracy": round(float((pred == y).mean()), 4),
            "accuracy_always_majority": round(float(majority), 4), "balanced_accuracy": round(metrics.balanced_accuracy(y, pred), 4),
            "brier": round(metrics.brier(y, p), 5), "top10_share": round(metrics.top_share(y, p), 4)}


def _reg_scores(te, pred_rate):
    y = (te["y"] * te["cap"]).to_numpy(); p = pred_rate * te["cap"].to_numpy()        # back to bookings / tickets
    return {"wape": round(metrics.wape(y, p), 4), "mae": round(metrics.mae(y, p), 3)}


def _v0_reference(name):
    """The app's synthetic-only v0 result on synthetic test data with ALL features (reports/v0/<name>.json)."""
    path = os.path.join(V0, f"{name}.json")
    if not os.path.exists(path):
        return None
    j = json.load(open(path))
    r = j.get("result") or {}
    if "model" not in r:
        return None
    return {"measure": j.get("main_measure"), "higher_is_better": j.get("higher_is_better"), "model": r["model"],
            "baseline": r.get("baseline"), "status": j.get("status")}


def run_one(name, seed=0):
    sp = SPECS[name]()
    f, te = sp["feats"], sp["real_te"]
    syn_rows = len(sp["syn_tr"]) + len(sp["syn_ca"])
    if sp["task"] == "clf":
        cases = {
            "1_synthetic_only": _fit_clf([sp["syn_tr"]], [sp["syn_ca"]], f, seed),
            "2_real_only": _fit_clf([sp["real_tr"]], [sp["real_ca"]], f, seed),
            "3_combined": _fit_clf([sp["syn_tr"], sp["real_tr"]], [sp["syn_ca"], sp["real_ca"]], f, seed),
        }
        y = te["y"].to_numpy()
        scores = {k: _clf_scores(y, fn(te[f])) for k, fn in cases.items()}
        test_info = {"rows": len(te), "positive_rate": round(float(y.mean()), 4), "positive": sp["positive"]}
    else:
        syn_all = pd.concat([sp["syn_tr"], sp["syn_ca"]])
        cases = {"1_synthetic_only": _fit_reg([syn_all], f, seed), "2_real_only": _fit_reg([sp["real_tr"]], f, seed),
                 "3_combined": _fit_reg([syn_all, sp["real_tr"]], f, seed)}
        scores = {k: _reg_scores(te, fn(te[f])) for k, fn in cases.items()}
        test_info = {"rows": len(te), "mean_actual": round(float((te["y"] * te["cap"]).mean()), 3)}
    res = {"model": sp["model"], "task": sp["task"], "real_source": {k: sp["real"][k] for k in ("title", "license", "citation")},
           "synthetic_file": sp["syn_file"], "labels": {"synthetic": sp["syn_label"], "real": sp["real_label"]},
           "shared_features": [{"feature": a, "synthetic": b, "real": c} for a, b, c in sp["mapping"]], "not_mapped": sp["not_mapped"],
           "rows": {"synthetic_train": len(sp["syn_tr"]), "synthetic_calibration": len(sp["syn_ca"]), "synthetic_total": syn_rows,
                    "real_train": len(sp["real_tr"]), "real_calibration": len(sp["real_ca"]), "real_test": len(te)},
           "test": test_info, "cases": scores, "v0_synthetic_reference": _v0_reference(sp["v0"])}
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, f"compare_{name}.json"), "w") as fh:
        json.dump(res, fh, indent=2, default=float)
    return res


def write_summary(results):
    L = ["# Synthetic vs real vs combined: comparison for the models with a real dataset", "",
         "Development experiment, separate from production (nothing registered or used by the app). For each model the synthetic "
         "v0 file and the real public dataset are mapped to the **same shared features and label**; three models are trained and "
         "all are tested on the **same held-out real test period**:", "",
         "- **Case 1, synthetic only:** trained on the synthetic v0 rows.",
         "- **Case 2, real only:** trained on the real training period.",
         "- **Case 3, combined:** synthetic + real training rows, each source given equal total weight.", "",
         "Yes/no models: **AUC** is the main score (0.5 = guessing, 1.0 = perfect). **Accuracy** is at a 0.5 probability cut-off and is "
         "shown next to the accuracy of always guessing the more common answer, because with rare outcomes a high accuracy can mean "
         "nothing. Count models: **WAPE** = total absolute error / total actual (lower is better; 0.30 = off by 30% overall).", ""]
    clf = [r for r in results if r["task"] == "clf"]
    reg = [r for r in results if r["task"] == "reg"]
    if clf:
        L += ["## Yes/no models (tested on real data)", "",
              "| Model | Real test rows | Outcome rate | AUC: synthetic / real / combined | Accuracy: synthetic / real / combined | Always-majority accuracy |",
              "|---|---|---|---|---|---|"]
        for r in clf:
            c = r["cases"]
            L.append(f"| {r['model']} | {r['test']['rows']:,} | {r['test']['positive_rate']:.1%} {r['test']['positive']} | "
                     f"{c['1_synthetic_only']['auc']} / {c['2_real_only']['auc']} / {c['3_combined']['auc']} | "
                     f"{c['1_synthetic_only']['accuracy']} / {c['2_real_only']['accuracy']} / {c['3_combined']['accuracy']} | "
                     f"{c['2_real_only']['accuracy_always_majority']} |")
        L.append("")
    if reg:
        L += ["## Count models (tested on real data)", "", "| Model | Real test rows | WAPE: synthetic / real / combined | Mean error: synthetic / real / combined |",
              "|---|---|---|---|"]
        for r in reg:
            c = r["cases"]
            L.append(f"| {r['model']} | {r['test']['rows']:,} | {c['1_synthetic_only']['wape']} / {c['2_real_only']['wape']} / {c['3_combined']['wape']} | "
                     f"{c['1_synthetic_only']['mae']} / {c['2_real_only']['mae']} / {c['3_combined']['mae']} |")
        L.append("")
    L += ["## What the results show", ""]
    for r in results:
        c, key = r["cases"], ("auc" if r["task"] == "clf" else "wape")
        pick = (max if r["task"] == "clf" else min)(c, key=lambda k: c[k][key])
        L.append(f"- **{r['model']}:** best on real test data: {pick[2:].replace('_', ' ')} ({key.upper()} {c[pick][key]}); "
                 f"synthetic only {c['1_synthetic_only'][key]}, real only {c['2_real_only'][key]}, combined {c['3_combined'][key]}.")
    L += ["",
          "How to read this:",
          "- A synthetic-only AUC above 0.5 means the patterns written into the synthetic generator also exist in real behaviour; "
          "below 0.5 (attendance) means the real relationship runs the other way for those shared features.",
          "- Synthetic-only accuracy is low for intent and abandonment because the synthetic outcome rates differ from the real "
          "ones, so a 0.5 cut-off is in the wrong place. AUC does not depend on the cut-off.",
          "- With rare outcomes (attendance, 2.7% no-shows) every case is about as accurate as always answering \"turns up\"; "
          "only AUC separates them.",
          "- Next-24-hour hotel demand is mostly 0 or 1 booking per night, so WAPE is above 1 for all cases; compare the cases "
          "with each other, not with the other models.",
          "- Only the shared features are used here, so these numbers are lower than the full-feature results in the other "
          "reports in this folder.", ""]
    L += ["## Which dataset each model used, and how it was made to fit", ""]
    for r in results:
        L += [f"### {r['model']}", "", f"- **Synthetic:** `{r['synthetic_file']}`, label {r['labels']['synthetic']} "
              f"({r['rows']['synthetic_total']:,} rows).",
              f"- **Real:** {r['real_source']['title']} ({r['real_source']['license']}), label {r['labels']['real']} "
              f"({r['rows']['real_train']:,} train / {r['rows']['real_calibration']:,} calibration / {r['rows']['real_test']:,} test rows).", "",
              "| Shared feature | Synthetic column | Real column (adapted) |", "|---|---|---|"]
        L += [f"| {m['feature']} | {m['synthetic']} | {m['real']} |" for m in r["shared_features"]]
        L += ["", f"Not mapped (exists on one side only): {r['not_mapped']}.", ""]
    L += ["## Models without a real-data comparison", "",
          "- **Crowd flow:** no reachable source of event start times, so real arrival data could not be labelled (see "
          "docs/ml-public-dataset-research.md, section 6). Synthetic only.",
          "- **Abandoned checkout (at checkout start):** no open dataset records checkout starts. Synthetic only; the cart-level "
          "comparison above is the closest real analogue.", ""]
    with open(os.path.join(OUT, "comparison.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(L))
    with open(os.path.join(OUT, "comparison.json"), "w") as fh:
        json.dump(results, fh, indent=2, default=float)


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    done = []
    for name in SPECS:
        if which in ("all", name):
            try:
                r = run_one(name)
            except FileNotFoundError as err:
                print(name, "skipped: dataset not fetched", err.filename)
                continue
            done.append(r)
            print(name, json.dumps(r["cases"]))
    if which == "all":
        write_summary(done)

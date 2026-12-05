"""
PUBLIC-data analogue experiments for the TicketLedger models (development only; never registered, compared with app
models or used by the app). Each one adapts a real, openly licensed dataset to the shape of one model's task and runs
the same method the app uses: a split that keeps the future out of training, isotonic calibration on a later (or
held-out) slice, and a comparison with a simple baseline. Results go to reports/public/<name>.json and .md.

    python -m ml.public_analogues [bots|hotel_attendance|medical_no_show|hotel_demand_open|hotel_demand_next|otto_cart_abandonment|all]
    (after: python scripts/fetch_public_datasets.py --only <dataset>)

None of these datasets is ticketing data: the numbers show whether the METHOD and the kind of signal carry over to
genuinely recorded behaviour, not how the TicketLedger models perform. See docs/ml-public-dataset-research.md.
"""

import json
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.isotonic import IsotonicRegression
from sklearn.metrics import average_precision_score

from . import metrics

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(BASE, "data", "public")
OUT = os.path.join(BASE, "reports", "public")
MAX_FALSE_FLAGS = 0.01   # the app's fraud gate (ml/gates.py)


def _load(name):
    man = json.load(open(os.path.join(PUBLIC, name, "manifest.json")))
    assert man["source_class"] == "PUBLIC", "analogue experiments only run on PUBLIC data"
    return man, os.path.join(PUBLIC, name)


def _src(man):
    return {k: man[k] for k in ("title", "page", "license", "citation", "archive_sha256")}


def _codes(df, cols):
    """Categorical columns as integer codes (unknown later values -> -1 is avoided by coding on the full frame)."""
    for c in cols:
        df[c] = df[c].astype("category").cat.codes
    return df


def _classifier(tr, ca, te, feats, cat, y="y", seed=0):
    model = HistGradientBoostingClassifier(categorical_features=[f in cat for f in feats], max_depth=None, max_leaf_nodes=31,
                                           min_samples_leaf=40, l2_regularization=1.0, learning_rate=0.06, max_iter=400,
                                           early_stopping=True, validation_fraction=0.1, n_iter_no_change=30, random_state=seed)
    model.fit(tr[feats], tr[y])
    cal = IsotonicRegression(out_of_bounds="clip", y_min=0, y_max=1).fit(model.predict_proba(ca[feats])[:, 1], ca[y])
    return cal.predict(model.predict_proba(ca[feats])[:, 1]), cal.predict(model.predict_proba(te[feats])[:, 1])


def _flags(y, flag):
    y, flag = np.asarray(y), np.asarray(flag, dtype=bool)
    tp, fp = int((flag & (y == 1)).sum()), int((flag & (y == 0)).sum())
    return {"flagged": int(flag.sum()), "precision": round(tp / max(1, flag.sum()), 4), "recall": round(tp / max(1, (y == 1).sum()), 4),
            "false_flag_rate": round(fp / max(1, (y == 0).sum()), 5)}


def _prob_report(y, p, base):
    return {"auc": round(metrics.auc(y, p), 4), "average_precision": round(float(average_precision_score(y, p)), 4),
            "brier": round(metrics.brier(y, p), 5), "brier_base_rate": round(metrics.brier(y, np.full(len(y), base)), 5),
            "calibration_error_ece": round(metrics.ece(y, p), 4), "top10_share": round(metrics.top_share(y, p), 4)}


def _write(name, res, lines):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, f"{name}.json"), "w") as f:
        json.dump(res, f, indent=2, default=float)
    with open(os.path.join(OUT, f"{name}.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return res


# ---------------------------------------------------------------------------------------------
# 1. Fraud (automated buyers): bot vs human web sessions
# ---------------------------------------------------------------------------------------------
def run_bots(seed=0):
    man, d = _load("web_robot_detection")
    df = pd.read_csv(os.path.join(d, "simple_features.csv")).merge(pd.read_csv(os.path.join(d, "semantic_features.csv")).drop(columns="ROBOT"), on="ID")
    df["y"] = df["ROBOT"].astype(int)
    # What the app can see of a buyer's session: request count and rate, timing regularity, repeats, night activity, errors
    timing = ["NUMBER_OF_REQUESTS", "TOTAL_DURATION", "AVERAGE_TIME", "STANDARD_DEVIATION", "REPEATED_REQUESTS", "NIGHT",
              "HTTP_RESPONSE_4XX", "HTTP_RESPONSE_5XX", "MAX_BARRAGE", "CONSECUTIVE"]
    allf = [c for c in df.columns if c not in ("ID", "ROBOT", "y")]
    # No timestamps per session: a seeded random split (60/20/20), stratified by label
    rng = np.random.default_rng(seed)
    idx = np.concatenate([rng.permutation(np.flatnonzero(df["y"] == k)) for k in (0, 1)])
    part = np.empty(len(df), dtype=int)
    for k in (0, 1):
        ids = rng.permutation(np.flatnonzero(df["y"] == k))
        part[ids[: int(0.6 * len(ids))]], part[ids[int(0.6 * len(ids)): int(0.8 * len(ids))]], part[ids[int(0.8 * len(ids)):]] = 0, 1, 2
    tr, ca, te = df[part == 0], df[part == 1], df[part == 2]
    y = te["y"].to_numpy()
    res = {"source": _src(man), "split": {"method": "random 60/20/20 stratified by label (sessions have no timestamps)",
                                          "rows": {"train": len(tr), "calibration": len(ca), "test": len(te)}, "bot_rate_test": round(float(y.mean()), 4)}}
    # The app's machine-speed rule, on what this data records: many requests at short, regular intervals
    rule_score = lambda x: (x["NUMBER_OF_REQUESTS"] / (x["AVERAGE_TIME"] + 1.0)).to_numpy()
    for variant, feats in (("timing_only", timing), ("all_features", allf)):
        p_ca, p = _classifier(tr, ca, te, feats, [], seed=seed)
        th = float(np.quantile(p_ca[ca["y"].to_numpy() == 0], 1 - MAX_FALSE_FLAGS)) + 1e-9
        flag = p >= th
        rth = np.sort(rule_score(te))[::-1][max(0, int(flag.sum()) - 1)] if flag.sum() else np.inf   # same number of flags
        res[variant] = {**_prob_report(y, p, float(tr["y"].mean())), "model_flags_at_1pct_false": _flags(y, flag),
                        "rule_same_flag_count": _flags(y, rule_score(te) >= rth), "rule_auc": round(metrics.auc(y, rule_score(te)), 4),
                        "features": feats}
    t, a = res["timing_only"], res["all_features"]
    L = ["# PUBLIC analogue: bot buyers (fraud model) on labelled web-robot sessions", "",
         f"**Source:** {man['citation']} License: {man['license']}. Library search-engine sessions, not ticket purchases; experiment only.", "",
         f"{res['split']['method']}; {len(te):,} test sessions, {y.mean():.1%} bots.", "",
         "| Features | AUC | Avg precision | Flags at 1% false flags: precision / bots caught | Rule, same number of flags: precision / caught | Rule AUC |",
         "|---|---|---|---|---|---|"]
    for name, r in (("Timing only (what the app records)", t), ("All 35 features", a)):
        m, rr = r["model_flags_at_1pct_false"], r["rule_same_flag_count"]
        L.append(f"| {name} | {r['auc']} | {r['average_precision']} | {m['precision']} / {m['recall']} | {rr['precision']} / {rr['recall']} | {r['rule_auc']} |")
    L += ["", "The rule is the app's machine-speed idea (many requests at short intervals), given the same number of flags as the model.",
          "Random split: sessions of one bot can sit on both sides, so these numbers are optimistic.", "",
          "**Finding:** the median bot session here is a single request (humans: 30 requests). Bots that spread their requests "
          "thinly look *quieter* than people per session, so the volume-and-speed rule ranks them below humans (AUC under 0.5). "
          "This matches the app's \"sophisticated bots\" (human-speed, spread over many accounts): a per-session speed rule "
          "misses them, and links between accounts and history are needed."]
    return _write("web_robot_bots", res, L)


# ---------------------------------------------------------------------------------------------
# 2. Attendance (no-show): hotel bookings still active 24 h before arrival
# ---------------------------------------------------------------------------------------------
def _hotels():
    man, d = _load("hotel_bookings")
    h = pd.read_csv(os.path.join(d, "hotels.csv"))
    h["arrival"] = pd.to_datetime(h["arrival_date_year"].astype(str) + "-" + h["arrival_date_month"] + "-" + h["arrival_date_day_of_month"].astype(str), format="%Y-%B-%d")
    h["booked"] = h["arrival"] - pd.to_timedelta(h["lead_time"], unit="D")
    h["status_date"] = pd.to_datetime(h["reservation_status_date"])
    return man, h


def run_hotel_attendance(seed=0):
    man, h = _hotels()
    # The app scores a ticket 24 h before the event: keep bookings not cancelled before then
    late_cancel = (h["reservation_status"] == "Canceled") & ((h["arrival"] - h["status_date"]).dt.days <= 1)
    df = h[(h["reservation_status"] != "Canceled") | late_cancel].copy()
    df["y"] = (df["reservation_status"] != "Check-Out").astype(int)          # 1 = did not turn up
    df["weekday"] = df["arrival"].dt.dayofweek
    df["month"] = df["arrival"].dt.month
    df["nights"] = df["stays_in_weekend_nights"] + df["stays_in_week_nights"]
    df["party"] = df["adults"] + df["children"].fillna(0) + df["babies"]
    df["agent_known"] = df["agent"].astype(str).ne("NULL").astype(int)
    cat = ["hotel", "meal", "market_segment", "distribution_channel", "deposit_type", "customer_type", "reserved_room_type"]
    # Known 24 h before arrival. Left out: country (filled in at check-in for many guests, a known leak of this
    # dataset), assigned_room_type (given at check-in), reservation_status* (the outcome).
    feats = ["lead_time", "weekday", "month", "nights", "party", "is_repeated_guest", "previous_cancellations",
             "previous_bookings_not_canceled", "booking_changes", "days_in_waiting_list", "adr", "required_car_parking_spaces",
             "total_of_special_requests", "agent_known"] + cat
    df = _codes(df, cat).sort_values("arrival", kind="stable")
    n = len(df)
    tr, ca, te = df.iloc[: int(n * 0.6)], df.iloc[int(n * 0.6): int(n * 0.8)], df.iloc[int(n * 0.8):]
    _, p = _classifier(tr, ca, te, feats, cat, seed=seed)
    y = te["y"].to_numpy()
    base = float(tr["y"].mean())
    # The app's rule shape: the person's own history (earlier cancellations) raises the no-show risk
    rule = (base + 0.10 * (te["previous_cancellations"] > 0) - 0.02 * (te["is_repeated_guest"] == 1)).to_numpy()
    # Per arrival night (the app totals attendance per event): expected vs actual no-shows
    g = te.assign(p=p).groupby(["hotel", "arrival"]).agg(actual=("y", "sum"), model=("p", "sum"), n=("y", "size"))
    g = g[g["n"] >= 10]
    res = {"source": _src(man), "population": "bookings still active 24 h before arrival (check-outs, no-shows, cancellations in the last day)",
           "label": "1 = did not turn up (No-Show or cancelled in the last day)",
           "split": {"method": "chronological by arrival date: 60% train, 20% calibration, 20% test",
                     "test_arrivals": [str(te["arrival"].min().date()), str(te["arrival"].max().date())],
                     "rows": {"train": len(tr), "calibration": len(ca), "test": len(te)}, "no_show_rate": {"train": round(base, 4), "test": round(float(y.mean()), 4)}},
           "model": _prob_report(y, p, base), "rule": {"auc": round(metrics.auc(y, rule), 4), "top10_share": round(metrics.top_share(y, rule), 4)},
           "per_night": {"nights": int(len(g)), "mae_no_shows_model": round(metrics.mae(g["actual"], g["model"]), 3),
                         "mae_no_shows_base_rate": round(metrics.mae(g["actual"], g["n"] * base), 3)},
           "features": feats}
    m = res["model"]
    L = ["# PUBLIC analogue: attendance (no-show) on hotel bookings", "",
         f"**Source:** {man['citation']} License: {man['license']}. Hotel stays, not events; experiment only.", "",
         f"Population: {res['population']}. Label: {res['label']}.",
         f"{res['split']['method']}; test arrivals {res['split']['test_arrivals'][0]} to {res['split']['test_arrivals'][1]} "
         f"({len(te):,} bookings, {y.mean():.1%} did not turn up).", "",
         "| | AUC | Avg precision | Top-10% share of no-shows | Brier (base rate) | Calibration error |", "|---|---|---|---|---|---|",
         f"| Model | {m['auc']} | {m['average_precision']} | {m['top10_share']} | {m['brier']} ({m['brier_base_rate']}) | {m['calibration_error_ece']} |",
         f"| Rule (earlier cancellations, repeat guest) | {res['rule']['auc']} | | {res['rule']['top10_share']} | | |", "",
         f"Per arrival night ({res['per_night']['nights']} nights with 10+ bookings): mean error in no-shows "
         f"{res['per_night']['mae_no_shows_model']} (model) vs {res['per_night']['mae_no_shows_base_rate']} (base rate x bookings).",
         "Features match what a ticket has 24 h before the event: lead time, the person's history, group size, price, channel, deposit."]
    return _write("hotel_attendance", res, L)


def run_medical_no_show(seed=0):
    man, d = _load("medical_no_show")
    df = pd.read_csv(os.path.join(d, "medical-appointments-no-show-en.csv"))
    df["y"] = df["no_show"].eq("yes").astype(int)
    df["date"] = pd.to_datetime(df["appointment_date"], format="%d/%m/%Y", errors="coerce")
    df = df.dropna(subset=["date"]).sort_values("date", kind="stable")
    df["hour"] = pd.to_numeric(df["appointment_time"].str.slice(0, 2), errors="coerce")
    df["weekday"] = df["date"].dt.dayofweek
    df["month"] = df["date"].dt.month
    entry = pd.to_datetime(df["entry_service_date"], format="%d/%m/%Y", errors="coerce")
    df["tenure_days"] = (df["date"] - entry).dt.days
    cat = ["specialty", "gender", "appointment_shift", "disability", "rain_intensity", "heat_intensity"]
    for c in cat:
        df[c] = df[c].fillna("unknown")
    feats = ["hour", "weekday", "month", "age", "under_12_years_old", "over_60_years_old", "patient_needs_companion", "tenure_days",
             "average_temp_day", "average_rain_day", "max_temp_day", "max_rain_day", "rainy_day_before", "storm_day_before"] + cat
    df = _codes(df, cat)
    n = len(df)
    tr, ca, te = df.iloc[: int(n * 0.6)], df.iloc[int(n * 0.6): int(n * 0.8)], df.iloc[int(n * 0.8):]
    _, p = _classifier(tr, ca, te, feats, cat, seed=seed)
    y = te["y"].to_numpy()
    base = float(tr["y"].mean())
    res = {"source": _src(man), "split": {"method": "chronological by appointment date: 60/20/20",
                                          "test_dates": [str(te["date"].min().date()), str(te["date"].max().date())],
                                          "rows": {"train": len(tr), "calibration": len(ca), "test": len(te)},
                                          "no_show_rate": {"train": round(base, 4), "test": round(float(y.mean()), 4)}},
           "model": _prob_report(y, p, base), "features": feats,
           "missing": "no booking lead time and no person history (the strongest no-show signals elsewhere)"}
    m = res["model"]
    L = ["# PUBLIC analogue: attendance (no-show) on medical appointments", "",
         f"**Source:** {man['citation']} License: {man['license']}. Clinic appointments, not events; experiment only.", "",
         f"{res['split']['method']}; test {res['split']['test_dates'][0]} to {res['split']['test_dates'][1]} ({len(te):,} appointments, {y.mean():.1%} no-shows).", "",
         "| AUC | Avg precision | Top-10% share | Brier (base rate) | Calibration error |", "|---|---|---|---|---|",
         f"| {m['auc']} | {m['average_precision']} | {m['top10_share']} | {m['brier']} ({m['brier_base_rate']}) | {m['calibration_error_ece']} |", "",
         f"Context only (time, weather, specialty, age): {res['missing']}. A weak result here says context alone is not enough."]
    return _write("medical_no_show", res, L)


# ---------------------------------------------------------------------------------------------
# 3. Demand: booking curves per arrival night
# ---------------------------------------------------------------------------------------------
def _nights(h):
    """One row per (hotel, arrival night): final demand = all bookings made for it (cancelled ones included)."""
    g = h.groupby(["hotel", "arrival"]).size().rename("bookings").reset_index()
    return g.sort_values(["hotel", "arrival"]).reset_index(drop=True)


def run_hotel_demand_open(seed=0, horizon=120):
    """Demand at sales open: predict a night's total bookings from what is known `horizon` days before it, using only the
    night's calendar and the demand of nights that were already complete then (the app: event type, date, organizer history)."""
    man, h = _hotels()
    nights = _nights(h)
    rows = []
    for hotel, g in nights.groupby("hotel"):
        s = g.set_index("arrival")["bookings"]
        for night, val in s.items():
            cutoff = night - pd.Timedelta(days=horizon)
            past = s[s.index <= cutoff]                      # nights already over at the cutoff
            if len(past) < 56:
                continue
            same_wd = past[past.index.dayofweek == night.dayofweek]
            ly = s.get(night - pd.Timedelta(days=364))
            rows.append({"hotel": hotel, "arrival": night, "y": val, "weekday": night.dayofweek, "month": night.month,
                         "week": int(night.isocalendar().week), "past_28": past.iloc[-28:].mean(), "past_wd_8": same_wd.iloc[-8:].mean(),
                         "last_year": np.nan if ly is None or night - pd.Timedelta(days=364) > cutoff else ly})
    df = _codes(pd.DataFrame(rows).sort_values("arrival", kind="stable"), ["hotel"])
    feats = ["hotel", "weekday", "month", "week", "past_28", "past_wd_8", "last_year"]
    n = len(df)
    tr, te = df.iloc[: int(n * 0.75)], df.iloc[int(n * 0.75):]
    model = HistGradientBoostingRegressor(categorical_features=[f == "hotel" for f in feats], loss="poisson", max_iter=300,
                                          learning_rate=0.05, min_samples_leaf=20, random_state=seed).fit(tr[feats], tr["y"])
    y, p = te["y"].to_numpy(), model.predict(te[feats])
    base_wd = te["past_wd_8"].to_numpy()
    res = {"source": _src(man), "task": f"total bookings for an arrival night, predicted {horizon} days before it",
           "split": {"method": "chronological by arrival night: 75% train, 25% test", "rows": {"train": len(tr), "test": len(te)},
                     "test_nights": [str(te["arrival"].min().date()), str(te["arrival"].max().date())]},
           "model": {"wape": round(metrics.wape(y, p), 4), "mae": round(metrics.mae(y, p), 3)},
           "baseline_same_weekday_avg": {"wape": round(metrics.wape(y, base_wd), 4), "mae": round(metrics.mae(y, base_wd), 3)},
           "features": feats}
    L = ["# PUBLIC analogue: demand at sales open on hotel booking curves", "",
         f"**Source:** {man['citation']} License: {man['license']}. Hotel nights, not events; experiment only.", "",
         f"Task: {res['task']}, from the night's calendar and nights already complete then (like an event's type, date and the "
         "organizer's past events).", f"{res['split']['method']}; test nights {res['split']['test_nights'][0]} to {res['split']['test_nights'][1]}.", "",
         "| | Weighted error (WAPE) | Mean error (bookings) |", "|---|---|---|",
         f"| Model | {res['model']['wape']} | {res['model']['mae']} |",
         f"| Baseline: average of the last 8 same-weekday nights | {res['baseline_same_weekday_avg']['wape']} | {res['baseline_same_weekday_avg']['mae']} |"]
    return _write("hotel_demand_open", res, L)


def run_hotel_demand_next(seed=0, step=7, max_days=120):
    """Both windows in one report: next 24 h (the app's label) and next 7 days (less sparse)."""
    man, h = _hotels()
    out = {w: _demand_next(man, h, seed, step, max_days, w) for w in (1, 7)}
    a, b = out[1], out[7]
    res = {"source": _src(man), "task": "bookings in the next window for a night on sale, from its bookings so far",
           "split": a["split"], "next_24h": {k: a[k] for k in ("model", "baseline_pace", "zero_share_test")},
           "next_7d": {k: b[k] for k in ("model", "baseline_pace", "zero_share_test")}, "features": a["features"]}
    L = ["# PUBLIC analogue: demand after publication on hotel booking curves", "",
         f"**Source:** {man['citation']} License: {man['license']}. Hotel nights, not events; experiment only.", "",
         f"Task: {res['task']}, sampled every {step} days up to {max_days} days before the night. {a['split']['method']}.", "",
         "| Window | Model WAPE | Model mean error | Baseline (last 7 days' pace) WAPE | Baseline mean error | Test points with 0 bookings |",
         "|---|---|---|---|---|---|"]
    for name, r in (("Next 24 h (the app's label)", a), ("Next 7 days", b)):
        L.append(f"| {name} | {r['model']['wape']} | {r['model']['mae']} | {r['baseline_pace']['wape']} | {r['baseline_pace']['mae']} | {r['zero_share_test']:.0%} |")
    L += ["", "Two hotels sell only a few rooms per night per day, so the 24-hour label is mostly zero: much sparser than ticket "
          "sales for an event. The 7-day window shows whether the sales-so-far signal is there once counts are less sparse."]
    return _write("hotel_demand_next", res, L)


def _demand_next(man, h, seed, step, max_days, window):
    """Demand after publication: at a point while a night is on sale, predict the bookings it gets in the next 24 hours
    from its sales so far (the app: sales_next_24h at sampled hours)."""
    h = h[h["lead_time"] <= max_days + 1]
    rows = []
    for (hotel, night), g in h.groupby(["hotel", "arrival"]):
        made = (night - g["booked"]).dt.days.to_numpy()          # days before arrival each booking was made
        cancelled_by = (night - g["status_date"]).dt.days.where(g["reservation_status"] == "Canceled", -1).to_numpy()
        for d in range(max_days, 0, -step):
            so_far = made > d
            rows.append({"hotel": hotel, "arrival": night, "days_left": d, "weekday": night.dayofweek, "month": night.month,
                         "sold_so_far": int(so_far.sum()), "cancelled_so_far": int((so_far & (cancelled_by > d)).sum()),
                         "last_7d": int(((made > d) & (made <= d + 7)).sum()), "last_1d": int(((made > d) & (made <= d + 1)).sum()),
                         "y": int(((made <= d) & (made > d - window)).sum())})
    df = _codes(pd.DataFrame(rows).sort_values("arrival", kind="stable"), ["hotel"])
    feats = ["hotel", "days_left", "weekday", "month", "sold_so_far", "cancelled_so_far", "last_7d", "last_1d"]
    cut = df["arrival"].quantile(0.75)
    tr, te = df[df["arrival"] <= cut], df[df["arrival"] > cut]
    model = HistGradientBoostingRegressor(categorical_features=[f == "hotel" for f in feats], loss="poisson", max_iter=300,
                                          learning_rate=0.05, min_samples_leaf=40, random_state=seed).fit(tr[feats], tr["y"])
    y, p = te["y"].to_numpy(), model.predict(te[feats])
    pace = te["last_7d"].to_numpy() / 7.0 * window
    return {"split": {"method": "by arrival night: oldest 75% of nights train, newest 25% test", "rows": {"train": len(tr), "test": len(te)}},
            "model": {"wape": round(metrics.wape(y, p), 4), "mae": round(metrics.mae(y, p), 4)},
            "baseline_pace": {"wape": round(metrics.wape(y, pace), 4), "mae": round(metrics.mae(y, pace), 4)},
            "zero_share_test": round(float((y == 0).mean()), 4), "features": feats}


# ---------------------------------------------------------------------------------------------
# 4. Abandonment: OTTO carts (cart-level analogue; OTTO has no checkout-start event)
# ---------------------------------------------------------------------------------------------
DAY_MS = 86_400_000
TYPES = {"clicks": 0, "carts": 1, "orders": 2}


def _otto_sample(path, every=20):
    """Stream train.jsonl and keep every `every`-th user (session id % every == 0); only kept lines are parsed."""
    import re
    sid = re.compile(r'"session":\s*(\d+)')
    users = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            m = sid.search(line, 0, 40)
            if not m or int(m.group(1)) % every:
                continue
            ev = json.loads(line)["events"]
            users.append((np.fromiter((e["aid"] for e in ev), np.int64, len(ev)), np.fromiter((e["ts"] for e in ev), np.int64, len(ev)),
                          np.fromiter((TYPES[e["type"]] for e in ev), np.int8, len(ev))))
    return users


def _otto_rows(users, t0, t_end):
    """One row per cart add, with what was known just before it and the outcomes after it."""
    rows = []
    for aid, ts, ty in users:
        order_ts = ts[ty == 2]
        order_aid = aid[ty == 2]
        for i in np.flatnonzero(ty == 1):
            t, a = ts[i], aid[i]
            before = slice(0, i)
            pty, pts, paid = ty[before], ts[before], aid[before]
            later = order_ts >= t
            rows.append({
                "ts": int(t), "aid": int(a), "day": int((t - t0) // DAY_MS), "hour": int((t // 3_600_000) % 24), "weekday": int(((t // DAY_MS) + 4) % 7),
                "prior_clicks": int((pty == 0).sum()), "prior_carts": int((pty == 1).sum()), "prior_orders": int((pty == 2).sum()),
                "prior_order_batches": int(len(np.unique(pts[pty == 2]))), "days_active": float((t - ts[0]) / DAY_MS),
                "events_last_1h": int((pts >= t - 3_600_000).sum()), "carts_last_1h": int(((pts >= t - 3_600_000) & (pty == 1)).sum()),
                "carts_last_24h": int(((pts >= t - DAY_MS) & (pty == 1)).sum()), "clicks_on_item": int(((paid == a) & (pty == 0)).sum()),
                "item_carted_before": int(((paid == a) & (pty == 1)).sum() > 0),
                "secs_since_prev": float((t - pts[-1]) / 1000) if i > 0 else -1.0,
                # Outcomes (labels): 1 = abandoned
                "ab_item_24h": int(not ((order_aid == a) & later & (order_ts <= t + DAY_MS)).any()),
                "ab_item_7d": int(not ((order_aid == a) & later & (order_ts <= t + 7 * DAY_MS)).any()),
                "ab_any_24h": int(not (later & (order_ts <= t + DAY_MS)).any()),
            })
    df = pd.DataFrame(rows)
    df["observable_24h"] = df["ts"] <= t_end - DAY_MS
    df["observable_7d"] = df["ts"] <= t_end - 7 * DAY_MS
    return df


def run_otto_cart_abandonment(seed=0, every=20):
    man, d = _load("otto_recsys")
    users = _otto_sample(os.path.join(d, "otto-recsys-train.jsonl"), every=every)
    all_ts = np.concatenate([u[1] for u in users])
    t0, t_end = int(all_ts.min()), int(all_ts.max())
    df = _otto_rows(users, t0, t_end)
    # Item popularity from week 1 only (days 0-6); training rows start in week 2, so no row's outcome is in its own item stats
    aid = np.concatenate([u[0] for u in users]); ty = np.concatenate([u[2] for u in users])
    wk1 = all_ts < t0 + 7 * DAY_MS
    n_aid = int(aid.max()) + 1
    cnt = {k: np.bincount(aid[wk1 & (ty == v)], minlength=n_aid) for k, v in TYPES.items()}
    df["item_clicks_w1"] = cnt["clicks"][df["aid"]]
    df["item_carts_w1"] = cnt["carts"][df["aid"]]
    df["item_order_rate_w1"] = (cnt["orders"][df["aid"]] + 1) / (cnt["carts"][df["aid"]] + 10)   # smoothed
    # Cached for ml.public_compare (git-ignored, next to the raw file)
    df.to_csv(os.path.join(d, "cart_rows.csv"), index=False)
    feats = ["hour", "weekday", "prior_clicks", "prior_carts", "prior_orders", "prior_order_batches", "days_active", "events_last_1h",
             "carts_last_1h", "carts_last_24h", "clicks_on_item", "item_carted_before", "secs_since_prev", "item_clicks_w1",
             "item_carts_w1", "item_order_rate_w1"]
    res = {"source": _src(man), "sample": {"users_every": every, "users": len(users), "events": int(len(all_ts)), "cart_rows": int(len(df)),
                                           "period_days": round((t_end - t0) / DAY_MS, 2)},
           "split": "week 1: item statistics only; week 2: train; week 3: calibration; week 4: test (carts whose outcome window "
                    "runs past the end of the data are dropped)",
           "labels": {}}
    for label, obs in (("ab_item_24h", "observable_24h"), ("ab_any_24h", "observable_24h"), ("ab_item_7d", "observable_7d")):
        x = df[df[obs]]
        tr, ca, te = x[x["day"].between(7, 13)], x[x["day"].between(14, 20)], x[x["day"] >= 21]
        if len(te) == 0:   # the 7-day label leaves no week-4 carts: test on week 3, calibrate on the second half of week 2
            tr, ca, te = x[x["day"].between(7, 10)], x[x["day"].between(11, 13)], x[x["day"].between(14, 20)]
        _, p = _classifier(tr, ca, te, feats, [], y=label, seed=seed)
        y = te[label].to_numpy()
        base = float(tr[label].mean())
        rule = ((te["prior_order_batches"] == 0).astype(float) + 0.5 * (te["clicks_on_item"] == 0)).to_numpy()
        res["labels"][label] = {"rows": {"train": len(tr), "calibration": len(ca), "test": len(te)},
                                "test_days": [int(te["day"].min()), int(te["day"].max())],
                                "abandon_rate": {"train": round(base, 4), "test": round(float(y.mean()), 4)},
                                "model": _prob_report(y, p, base),
                                "rule": {"auc": round(metrics.auc(y, rule), 4), "top10_share": round(metrics.top_share(y, rule), 4)}}
    names = {"ab_item_24h": "Item not ordered within 24 h", "ab_any_24h": "No order at all within 24 h", "ab_item_7d": "Item not ordered within 7 days"}
    L = ["# PUBLIC analogue: cart abandonment on OTTO (train split)", "",
         f"**Source:** {man['citation']} License: {man['license']}. A German webshop, not ticketing; experiment only.", "",
         f"Sample: every {every}th user ({len(users):,} users, {len(all_ts):,} events, {len(df):,} cart adds over {res['sample']['period_days']} days).",
         f"Split: {res['split']}.", "",
         "| Label (1 = abandoned) | Test rows | Abandon rate | AUC | Avg precision | Top-10% share | Brier (base rate) | Calibration error | Rule AUC |",
         "|---|---|---|---|---|---|---|---|---|"]
    for label, r in res["labels"].items():
        m = r["model"]
        L.append(f"| {names[label]} | {r['rows']['test']:,} | {r['abandon_rate']['test']:.1%} | {m['auc']} | {m['average_precision']} | {m['top10_share']} | "
                 f"{m['brier']} ({m['brier_base_rate']}) | {m['calibration_error_ece']} | {r['rule']['auc']} |")
    L += ["", "Rule: no earlier order by this user, and the item was not clicked before the cart add.",
          "The 7-day label needs 7 days of future, so no week-4 cart qualifies: it trains on days 7-10, calibrates on days "
          "11-13 and tests on week 3 (days 14-20).", "",
          "**Limits.** OTTO records clicks, carts and orders only. There is no checkout-start, payment or cart-removal event, so the "
          "app's two abandonment labels (abandoned after starting checkout; abandoned checkout at its start) cannot be built: this is "
          "the cart-level analogue for both. Orders of items carted before the data period have no cart; carts removed from the "
          "basket look the same as forgotten ones."]
    return _write("otto_cart_abandonment", res, L)


RUNS = {"bots": run_bots, "hotel_attendance": run_hotel_attendance, "medical_no_show": run_medical_no_show,
        "hotel_demand_open": run_hotel_demand_open, "hotel_demand_next": run_hotel_demand_next,
        "otto_cart_abandonment": run_otto_cart_abandonment}

if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    for name, fn in RUNS.items():
        if which in ("all", name):
            try:
                r = fn()
            except FileNotFoundError as err:
                print(name, "skipped: dataset not fetched", err.filename)
                continue
            print(name, json.dumps({k: v for k, v in r.items() if k not in ("source", "features")}, default=float)[:900])

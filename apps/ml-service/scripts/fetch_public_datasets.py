"""
PUBLIC datasets for development experiments only (data-source class PUBLIC). They are NOT TicketLedger data,
never enter a database export, can never train a candidate for the app (ml.train refuses them) and their results
are never evidence of real-world performance.

    python scripts/fetch_public_datasets.py [--list] [--only online_shoppers]

Each dataset is downloaded into data/public/<name>/ (raw files are git-ignored: re-fetch with this script) with a
manifest.json: source URL, license, citation, SHA-256 of the archive, download time. Licenses were checked on the
publisher's page (2026-11-21).
"""

import argparse
import datetime as dt
import hashlib
import io
import json
import os
import sys
import urllib.request
import zipfile

BASE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "public")

CATALOGUE = {
    "online_shoppers": {
        "title": "Online Shoppers Purchasing Intention Dataset",
        "url": "https://archive.ics.uci.edu/static/public/468/online+shoppers+purchasing+intention+dataset.zip",
        "page": "https://archive.ics.uci.edu/dataset/468/online+shoppers+purchasing+intention+dataset",
        "license": "CC BY 4.0 (Creative Commons Attribution 4.0 International); credit required",
        "citation": "Sakar, C. & Kastro, Y. (2018). Online Shoppers Purchasing Intention Dataset [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C5F88Q",
        "rows": 12330, "label": "Revenue (session ended with a purchase)",
        "feature": "A. Purchase intent (experimentation only)",
        "suitability": "E-commerce browsing sessions (one shop, one year, months without a year), not event ticketing: no event, "
                       "price, seat or days-to-event fields. Useful to exercise the intent pipeline, calibration and the "
                       "new-vs-returning split (VisitorType); NOT usable to train or validate TicketLedger models.",
        "files": ["online_shoppers_intention.csv"], "fetch": True,
    },
    "online_retail_ii": {
        "title": "Online Retail II",
        "url": "https://archive.ics.uci.edu/static/public/502/online+retail+ii.zip",
        "page": "https://archive.ics.uci.edu/dataset/502/online+retail+ii",
        "license": "CC BY 4.0 (Creative Commons Attribution 4.0 International); credit required",
        "citation": "Chen, D. (2012). Online Retail II [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C5CG6D",
        "rows": 1067371, "label": "none (transactions; 'C' invoices are cancellations)",
        "feature": "D. Customer behaviour (report-method experiments only)",
        "suitability": "Gift-ware wholesale/retail transactions: repeat purchases and spending patterns can exercise the "
                       "behaviour reports, but customers, products and seasonality are unrelated to ticketing. Not fetched "
                       "by default (43.5 MB xlsx, needs openpyxl).",
        "files": ["online_retail_II.xlsx"], "fetch": False,
    },
    "credit_card_fraud": {
        "title": "Credit Card Fraud Detection (ULB, September 2013)",
        "url": "https://openml.org/data/v1/download/1673544/creditcard.arff",
        "page": "https://www.openml.org/d/1597",
        "license": "Public (OpenML dataset 1597, checked 2026-11-26); citation requested",
        "citation": "Dal Pozzolo, A., Caelen, O., Johnson, R. A. & Bontempi, G. (2015). Calibrating Probability with Undersampling for Unbalanced Classification. IEEE Symposium on Computational Intelligence and Data Mining (CIDM).",
        "rows": 284807, "label": "Class (1 = fraud, 492 of 284,807)",
        "feature": "C. Fraud (method check only)",
        "suitability": "Card transactions of European cardholders over two days, with anonymised PCA features: NOT ticket scalping "
                       "and no shared inputs with the TicketLedger fraud model. Useful to check the fraud METHOD on genuinely "
                       "recorded, very rare fraud: chronological split, calibration, a flag threshold fixed at 1% false flags on "
                       "the calibration period, precision / recall against a simple rule.",
        "files": ["creditcard.csv"], "fetch": True, "format": "arff",
    },
    "hotel_bookings": {
        "title": "Hotel booking demand datasets (two Portuguese hotels, arrivals Jul 2015 - Aug 2017)",
        "url": "https://raw.githubusercontent.com/rfordatascience/tidytuesday/main/data/2020/2020-02-11/hotels.csv",
        "page": "https://doi.org/10.1016/j.dib.2018.11.126",
        "license": "CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday",
        "citation": "Antonio, N., de Almeida, A. & Nunes, L. (2019). Hotel booking demand datasets. Data in Brief 22, 41-49. https://doi.org/10.1016/j.dib.2018.11.126",
        "rows": 119390, "label": "reservation_status (Check-Out / Canceled / No-Show); is_canceled; booking date = arrival - lead_time",
        "feature": "Attendance (no-show) and both demand models (booking curves per arrival night)",
        "suitability": "Real bookings with lead time, the guest's earlier cancellations and stays, deposit type and channel: the "
                       "closest open analogue of tickets bought ahead of a dated event. Hotel nights are not events and two "
                       "hotels are not a marketplace; experiments only.",
        "files": ["hotels.csv"], "fetch": True, "format": "csv",
    },
    "medical_no_show": {
        "title": "Medical Appointments No-Show (Brazil, 2016-2022)",
        "url": "https://data.mendeley.com/public-files/datasets/wm6w2fvkfj/files/19bc39c8-479d-4dfb-9bca-787022ca3a8b/file_downloaded",
        "page": "https://data.mendeley.com/datasets/wm6w2fvkfj/1",
        "license": "CC BY 4.0 (Mendeley Data page, checked 2026-12-03)",
        "citation": "Medical Appointments No-Show (2023). Mendeley Data, V1. https://doi.org/10.17632/wm6w2fvkfj.1",
        "rows": 49593, "label": "no_show (yes/no)",
        "feature": "Attendance (second, weaker analogue)",
        "suitability": "Real scheduled appointments with no-show outcome, time of day, weather and age, but no booking lead "
                       "time and no person history: tests whether context alone predicts no-shows. Not ticketing.",
        "files": ["medical-appointments-no-show-en.csv"], "fetch": True, "format": "csv",
    },
    "web_robot_detection": {
        "title": "Web robot detection - Server logs (labelled sessions with features)",
        "url": "https://zenodo.org/api/records/3477932/files/simple_features.csv/content",
        "urls": {"simple_features.csv": "https://zenodo.org/api/records/3477932/files/simple_features.csv/content",
                 "semantic_features.csv": "https://zenodo.org/api/records/3477932/files/semantic_features.csv/content"},
        "page": "https://zenodo.org/records/3477932",
        "license": "CC BY 4.0 (Zenodo record metadata, checked 2026-12-03)",
        "citation": "Lagopoulos, A. & Tsoumakas, G. (2019). Web robot detection - Server logs [Data set]. Zenodo. https://doi.org/10.5281/zenodo.3477932",
        "rows": 67351, "label": "ROBOT (1 = bot session)",
        "feature": "Fraud: the automated-buyer (bot) part",
        "suitability": "Real web sessions of a library search site labelled bot / human, with request rate, timing regularity, "
                       "night share and error-rate features: the same kind of signal the TicketLedger rule uses for machine-speed "
                       "buyers. No purchases and no timestamps per session (random split only). Experiments only.",
        "files": ["simple_features.csv", "semantic_features.csv"], "fetch": True, "format": "csv",
    },
    "otto_recsys": {
        "title": "OTTO session dataset, train split (4 weeks of complete user activity: clicks, carts, orders)",
        "url": "kaggle:otto/recsys-dataset/otto-recsys-train.jsonl",
        "page": "https://github.com/otto-de/recsys-dataset",
        "license": "CC BY 4.0 (dataset README, checked 2026-12-03); code MIT",
        "citation": "Philipp Normann, Sophie Baumeister & Timo Wilm (2023). OTTO Recommender Systems Dataset. https://github.com/otto-de/recsys-dataset",
        "rows": 12899779, "label": "derived: a cart add followed by an order of that item (or any order) within 24 h / 7 days",
        "feature": "Abandonment (both models): cart-level analogue only",
        "suitability": "Real webshop activity with carts and orders. Only clicks, carts and orders are recorded: no checkout-start, "
                       "payment or cart-removal event, so checkout abandonment cannot be labelled; cart abandonment can. The train "
                       "split is used because the test split is the following week (sessions overlapping it were trimmed from "
                       "train, so carts too close to the end have no observable outcome and are dropped). Experiments only.",
        # ~11 GB unzipped: not fetched by default (python scripts/fetch_public_datasets.py --only otto_recsys)
        "files": ["otto-recsys-train.jsonl"], "fetch": False, "format": "kaggle", "kaggle": {"dataset": "otto/recsys-dataset", "file": "otto-recsys-train.jsonl"},
    },
    "mta_stadium_ridership": {
        "title": "MTA Subway Hourly Ridership 2020-2024, stadium stations (161 St-Yankee Stadium, Mets-Willets Point)",
        "url": "https://data.ny.gov/resource/wujg-7c2s.json",
        "page": "https://data.ny.gov/Transportation/MTA-Subway-Hourly-Ridership-2020-2024/wujg-7c2s",
        "license": "NY Open Data (data.ny.gov terms of use: free public use); no license field in the dataset metadata",
        "citation": "Metropolitan Transportation Authority. MTA Subway Hourly Ridership: 2020-2024. data.ny.gov, dataset wujg-7c2s.",
        "rows": None, "label": "riders entering per hour (summed over payment methods)",
        "feature": "Crowd flow (arrivals by hour around the event start)",
        "suitability": "Real hourly entries at the two stadium stations; joined with game start times (espn_mlb_games) they give "
                       "real arrival curves around an event. Hourly, not per 5 minutes, and station entries include non-fans. "
                       "Experiments only.",
        "files": ["stadium_hourly.csv"], "fetch": True, "format": "mta",
        "stations": {"604": "161 St-Yankee Stadium", "448": "Mets-Willets Point"}, "years": [2022, 2023, 2024],
    },
    "espn_mlb_games": {
        "title": "MLB regular-season games 2022-2024: start time, venue, attendance (ESPN public site API)",
        "url": "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams/{team}/schedule?season={season}&seasontype=2",
        "page": "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams",
        "license": "No open license: ESPN terms of use apply. Fetched for private, non-commercial experiments only; never "
                   "redistributed (git-ignored) and never shown in the app.",
        "citation": "ESPN, MLB team schedules (site.api.espn.com), fetched for research use.",
        "rows": None, "label": "attendance per game; start time (UTC)",
        "feature": "Demand at sales open (event-level demand) and crowd flow (event start times)",
        "suitability": "Real dated events with real attendance (demand) and start times. Baseball, not Pakistani events; "
                       "attendance is capped by stadium size; ticket-sales timing is not known. Experiments only.",
        # Not fetched: the API answers 403 to this script (2026-12-03); waiting for a decision on another source
        "files": ["games.csv"], "fetch": False, "format": "espn", "seasons": [2022, 2023, 2024],
    },
}
# Looked at and NOT used
REJECTED = {
    "fashion_ecommerce_churn_zenodo_21805972": "CC BY 4.0, but synthetic (generated names and company e-mail domains): not real data.",
    "retailrocket": "Kaggle only; license not confirmed. Not used.",
    "retrosheet": "Host unreachable from this network (2026-12-03). ESPN schedules used for start times instead.",
    "kaggle_event_recommendation_challenge": "Kaggle competition data: the rules page could not be read (script-rendered), and "
                                             "competition data is normally limited to the competition. Not used.",
    "crowd_flow_gate_scans": "No public dataset of venue gate scans per 5 minutes was found; hourly stadium-station entries "
                             "(mta_stadium_ridership) are the closest real arrival data.",
}


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def get(url, timeout=600):
    req = urllib.request.Request(url, headers={"User-Agent": "dataset-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_mta(meta, path):
    """Hourly entries per stadium station, summed over payment methods and fare classes (Socrata API, paged)."""
    import csv
    import urllib.parse
    rows = []
    for sid in meta["stations"]:
        for year in meta["years"]:
            offset = 0
            while True:
                q = urllib.parse.urlencode({
                    "$select": "transit_timestamp, sum(ridership) as riders",
                    "$where": f"station_complex_id='{sid}' AND transit_timestamp between '{year}-01-01T00:00:00' and '{year}-12-31T23:59:59'",
                    "$group": "transit_timestamp", "$order": "transit_timestamp", "$limit": 50000, "$offset": offset})
                page = json.loads(get(f"{meta['url']}?{q}"))
                rows += [(sid, meta["stations"][sid], r["transit_timestamp"], r["riders"]) for r in page]
                if len(page) < 50000:
                    break
                offset += 50000
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["station_complex_id", "station", "hour_local", "riders"])
        w.writerows(rows)
    return open(path, "rb").read()


def fetch_espn(meta, path):
    """Every team's regular-season schedule; one row per completed game (home team's view)."""
    import csv
    teams = json.loads(get("https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams"))
    abbrs = [t["team"]["abbreviation"] for t in teams["sports"][0]["leagues"][0]["teams"]]
    games = {}
    for season in meta["seasons"]:
        for team in abbrs:
            d = json.loads(get(meta["url"].format(team=team.lower(), season=season)))
            for e in d.get("events", []):
                c = e["competitions"][0]
                if not c.get("status", {}).get("type", {}).get("completed"):
                    continue
                home = next((x for x in c["competitors"] if x["homeAway"] == "home"), None)
                away = next((x for x in c["competitors"] if x["homeAway"] == "away"), None)
                if not home or not away:
                    continue
                games[e["id"]] = {"game_id": e["id"], "season": season, "start_utc": e["date"], "venue": c.get("venue", {}).get("fullName"),
                                  "home": home["team"]["abbreviation"], "away": away["team"]["abbreviation"],
                                  "attendance": c.get("attendance") or "", "neutral_site": int(bool(c.get("neutralSite")))}
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["game_id", "season", "start_utc", "venue", "home", "away", "attendance", "neutral_site"])
        w.writeheader()
        w.writerows(sorted(games.values(), key=lambda g: g["start_utc"]))
    return open(path, "rb").read()


def sha256_file(path, chunk=1 << 24):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def fetch_kaggle(name, meta, out):
    """Kaggle download through the official package. Credentials come from KAGGLE_API_TOKEN (or ~/.kaggle/access_token,
    or the legacy kaggle.json): this script never reads, prints or stores them. Large files are hashed in chunks."""
    from kaggle.api.kaggle_api_extended import KaggleApi   # importing `kaggle` itself authenticates at import time
    api = KaggleApi()
    api.authenticate()
    k = meta["kaggle"]
    api.dataset_download_file(k["dataset"], k["file"], path=out, force=False, quiet=False)
    target = os.path.join(out, k["file"])
    if not os.path.exists(target) and os.path.exists(target + ".zip"):
        with zipfile.ZipFile(target + ".zip") as z:
            z.extract(k["file"], out)
        os.remove(target + ".zip")
    digest = sha256_file(target)
    manifest = {"source_class": "PUBLIC", "name": name, **{x: meta[x] for x in ("title", "url", "page", "license", "citation", "label", "feature", "suitability")},
                "archive_sha256": digest, "files": {k["file"]: digest},
                "downloaded_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                "never": "train or evaluate a TicketLedger candidate; be presented as TicketLedger customer data"}
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    return manifest


def fetch(name, meta):
    out = os.path.join(BASE, name)
    os.makedirs(out, exist_ok=True)
    if meta.get("format") == "kaggle":
        return fetch_kaggle(name, meta, out)
    fmt = meta.get("format")
    if fmt in ("mta", "espn"):
        blob = (fetch_mta if fmt == "mta" else fetch_espn)(meta, os.path.join(out, meta["files"][0]))
    elif fmt == "csv":
        blobs = {fn: get(meta.get("urls", {}).get(fn, meta["url"])) for fn in meta["files"]}
        for fn, b in blobs.items():
            with open(os.path.join(out, fn), "wb") as f:
                f.write(b)
        blob = b"".join(blobs[fn] for fn in meta["files"])
    else:
        blob = get(meta["url"])
    if fmt in ("mta", "espn", "csv"):
        pass
    elif fmt == "arff":
        # ARFF -> CSV: the header names the columns; the rows after @data are already comma-separated
        cols, rows, in_data = [], [], False
        for line in blob.decode("utf-8").splitlines():
            t = line.strip()
            if not t or t.startswith("%"):
                continue
            if in_data:
                rows.append(t.replace("'", ""))
            elif t.lower().startswith("@attribute"):
                cols.append(t.split()[1].strip("'\""))
            elif t.lower().startswith("@data"):
                in_data = True
        with open(os.path.join(out, meta["files"][0]), "w", encoding="utf-8", newline="") as f:
            f.write(",".join(cols) + chr(10) + chr(10).join(rows) + chr(10))
    else:
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            for member in z.namelist():
                base = os.path.basename(member)
                if base in meta["files"]:
                    with open(os.path.join(out, base), "wb") as f:
                        f.write(z.read(member))
    manifest = {"source_class": "PUBLIC", "name": name, **{k: meta[k] for k in ("title", "url", "page", "license", "citation", "label", "feature", "suitability")},
                "archive_sha256": sha256(blob), "files": {fn: sha256(open(os.path.join(out, fn), "rb").read()) for fn in meta["files"]},
                "downloaded_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                "never": "train or evaluate a TicketLedger candidate; be presented as TicketLedger customer data"}
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    return manifest


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--only", default=None)
    args = ap.parse_args(argv)
    if args.list:
        print(json.dumps({"catalogue": CATALOGUE, "rejected": REJECTED}, indent=2))
        return 0
    for name, meta in CATALOGUE.items():
        if (args.only and name != args.only) or (not args.only and not meta["fetch"]):
            continue
        m = fetch(name, meta)
        print(f"{name}: {', '.join(m['files'])} (archive sha256 {m['archive_sha256'][:12]}) -> data/public/{name}/")
    return 0


if __name__ == "__main__":
    sys.exit(main())

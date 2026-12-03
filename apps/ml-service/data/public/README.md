# PUBLIC datasets (development experiments only)

Data-source class **PUBLIC**. These are externally published datasets with verified licenses. They are kept
apart from TicketLedger data, never enter a database export, are refused by `ml.train` and are never presented
as TicketLedger customer data or as evidence of real-world performance.

```
python scripts/fetch_public_datasets.py --list      # catalogue: sources, licenses, citations, suitability, rejected datasets
python scripts/fetch_public_datasets.py             # download (raw files are git-ignored; manifest.json records SHA-256)
python -m ml.public_experiment                      # purchase-intent method on Online Shoppers -> reports/public/
python -m ml.public_analogues all                   # bots, hotel attendance, medical no-show, hotel demand (2 tasks)
```

| Dataset | Source | License (checked 2026-11-21) | Used for |
|---|---|---|---|
| Online Shoppers Purchasing Intention (12,330 sessions) | UCI, doi 10.24432/C5F88Q | CC BY 4.0 | A. purchase-intent method experiment (e-commerce, not ticketing) |
| Online Retail II (1,067,371 transactions) | UCI, doi 10.24432/C5CG6D | CC BY 4.0 | D. behaviour-report method experiments (not fetched by default) |
| Credit Card Fraud (284,807 transactions) | ULB via OpenML 1597 | public, citation requested | Fraud method check |
| Hotel booking demand (119,390 bookings) | Antonio et al. 2019, doi 10.1016/j.dib.2018.11.126 | CC BY 4.0 | Attendance (no-show), both demand models |
| Medical appointments no-show (49,593) | Mendeley Data, doi 10.17632/wm6w2fvkfj.1 | CC BY 4.0 | Attendance (context-only check) |
| Web robot detection (67,351 labelled sessions) | Zenodo, doi 10.5281/zenodo.3477932 | CC BY 4.0 | Fraud: bot buyers |
| MTA subway hourly ridership, stadium stations | data.ny.gov wujg-7c2s | NY Open Data terms | Crowd flow (needs game start times) |

Research across all 8 models, results and pending decisions: `docs/ml-public-dataset-research.md`.

Not used: Kaggle Event Recommendation Engine
Challenge (rules unreadable; competition data), credit-card fraud (unrelated to bots). No public gate-scan /
crowd-flow dataset was found. No public ticketing dataset suitable for training TicketLedger models was found.

# PUBLIC analogue: bot buyers (fraud model) on labelled web-robot sessions

**Source:** Lagopoulos, A. & Tsoumakas, G. (2019). Web robot detection - Server logs [Data set]. Zenodo. https://doi.org/10.5281/zenodo.3477932 License: CC BY 4.0 (Zenodo record metadata, checked 2026-12-03). Library search-engine sessions, not ticket purchases; experiment only.

random 60/20/20 stratified by label (sessions have no timestamps); 13,471 test sessions, 20.0% bots.

| Features | AUC | Avg precision | Flags at 1% false flags: precision / bots caught | Rule, same number of flags: precision / caught | Rule AUC |
|---|---|---|---|---|---|
| Timing only (what the app records) | 0.9474 | 0.7646 | 0.9179 / 0.2857 | 0.0321 / 0.01 | 0.1879 |
| All 35 features | 0.9959 | 0.9839 | 0.9546 / 0.9278 | 0.0181 / 0.0178 | 0.1879 |

The rule is the app's machine-speed idea (many requests at short intervals), given the same number of flags as the model.
Random split: sessions of one bot can sit on both sides, so these numbers are optimistic.

**Finding:** the median bot session here is a single request (humans: 30 requests). Bots that spread their requests thinly look *quieter* than people per session, so the volume-and-speed rule ranks them below humans (AUC under 0.5). This matches the app's "sophisticated bots" (human-speed, spread over many accounts): a per-session speed rule misses them, and links between accounts and history are needed.

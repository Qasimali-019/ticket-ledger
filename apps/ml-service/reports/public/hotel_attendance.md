# PUBLIC analogue: attendance (no-show) on hotel bookings

**Source:** Antonio, N., de Almeida, A. & Nunes, L. (2019). Hotel booking demand datasets. Data in Brief 22, 41-49. https://doi.org/10.1016/j.dib.2018.11.126 License: CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday. Hotel stays, not events; experiment only.

Population: bookings still active 24 h before arrival (check-outs, no-shows, cancellations in the last day). Label: 1 = did not turn up (No-Show or cancelled in the last day).
chronological by arrival date: 60% train, 20% calibration, 20% test; test arrivals 2017-04-12 to 2017-08-31 (15,577 bookings, 2.7% did not turn up).

| | AUC | Avg precision | Top-10% share of no-shows | Brier (base rate) | Calibration error |
|---|---|---|---|---|---|
| Model | 0.6992 | 0.0823 | 0.0811 | 0.02518 (0.02599) | 0.0066 |
| Rule (earlier cancellations, repeat guest) | 0.5108 | | 0.032 | | |

Per arrival night (283 nights with 10+ bookings): mean error in no-shows 1.153 (model) vs 1.306 (base rate x bookings).
Features match what a ticket has 24 h before the event: lead time, the person's history, group size, price, channel, deposit.

# PUBLIC analogue: demand after publication on hotel booking curves

**Source:** Antonio, N., de Almeida, A. & Nunes, L. (2019). Hotel booking demand datasets. Data in Brief 22, 41-49. https://doi.org/10.1016/j.dib.2018.11.126 License: CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday. Hotel nights, not events; experiment only.

Task: bookings in the next window for a night on sale, from its bookings so far, sampled every 7 days up to 120 days before the night. by arrival night: oldest 75% of nights train, newest 25% test.

| Window | Model WAPE | Model mean error | Baseline (last 7 days' pace) WAPE | Baseline mean error | Test points with 0 bookings |
|---|---|---|---|---|---|
| Next 24 h (the app's label) | 1.3825 | 0.5741 | 1.3108 | 0.5443 | 77% |
| Next 7 days | 0.7861 | 2.2411 | 0.9339 | 2.6627 | 31% |

Two hotels sell only a few rooms per night per day, so the 24-hour label is mostly zero: much sparser than ticket sales for an event. The 7-day window shows whether the sales-so-far signal is there once counts are less sparse.

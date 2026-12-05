# PUBLIC analogue: demand at sales open on hotel booking curves

**Source:** Antonio, N., de Almeida, A. & Nunes, L. (2019). Hotel booking demand datasets. Data in Brief 22, 41-49. https://doi.org/10.1016/j.dib.2018.11.126 License: CC BY 4.0 (the Data in Brief article and its data; checked through Crossref 2026-12-03); copy served by TidyTuesday. Hotel nights, not events; experiment only.

Task: total bookings for an arrival night, predicted 120 days before it, from the night's calendar and nights already complete then (like an event's type, date and the organizer's past events).
chronological by arrival night: 75% train, 25% test; test nights 2017-03-30 to 2017-08-31.

| | Weighted error (WAPE) | Mean error (bookings) |
|---|---|---|
| Model | 0.2619 | 23.84 |
| Baseline: average of the last 8 same-weekday nights | 0.3208 | 29.203 |

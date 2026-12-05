# PUBLIC analogue: attendance (no-show) on medical appointments

**Source:** Medical Appointments No-Show (2023). Mendeley Data, V1. https://doi.org/10.17632/wm6w2fvkfj.1 License: CC BY 4.0 (Mendeley Data page, checked 2026-12-03). Clinic appointments, not events; experiment only.

chronological by appointment date: 60/20/20; test 2021-01-27 to 2022-02-25 (9,919 appointments, 15.4% no-shows).

| AUC | Avg precision | Top-10% share | Brier (base rate) | Calibration error |
|---|---|---|---|---|
| 0.485 | 0.1491 | 0.1286 | 0.13127 (0.13713) | 0.0337 |

Context only (time, weather, specialty, age): no booking lead time and no person history (the strongest no-show signals elsewhere). A weak result here says context alone is not enough.

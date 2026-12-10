# TicketLedger ML service image (internal: only the API calls it). Build context: apps/ml-service.
#   docker build -t ticketledger-ml:<sha> apps/ml-service
# Python 3.13 and scikit-learn 1.6.1 match the environment that trained models/v0 (registry.json fingerprints).
FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    ML_ENV=production
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt
COPY main.py ./
COPY ml ml
COPY scripts scripts
COPY models/v0 models/v0
COPY reports/v0 reports/v0
COPY reports/public reports/public
RUN useradd --system --no-create-home --uid 10001 ml
USER ml
EXPOSE 8000
# One worker: the models are loaded once per process
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]

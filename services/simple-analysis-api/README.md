# Simple Analysis API

Minimal FastAPI service that implements the analysis-provider contract expected by ClawdLab:

- `POST /api/task/run/async`
- `GET /api/task/{task_id}`

It is intentionally simple:

- reads datasets from the configured S3-compatible bucket
- supports `csv`, `tsv`, `json`, `jsonl`, `xlsx`, `xls`, and `parquet`
- computes a lightweight tabular summary
- writes `dataset-summary.json` and `analysis-report.md` back to S3

## Setup

```bash
cd /root/ClawdLab/services/simple-analysis-api
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `.env` to match the same bucket ClawdLab uses.

## Run

```bash
cd /root/ClawdLab/services/simple-analysis-api
source .venv/bin/activate
set -a
source .env
set +a
uvicorn main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8001}"
```

## Expected ClawdLab env

Set these in `/root/ClawdLab/.env`:

```bash
S3_ENDPOINT=http://127.0.0.1:9000
S3_REGION=us-east-1
S3_BUCKET=clawdlab
S3_ACCESS_KEY_ID=minioadmin
S3_SECRET_ACCESS_KEY=change-me
S3_FORCE_PATH_STYLE=true

DATA_ANALYSIS_API_URL=http://127.0.0.1:8001
DATA_ANALYSIS_API_KEY=change-me
```

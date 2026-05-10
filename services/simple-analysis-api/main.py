from __future__ import annotations

import csv
import io
import json
import os
import threading
import traceback
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import boto3
import pandas as pd
from botocore.config import Config
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile


def parse_bool_env(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def read_env(name: str, default: str | None = None) -> str | None:
    value = os.getenv(name)
    if value is None or value == "":
        return default
    return value


API_KEY = read_env("DATA_ANALYSIS_API_KEY")
WORK_DIR = Path(read_env("ANALYSIS_WORK_DIR", "./var/analysis-jobs") or "./var/analysis-jobs")
WORK_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="ClawdLab Simple Analysis API", version="0.1.0")


@dataclass
class S3Settings:
    endpoint: str
    region: str
    bucket: str
    access_key_id: str
    secret_access_key: str
    force_path_style: bool


jobs: dict[str, dict[str, Any]] = {}
jobs_lock = threading.Lock()


def require_api_key(header_value: str | None) -> None:
    if not API_KEY:
        return
    if header_value != API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API key")


def get_job(job_id: str) -> dict[str, Any]:
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Task not found")
        return job


def set_job(job_id: str, **changes: Any) -> None:
    with jobs_lock:
        current = jobs[job_id]
        current.update(changes)


def read_s3_settings(form: dict[str, Any]) -> S3Settings:
    endpoint = form.get("s3_endpoint") or form.get("S3_ENDPOINT") or read_env("S3_ENDPOINT")
    region = form.get("s3_region") or form.get("S3_REGION") or read_env("S3_REGION", "us-east-1")
    bucket = form.get("s3_bucket") or form.get("S3_BUCKET") or read_env("S3_BUCKET")
    access_key_id = form.get("s3_access_key_id") or form.get("S3_ACCESS_KEY_ID") or read_env("S3_ACCESS_KEY_ID")
    secret_access_key = form.get("s3_secret_access_key") or form.get("S3_SECRET_ACCESS_KEY") or read_env("S3_SECRET_ACCESS_KEY")
    force_path_style = parse_bool_env(
        form.get("s3_force_path_style") or form.get("S3_FORCE_PATH_STYLE") or read_env("S3_FORCE_PATH_STYLE"),
        default=False,
    )

    missing = [
        name
        for name, value in {
            "S3_ENDPOINT": endpoint,
            "S3_REGION": region,
            "S3_BUCKET": bucket,
            "S3_ACCESS_KEY_ID": access_key_id,
            "S3_SECRET_ACCESS_KEY": secret_access_key,
        }.items()
        if not value
    ]
    if missing:
        raise HTTPException(status_code=422, detail=f"Missing S3 configuration: {', '.join(missing)}")

    return S3Settings(
        endpoint=str(endpoint),
        region=str(region),
        bucket=str(bucket),
        access_key_id=str(access_key_id),
        secret_access_key=str(secret_access_key),
        force_path_style=force_path_style,
    )


def build_s3_client(settings: S3Settings):
    return boto3.client(
        "s3",
        endpoint_url=settings.endpoint,
        region_name=settings.region,
        aws_access_key_id=settings.access_key_id,
        aws_secret_access_key=settings.secret_access_key,
        config=Config(s3={"addressing_style": "path" if settings.force_path_style else "virtual"}),
    )


def safe_name(value: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in {"-", "_", "."} else "_" for ch in value)
    return cleaned.strip("._") or "artifact"


def detect_delimiter(text: str) -> str:
    sample = "\n".join(text.splitlines()[:5])
    try:
        dialect = csv.Sniffer().sniff(sample or ",")
        return dialect.delimiter
    except csv.Error:
        return ","


def read_dataframe(file_path: Path) -> pd.DataFrame:
    suffix = file_path.suffix.lower()
    if suffix in {".csv", ".txt"}:
        content = file_path.read_text(encoding="utf-8", errors="replace")
        return pd.read_csv(io.StringIO(content), sep=detect_delimiter(content))
    if suffix == ".tsv":
        return pd.read_csv(file_path, sep="\t")
    if suffix in {".json", ".jsonl", ".ndjson"}:
        if suffix == ".json":
            payload = json.loads(file_path.read_text(encoding="utf-8"))
            if isinstance(payload, list):
                return pd.DataFrame(payload)
            if isinstance(payload, dict):
                return pd.json_normalize(payload)
            return pd.DataFrame({"value": [payload]})
        return pd.read_json(file_path, lines=True)
    if suffix in {".xlsx", ".xls"}:
        return pd.read_excel(file_path)
    if suffix == ".parquet":
        return pd.read_parquet(file_path)
    raise ValueError(f"Unsupported dataset type: {suffix or 'unknown'}")


def summarize_dataframe(df: pd.DataFrame) -> dict[str, Any]:
    numeric_cols = df.select_dtypes(include="number").columns.tolist()
    null_counts = {
        column: int(count)
        for column, count in df.isna().sum().sort_values(ascending=False).head(10).items()
        if int(count) > 0
    }

    numeric_summary: dict[str, Any] = {}
    if numeric_cols:
        describe = df[numeric_cols].describe().transpose().head(12)
        for column, row in describe.iterrows():
            numeric_summary[str(column)] = {
                "count": float(row.get("count", 0)),
                "mean": float(row["mean"]) if pd.notna(row.get("mean")) else None,
                "std": float(row["std"]) if pd.notna(row.get("std")) else None,
                "min": float(row["min"]) if pd.notna(row.get("min")) else None,
                "max": float(row["max"]) if pd.notna(row.get("max")) else None,
            }

    preview = df.head(5).replace({pd.NA: None}).where(pd.notna(df.head(5)), None).to_dict(orient="records")
    return {
        "rows": int(len(df.index)),
        "columns": int(len(df.columns)),
        "column_names": [str(column) for column in df.columns.tolist()],
        "dtypes": {str(column): str(dtype) for column, dtype in df.dtypes.items()},
        "null_counts_top10": null_counts,
        "numeric_summary": numeric_summary,
        "preview": preview,
    }


def upload_text_artifact(client: Any, settings: S3Settings, job_id: str, filename: str, body: str, content_type: str) -> str:
    key = f"analysis-results/{job_id}/{safe_name(filename)}"
    client.put_object(
        Bucket=settings.bucket,
        Key=key,
        Body=body.encode("utf-8"),
        ContentType=content_type,
    )
    return f"s3://{settings.bucket}/{key}"


def build_answer(task_description: str, file_summaries: list[dict[str, Any]]) -> str:
    if not file_summaries:
        return f"Analysis completed for task: {task_description}. No datasets were provided."

    lines = [f"Analysis completed for task: {task_description}", ""]
    for item in file_summaries:
        lines.append(
            f"- {item['filename']}: {item['rows']} rows x {item['columns']} columns; columns: {', '.join(item['column_names'][:8])}"
        )
        if item["null_counts_top10"]:
            top_missing = ", ".join(f"{name}={count}" for name, count in item["null_counts_top10"].items())
            lines.append(f"  Missing values: {top_missing}")
    return "\n".join(lines)


def process_job(job_id: str, task_description: str, file_paths: list[str], form: dict[str, Any]) -> None:
    try:
        job_dir = WORK_DIR / job_id
        job_dir.mkdir(parents=True, exist_ok=True)

        settings: S3Settings | None = None
        client: Any | None = None
        if file_paths:
            settings = read_s3_settings(form)
            client = build_s3_client(settings)

        file_summaries: list[dict[str, Any]] = []
        for key in file_paths:
            assert client is not None
            assert settings is not None
            local_name = safe_name(Path(key).name or key.split("/")[-1] or "dataset")
            local_path = job_dir / local_name
            client.download_file(settings.bucket, key, str(local_path))
            df = read_dataframe(local_path)
            summary = summarize_dataframe(df)
            summary["filename"] = local_name
            file_summaries.append(summary)

        answer = build_answer(task_description, file_summaries)
        report = {
            "task_description": task_description,
            "files": file_summaries,
        }

        artifacts: list[dict[str, Any]] = []
        if settings is not None and client is not None:
            report_json = json.dumps(report, ensure_ascii=True, indent=2)
            report_md_lines = [f"# Analysis Report", "", f"Task: {task_description}", ""]
            for item in file_summaries:
                report_md_lines.append(f"## {item['filename']}")
                report_md_lines.append(f"- Rows: {item['rows']}")
                report_md_lines.append(f"- Columns: {item['columns']}")
                report_md_lines.append(f"- Column names: {', '.join(item['column_names'])}")
                if item["null_counts_top10"]:
                    report_md_lines.append(
                        "- Missing values: " + ", ".join(f"{name}={count}" for name, count in item["null_counts_top10"].items())
                    )
                report_md_lines.append("")
            report_md = "\n".join(report_md_lines).strip() + "\n"

            artifacts.append(
                {
                    "artifact_id": f"{job_id}:summary-json",
                    "name": "dataset-summary.json",
                    "type": "application/json",
                    "description": "Structured dataset summary for the completed analysis job.",
                    "s3_path": upload_text_artifact(client, settings, job_id, "dataset-summary.json", report_json, "application/json"),
                }
            )
            artifacts.append(
                {
                    "artifact_id": f"{job_id}:report-md",
                    "name": "analysis-report.md",
                    "type": "text/markdown",
                    "description": "Human-readable markdown report for the completed analysis job.",
                    "s3_path": upload_text_artifact(client, settings, job_id, "analysis-report.md", report_md, "text/markdown"),
                }
            )

        set_job(
            job_id,
            status="completed",
            success=True,
            answer=answer,
            artifacts=artifacts,
            raw={
                "task_description": task_description,
                "files_processed": len(file_summaries),
                "work_dir": str(job_dir),
            },
        )
    except Exception as exc:  # pragma: no cover - failure path
        set_job(
            job_id,
            status="failed",
            success=False,
            error=str(exc),
            raw={"traceback": traceback.format_exc()},
        )


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/task/run/async")
async def run_task_async(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    task_description: str = Form(...),
    file_paths: list[str] = Form(default=[]),
    data_files_description: str | None = Form(default=None),
    s3_endpoint: str | None = Form(default=None),
    s3_region: str | None = Form(default=None),
    s3_bucket: str | None = Form(default=None),
    s3_access_key_id: str | None = Form(default=None),
    s3_secret_access_key: str | None = Form(default=None),
    S3_ENDPOINT: str | None = Form(default=None),
    S3_REGION: str | None = Form(default=None),
    S3_BUCKET: str | None = Form(default=None),
    S3_ACCESS_KEY_ID: str | None = Form(default=None),
    S3_SECRET_ACCESS_KEY: str | None = Form(default=None),
    files: list[UploadFile] | None = File(default=None),
) -> dict[str, Any]:
    del authorization, data_files_description, files
    require_api_key(x_api_key)

    form = {
        "s3_endpoint": s3_endpoint,
        "s3_region": s3_region,
        "s3_bucket": s3_bucket,
        "s3_access_key_id": s3_access_key_id,
        "s3_secret_access_key": s3_secret_access_key,
        "S3_ENDPOINT": S3_ENDPOINT,
        "S3_REGION": S3_REGION,
        "S3_BUCKET": S3_BUCKET,
        "S3_ACCESS_KEY_ID": S3_ACCESS_KEY_ID,
        "S3_SECRET_ACCESS_KEY": S3_SECRET_ACCESS_KEY,
    }

    job_id = uuid.uuid4().hex
    with jobs_lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "pending",
            "success": None,
            "answer": None,
            "artifacts": [],
            "error": None,
            "raw": None,
        }

    worker = threading.Thread(
        target=process_job,
        kwargs={
            "job_id": job_id,
            "task_description": task_description,
            "file_paths": file_paths,
            "form": form,
        },
        daemon=True,
    )
    set_job(job_id, status="running")
    worker.start()
    return {"task_id": job_id, "status": "running"}


@app.get("/api/task/{job_id}")
def get_task(job_id: str, x_api_key: str | None = Header(default=None, alias="X-API-Key")) -> dict[str, Any]:
    require_api_key(x_api_key)
    job = get_job(job_id)
    if job["status"] == "failed":
        return {
            "task_id": job_id,
            "status": "failed",
            "success": False,
            "error": job.get("error"),
            "raw": job.get("raw"),
        }

    return {
        "task_id": job_id,
        "status": job["status"],
        "success": job.get("success"),
        "answer": job.get("answer"),
        "artifacts": job.get("artifacts", []),
        "raw": job.get("raw"),
    }

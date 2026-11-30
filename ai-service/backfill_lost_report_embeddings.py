#!/usr/bin/env python3
"""Backfill the two-tower text embedding for open lost-item reports.

Issue #151: reverse matching now scores the BGE text tower on both sides.
Reports filed before the migration have no ``lost_reports.text_embedding``, so
they cannot flag until their stored description is embedded here. The legacy
combined ``embedding`` column is left untouched.

Default mode is a dry run. Writing requires ``--apply``; each ref code and its
vector dimension are printed first so a bad run is visible. Never prints
credentials or report descriptions.

Run with the ai-service venv:

    ai-service/venv/bin/python ai-service/backfill_lost_report_embeddings.py
    ai-service/venv/bin/python ai-service/backfill_lost_report_embeddings.py --apply
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from sentence_transformers import SentenceTransformer

from vector_guard import require_usable_vector

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / "ai-service" / ".env"
SELECT = "ref_code,description,text_embedding"
TEXT_MODEL = os.environ.get("TEXT_MODEL", "BAAI/bge-small-en-v1.5")
TEXT_EMBEDDING_DIM = 384
# Mirrors MAX_EMBED_TEXT_LENGTH in web/src/lib/aiService.js so a backfilled
# vector matches what the live report flow would have written.
MAX_EMBED_TEXT_LENGTH = 1000
TIMEOUT = 120


def load_env() -> None:
    if not ENV.exists():
        return
    for line in ENV.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def headers(key: str) -> dict:
    return {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }


def fetch_reports(base: str, key: str, ref_codes: list[str]) -> list[dict]:
    query = f"lost_reports?select={SELECT}&status=eq.open&order=ref_code"
    if ref_codes:
        encoded = urllib.parse.quote(",".join(ref_codes))
        query += f"&ref_code=in.({encoded})"
    else:
        query += "&text_embedding=is.null"
    request = urllib.request.Request(
        f"{base}/rest/v1/{query}", headers=headers(key)
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.load(response)


def patch_report(base: str, key: str, ref_code: str, vector: list[float]) -> None:
    request = urllib.request.Request(
        f"{base}/rest/v1/lost_reports?ref_code=eq.{urllib.parse.quote(ref_code)}",
        data=json.dumps({"text_embedding": vector}).encode(),
        headers={**headers(key), "Prefer": "return=minimal"},
        method="PATCH",
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT):
        return


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write the vectors")
    parser.add_argument(
        "--ref-code",
        action="append",
        default=[],
        help="limit to a ref code (repeatable)",
    )
    args = parser.parse_args()

    load_env()
    base = (os.getenv("SUPABASE_URL") or "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not base or not key:
        raise SystemExit("set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")

    rows = fetch_reports(base, key, args.ref_code)
    if not rows:
        raise SystemExit("no open lost reports needed a text embedding")

    print(f"Loading text model {TEXT_MODEL}...")
    model = SentenceTransformer(TEXT_MODEL, device="cpu")

    skipped = 0
    for row in rows:
        description = (row.get("description") or "").strip()
        text = description[:MAX_EMBED_TEXT_LENGTH]
        try:
            vector = require_usable_vector(
                model.encode(text, normalize_embeddings=True).tolist(),
                "text embedding",
            )
            if len(vector) != TEXT_EMBEDDING_DIM:
                raise ValueError(
                    f"expected a {TEXT_EMBEDDING_DIM}-dim vector, got {len(vector)}"
                )
        except ValueError as error:
            skipped += 1
            print(f"{row['ref_code']} skipped: {error}", file=sys.stderr)
            continue

        print(row["ref_code"])
        print(f"  text_dim={len(vector)}")
        if args.apply:
            patch_report(base, key, row["ref_code"], vector)
            print("  written")

    if not args.apply:
        print("\ndry run — pass --apply to write the vectors")
    if skipped:
        raise SystemExit(f"{skipped} report(s) skipped with unusable vectors")


if __name__ == "__main__":
    main()

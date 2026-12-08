# Multi-arch on purpose: the same image builds on x86_64 (Hetzner CX/CPX,
# Azure B1s) and arm64 (Hetzner CAX, Azure B2pts v2).
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models

# libgomp1 backs torch's OpenMP runtime; slim images do not ship it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake every model the service can load, so a restart or a move to another
# host never re-downloads weights. These names are the defaults in main.py and
# translation.py. Changing one changes the embedding space and forces a
# re-embed of items.image_embedding / items.text_embedding.
RUN python - <<'PY'
from sentence_transformers import SentenceTransformer
from transformers import (
    AutoModelForSeq2SeqLM,
    AutoTokenizer,
    BlipForConditionalGeneration,
    BlipProcessor,
)

for name in ("clip-ViT-B-32", "BAAI/bge-small-en-v1.5"):
    SentenceTransformer(name, device="cpu")

BlipProcessor.from_pretrained("Salesforce/blip-image-captioning-base")
BlipForConditionalGeneration.from_pretrained(
    "Salesforce/blip-image-captioning-base"
)

for name in ("Helsinki-NLP/opus-mt-tl-en", "Helsinki-NLP/opus-mt-en-tl"):
    AutoTokenizer.from_pretrained(name)
    AutoModelForSeq2SeqLM.from_pretrained(name)
PY

COPY . .

EXPOSE 8000

# CLIP loads at import (main.py), so give the container time before failing.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=5 \
    CMD curl -fsS http://localhost:8000/health || exit 1

# One worker: each worker loads its own copy of the models.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]

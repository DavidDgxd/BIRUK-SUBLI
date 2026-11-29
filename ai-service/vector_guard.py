"""Refuses embeddings that pgvector cannot compare (#152).

A zero-length vector makes every pgvector cosine NaN, and NaN passes every
similarity floor in Postgres, so one such row would top every search. The
database rejects them too; this check stops them before they are sent.
"""

import math


def require_usable_vector(vector, label: str = "embedding"):
    """Returns ``vector`` unchanged, or raises ValueError if it is empty,
    non-finite or all zeros."""
    values = [float(value) for value in vector]
    if not values or not all(math.isfinite(value) for value in values):
        raise ValueError(f"{label} has no usable values.")
    if not any(values):
        raise ValueError(f"{label} has zero length and cannot be stored or searched.")
    return vector

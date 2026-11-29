"""#152: zero-length embeddings are refused before they reach the database."""

import io
import os
import sys
import types
import unittest
from unittest import mock

os.environ.setdefault("SEARCH_SYNONYMS_DISABLED", "1")

# Same model stubs as test_embed_text.py, so importing main loads no model.
sys.modules.setdefault(
    "sentence_transformers",
    types.SimpleNamespace(SentenceTransformer=lambda *args, **kwargs: None),
)
sys.modules.setdefault(
    "transformers",
    types.SimpleNamespace(
        BlipForConditionalGeneration=object,
        BlipProcessor=types.SimpleNamespace(from_pretrained=lambda *a, **k: None),
    ),
)

from fastapi.testclient import TestClient
from PIL import Image

import backfill_text_only_embeddings as text_only
import backfill_two_tower_embeddings as two_tower
import main
from vector_guard import require_usable_vector


class ZeroModel:
    def __init__(self, size):
        self.size = size

    def encode(self, payload):
        return types.SimpleNamespace(tolist=lambda: [0.0] * self.size)


class GuardTests(unittest.TestCase):
    def test_a_healthy_vector_is_returned_unchanged(self):
        vector = [0.0, 0.6, 0.8]
        self.assertIs(require_usable_vector(vector), vector)

    def test_zero_empty_and_non_finite_vectors_are_refused(self):
        for vector in ([0.0, 0.0], [], [1.0, float("nan")], [float("inf"), 0.0]):
            with self.assertRaises(ValueError, msg=vector):
                require_usable_vector(vector)

    def test_the_label_names_the_vector(self):
        with self.assertRaisesRegex(ValueError, "image embedding has zero length"):
            require_usable_vector([0.0], "image embedding")


class ServiceTests(unittest.TestCase):
    def setUp(self):
        clip = mock.patch.object(main, "model", ZeroModel(main.CLIP_EMBEDDING_DIM))
        clip.start()
        self.addCleanup(clip.stop)
        text = mock.patch.object(
            main, "load_text_model", return_value=ZeroModel(main.TEXT_EMBEDDING_DIM)
        )
        text.start()
        self.addCleanup(text.stop)
        self.client = TestClient(main.app)

    def test_text_endpoints_refuse_a_zero_vector(self):
        for path in ("/embed/text", "/embed/query", "/embed/item-text"):
            response = self.client.post(path, data={"text": "blue umbrella"})
            self.assertEqual(response.status_code, 500, path)
            self.assertIn("zero length", response.json()["detail"], path)

    def test_image_endpoint_refuses_a_zero_vector(self):
        image = io.BytesIO()
        Image.new("RGB", (4, 4), "white").save(image, format="PNG")
        response = self.client.post(
            "/embed/image", files={"file": ("photo.png", image.getvalue(), "image/png")}
        )
        self.assertEqual(response.status_code, 500)
        self.assertIn("zero length", response.json()["detail"])


class BackfillTests(unittest.TestCase):
    def test_text_only_backfill_refuses_to_normalise_zero(self):
        with self.assertRaises(ValueError):
            text_only.unit([0.0, 0.0, 0.0])
        with self.assertRaises(ValueError):
            text_only.combine([0.0, 0.0], [0.0, 1.0])

    def test_two_tower_backfill_refuses_to_normalise_zero(self):
        with self.assertRaises(ValueError):
            two_tower.unit([0.0, 0.0, 0.0])
        with self.assertRaises(ValueError):
            two_tower.combine([0.0, 0.0], None)
        self.assertAlmostEqual(float(sum(two_tower.unit([3.0, 4.0]) ** 2)), 1.0)


if __name__ == "__main__":
    unittest.main()

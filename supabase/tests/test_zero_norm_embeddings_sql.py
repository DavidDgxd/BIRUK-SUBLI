"""Checks for the #152 zero-norm embedding guards.

These tests assert on the SQL that ships: the trigger, the null-safe cosine
helper and the schema.sql mirror. The behaviour itself is exercised on real
Postgres by supabase/tests/zero_norm_embeddings.sql, which the CI `schema` job
runs in a fresh database. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = (
    ROOT / "supabase" / "migrations" / "20261129160000_reject_zero_norm_embeddings.sql"
)
TWO_TOWER_PATH = (
    ROOT / "supabase" / "migrations" / "20261130040000_issue151_reverse_match_two_tower.sql"
)
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
SEARCH_RPCS = ("match_items", "match_items_hybrid", "match_items_two_tower")


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_body(sql, name):
    start = max(
        sql.rfind(f"create or replace function public.{name}("),
        sql.rfind(f"create or replace function public.{name} ("),
    )
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)]


MIGRATION = read(MIGRATION_PATH)
TWO_TOWER = read(TWO_TOWER_PATH)
SCHEMA = read(SCHEMA_SQL)
SHIPPED = (MIGRATION, SCHEMA)


class Helper(unittest.TestCase):
    def test_similarity_is_null_unless_both_sides_have_length(self):
        for sql in SHIPPED:
            fn = last_body(sql, "cosine_similarity_or_null")
            self.assertIn(
                "when vector_norm(p_left) > 0 and vector_norm(p_right) > 0 "
                "then 1 - (p_left <=> p_right)",
                fn,
            )
            self.assertIn(
                "revoke all on function public.cosine_similarity_or_null(vector, vector) "
                "from public",
                sql,
            )


class SearchGuards(unittest.TestCase):
    def test_every_search_rpc_scores_through_the_helper(self):
        for sql in SHIPPED:
            for name in SEARCH_RPCS:
                fn = last_body(sql, name)
                self.assertIn("public.cosine_similarity_or_null(", fn, name)
                self.assertNotRegex(fn, r"1 - \(items\.\w+ <=>", name)

    def test_two_tower_guards_both_towers(self):
        for sql in SHIPPED:
            fn = last_body(sql, "match_items_two_tower")
            self.assertIn(
                "public.cosine_similarity_or_null(items.text_embedding, "
                "query_text_embedding)",
                fn,
            )
            self.assertIn(
                "public.cosine_similarity_or_null(items.image_embedding, "
                "query_image_embedding)",
                fn,
            )

    def test_masking_still_wraps_the_legacy_score(self):
        for sql in SHIPPED:
            for name in ("match_items", "match_items_hybrid"):
                self.assertRegex(
                    last_body(sql, name),
                    r"public\.mask_public_similarity\( ?public\.cosine_similarity_or_null\(",
                    name,
                )


class WriteGuards(unittest.TestCase):
    def test_trigger_rejects_zero_vectors_with_22023(self):
        # Issue #151 redefines the guard so lost_reports' new columns are
        # checked as well; the canonical schema carries that body.
        for sql in (TWO_TOWER, SCHEMA):
            fn = last_body(sql, "reject_zero_norm_embeddings")
            self.assertIn(
                "if new.embedding is not null and vector_norm(new.embedding) = 0 then", fn
            )
            self.assertIn("vector_norm(new.text_embedding) = 0", fn)
            self.assertIn("vector_norm(new.image_embedding) = 0", fn)
            self.assertIn("if tg_table_name in ('items', 'lost_reports') then", fn)
            self.assertEqual(fn.count("errcode = '22023'"), 2)

    def test_every_vector_table_has_the_trigger(self):
        # The last definition of each trigger is what ships.
        for table, columns in (
            ("items", "embedding, text_embedding, image_embedding"),
            ("lost_reports", "embedding, text_embedding, image_embedding"),
            ("found_reports", "embedding"),
        ):
            self.assertIn(
                f"create trigger {table}_reject_zero_norm_embeddings "
                f"before insert or update of {columns} on public.{table} "
                "for each row execute function public.reject_zero_norm_embeddings()",
                SCHEMA,
            )
        self.assertIn(
            "create trigger lost_reports_reject_zero_norm_embeddings "
            "before insert or update of embedding, text_embedding, image_embedding "
            "on public.lost_reports "
            "for each row execute function public.reject_zero_norm_embeddings()",
            TWO_TOWER,
        )


class Cleanup(unittest.TestCase):
    def test_existing_zero_vectors_are_cleared_before_the_triggers(self):
        first_trigger = MIGRATION.index("create trigger")
        for table, column in (
            ("items", "embedding"),
            ("items", "text_embedding"),
            ("items", "image_embedding"),
            ("found_reports", "embedding"),
        ):
            statement = (
                f"update public.{table} set {column} = null "
                f"where vector_norm({column}) = 0;"
            )
            self.assertIn(statement, MIGRATION)
            self.assertLess(MIGRATION.index(statement), first_trigger)

    def test_lost_reports_are_not_rewritten(self):
        # The column is NOT NULL; match_lost_reports already skips those rows.
        self.assertNotIn("update public.lost_reports", MIGRATION)


class SchemaMirror(unittest.TestCase):
    def test_guards_match_the_migration(self):
        self.assertEqual(
            last_body(MIGRATION, "cosine_similarity_or_null"),
            last_body(SCHEMA, "cosine_similarity_or_null"),
        )
        # Issue #151 adds lost_reports' two-tower columns to the guard.
        self.assertEqual(
            last_body(TWO_TOWER, "reject_zero_norm_embeddings"),
            last_body(SCHEMA, "reject_zero_norm_embeddings"),
        )

    def test_guards_are_defined_before_the_search_rpcs(self):
        self.assertLess(
            SCHEMA.index("create or replace function public.cosine_similarity_or_null("),
            SCHEMA.index("create or replace function public.match_items ("),
        )


if __name__ == "__main__":
    unittest.main()

"""Checks for get_item_custody_record (#158, US-34).

These tests assert on the SQL that ships: the function body, grants and the
schema.sql mirror. The behaviour itself is exercised on real Postgres by
supabase/tests/item_custody_record.sql, which the CI `schema` job runs in a
fresh database. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = ROOT / "supabase" / "migrations" / "20261129180000_us34_item_custody_record.sql"
# US-43 re-creates the function with the handler-name columns. Found by name,
# not timestamp: the timestamp is renamed at merge time (#215 review).
US43_SQL = sorted(
    (ROOT / "supabase" / "migrations").glob("*_us43_handler_names.sql")
)[0]
# US-46 re-creates the function again to add the high-value flag.
US46_SQL = sorted(
    (ROOT / "supabase" / "migrations").glob("*_us46_high_value_cash.sql")
)[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
NAME = "get_item_custody_record"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def header(sql):
    # The last definition wins, as in a fresh sequential apply.
    start = sql.rindex(f"create or replace function public.{NAME}(")
    return sql[start : sql.index("as $$", start)]


def body(sql):
    start = sql.rindex(f"create or replace function public.{NAME}(")
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)]


def statement(sql, prefix):
    start = sql.index(prefix)
    return sql[start : sql.index(";", start)]


MIGRATION = read(MIGRATION_PATH) + " " + read(US43_SQL) + " " + read(US46_SQL)
SCHEMA = read(SCHEMA_SQL)
SHIPPED = (MIGRATION, SCHEMA)


class Guard(unittest.TestCase):
    def test_definer_with_a_fixed_search_path(self):
        for sql in SHIPPED:
            signature = header(sql)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)
            self.assertIn("stable", signature)

    def test_the_office_is_resolved_on_the_server(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertIn(
                "where o.auth_user_id = auth.uid() and o.status = 'active';", fn
            )
            self.assertIn("if v_office_id is null then", fn)
            self.assertIn("if v_holder is distinct from v_office_id then", fn)
            self.assertEqual(fn.count("errcode = '42501'"), 2)

    def test_only_closed_items_have_a_record(self):
        for sql in SHIPPED:
            self.assertIn("i.status in ('paid_to_finder', 'released')", body(sql))

    def test_execute_is_authenticated_only(self):
        for sql in SHIPPED:
            revoke = statement(sql, f"revoke all on function public.{NAME}")
            self.assertIn("from public, anon", revoke)
            grant = statement(sql, f"grant execute on function public.{NAME}")
            self.assertIn("to authenticated", grant)
            self.assertNotIn("anon", grant)


class Projection(unittest.TestCase):
    def test_claimant_id_is_cut_to_four_characters(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertIn(
                "nullif(right(btrim(coalesce(i.claimant_id_ref, '')), 4), '')", fn
            )
            # Read once, inside the mask: never selected whole.
            self.assertEqual(fn.count("claimant_id_ref"), 1)

    def test_no_unrelated_private_columns_are_returned(self):
        for sql in SHIPPED:
            text = header(sql) + body(sql)
            for column in (
                "description", "storage_location", "release_notes", "finder_contact",
                "embedding", "auth_user_id, ", "cash_amount",
            ):
                self.assertNotIn(column, text, column)


class SchemaMirror(unittest.TestCase):
    def test_schema_matches_the_migration(self):
        for part in (header, body):
            self.assertEqual(part(MIGRATION), part(SCHEMA), f"{NAME} drifted")


if __name__ == "__main__":
    unittest.main()

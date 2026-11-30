"""Checks for the US-30 usage report (get_usage_report).

These tests assert on the SQL that ships: the admin-only guard, the office
each count is credited to, the Asia/Manila day boundaries and the counts-only
projection. They need no database, and the CI `schema` job runs them. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
NAME = "get_usage_report"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def definition_start(sql):
    return sql.index(f"create or replace function public.{NAME}(")


def header(sql):
    start = definition_start(sql)
    return sql[start : sql.index("as $$", start)]


def body(sql):
    start = definition_start(sql)
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


def statement(sql, prefix):
    start = sql.index(prefix)
    return sql[start : sql.index(";", start)]


def count_for(fn, office_column):
    """The scalar subquery that counts items credited to one office column."""
    marker = f"where i.{office_column} = o.id"
    start = fn.rindex("( select count(*)", 0, fn.index(marker))
    depth = 0
    for end in range(start, len(fn)):
        depth += {"(": 1, ")": -1}.get(fn[end], 0)
        if depth == 0:
            return fn[start : end + 1]
    raise AssertionError(f"unbalanced subquery for {office_column}")


MIGRATION = read(MIGRATIONS / "20261129150000_us30_usage_report.sql")
SCHEMA = read(SCHEMA_SQL)
SHIPPED = (MIGRATION, SCHEMA)
MANILA = "at time zone 'asia/manila')::date between p_start_date and p_end_date"


class Signature(unittest.TestCase):
    def test_parameters_are_unchanged_for_us29(self):
        for sql in SHIPPED:
            self.assertIn(
                "get_usage_report( p_start_date date, p_end_date date, "
                "p_office_id text default null )",
                header(sql),
            )

    def test_returns_the_four_counts_per_office(self):
        for sql in SHIPPED:
            self.assertIn(
                "returns table ( office_id text, office_name text, "
                "items_logged bigint, items_released bigint, "
                "items_paid_to_finder bigint, items_currently_held bigint )",
                header(sql),
            )
            self.assertNotIn("avg_days_held", header(sql))

    def test_definer_with_a_fixed_search_path(self):
        for sql in SHIPPED:
            signature = header(sql)
            self.assertIn("language plpgsql", signature)
            self.assertIn("stable", signature)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)

    def test_migration_drops_the_old_return_type_first(self):
        drop = "drop function if exists public.get_usage_report(date, date, text);"
        self.assertIn(drop, MIGRATION)
        self.assertLess(MIGRATION.index(drop), definition_start(MIGRATION))


class Guard(unittest.TestCase):
    def test_only_the_central_admin_may_read(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertIn(
                "coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> "
                "'central_admin'",
                fn,
            )
            self.assertIn("errcode = '42501'", fn)

    def test_role_check_runs_before_range_validation(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertIn(
                "if p_start_date is null or p_end_date is null or "
                "p_start_date > p_end_date then",
                fn,
            )
            self.assertIn("errcode = '22023'", fn)
            self.assertLess(fn.index("'42501'"), fn.index("'22023'"))
            self.assertLess(fn.index("'22023'"), fn.index("return query"))

    def test_execute_is_authenticated_only(self):
        for sql in SHIPPED:
            revoke = statement(
                sql, "revoke all on function public.get_usage_report"
            )
            self.assertIn("from public, anon", revoke)
            grant = statement(
                sql, "grant execute on function public.get_usage_report"
            )
            self.assertIn("to authenticated", grant)
            self.assertNotIn("anon", grant)


class Counts(unittest.TestCase):
    def test_logged_is_credited_to_the_intake_office(self):
        for sql in SHIPPED:
            logged = count_for(body(sql), "logging_office_id")
            self.assertIn(
                "i.date_received between p_start_date and p_end_date", logged
            )
            self.assertNotIn("status", logged)

    def test_released_is_owner_releases_by_the_releasing_office(self):
        for sql in SHIPPED:
            released = count_for(body(sql), "releasing_office_id")
            self.assertIn("i.status = 'released'", released)
            self.assertIn(f"(i.released_at {MANILA}", released)

    def test_cash_paid_to_the_finder_is_its_own_count(self):
        for sql in SHIPPED:
            fn = body(sql)
            paid = count_for(fn, "finder_payout_by")
            self.assertIn("i.status = 'paid_to_finder'", paid)
            self.assertIn(f"(i.finder_payout_at {MANILA}", paid)
            released = count_for(fn, "releasing_office_id")
            self.assertNotIn("paid_to_finder", released)

    def test_held_is_the_live_snapshot_by_the_holding_office(self):
        for sql in SHIPPED:
            held = count_for(body(sql), "holding_office_id")
            self.assertIn("i.status = 'held'", held)
            self.assertNotIn("p_start_date", held)

    def test_no_utc_date_casts_remain(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertNotIn("released_at::date", fn)
            self.assertNotIn("finder_payout_at::date", fn)

    def test_every_office_is_listed_even_with_no_activity(self):
        for sql in SHIPPED:
            fn = body(sql)
            self.assertIn("from public.offices o", fn)
            self.assertNotIn("join public.items", fn)
            self.assertIn(
                "where p_office_id is null or o.id = p_office_id "
                "order by o.name",
                fn,
            )


class Privacy(unittest.TestCase):
    """The export must carry no claimant, finder, ID or cash detail."""

    PRIVATE = (
        "claimant_",
        "finder_name",
        "finder_contact",
        "finder_payout_name",
        "finder_payout_id",
        "receipt",
        "amount",
        "release_notes",
        "storage_location",
        "description",
        "embedding",
        "auth_user_id",
    )

    def test_no_private_column_is_read_or_returned(self):
        for sql in SHIPPED:
            text = header(sql) + body(sql)
            for column in self.PRIVATE:
                self.assertNotIn(column, text, column)


class SchemaMirror(unittest.TestCase):
    def test_ai_service_schema_matches_the_migration(self):
        for part in (header, body):
            self.assertEqual(
                part(MIGRATION),
                part(SCHEMA),
                f"{NAME} drifted between the migration and schema.sql",
            )

    def test_schema_defines_the_report_once(self):
        self.assertEqual(
            SCHEMA.count(f"create or replace function public.{NAME}("), 1
        )


if __name__ == "__main__":
    unittest.main()

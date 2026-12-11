"""Checks for the US-39 terms-version guarantees.

The migration adds the accepted version to items and the intake RPC, and the
AI service schema mirrors it. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
MIGRATION_FILE = "20261210170000_staff_terms_acceptance.sql"
HANDLER_NAMES_FILE = "20261210160000_us43_handler_names.sql"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def definition_start(sql, name):
    return sql.index(f"create or replace function public.{name}")


def header(sql, name):
    start = definition_start(sql, name)
    return sql[start : sql.index("as $$", start)]


def body(sql, name):
    start = definition_start(sql, name)
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


def last_definition_start(sql, name):
    return sql.rindex(f"create or replace function public.{name}")


def last_header(sql, name):
    start = last_definition_start(sql, name)
    return sql[start : sql.index("as $$", start)]


def last_body(sql, name):
    start = last_definition_start(sql, name)
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


MIGRATION = read(MIGRATIONS / MIGRATION_FILE)
SCHEMA = read(SCHEMA_SQL)
SHIPPED = (MIGRATION, SCHEMA)
INTAKE = "submit_staff_custody"


class MigrationOrder(unittest.TestCase):
    def test_runs_after_the_contact_and_cash_search_migrations(self):
        stamp = int(MIGRATION_FILE.split("_", 1)[0])
        self.assertGreater(stamp, 20261210150000)

    def test_sorts_after_the_handler_names_migration(self):
        # US-43 (20261210160000) replaces submit_staff_custody, so the terms
        # migration must run last and fold both changes into one signature.
        self.assertTrue((MIGRATIONS / HANDLER_NAMES_FILE).exists())
        shipped = sorted(path.name for path in MIGRATIONS.glob("*.sql"))
        self.assertLess(
            shipped.index(HANDLER_NAMES_FILE),
            shipped.index(MIGRATION_FILE),
        )


class ItemsColumns(unittest.TestCase):
    def test_migration_adds_both_columns(self):
        self.assertIn(
            "add column if not exists terms_version text", MIGRATION
        )
        self.assertIn(
            "add column if not exists terms_acknowledged_at timestamptz",
            MIGRATION,
        )

    def test_schema_carries_both_columns(self):
        self.assertIn(
            "terms_version text, terms_acknowledged_at timestamptz",
            SCHEMA,
        )

    def test_the_pair_is_constrained_together(self):
        self.assertIn(
            "add constraint items_terms_acknowledged_together "
            "check ((terms_version is null) = (terms_acknowledged_at is null))",
            MIGRATION,
        )
        self.assertIn(
            "terms_version text, terms_acknowledged_at timestamptz, "
            "constraint items_terms_acknowledged_together "
            "check ((terms_version is null) = (terms_acknowledged_at is null))",
            SCHEMA,
        )


class IntakeRpc(unittest.TestCase):
    def test_the_new_parameters_are_optional_for_the_rollout(self):
        for sql in SHIPPED:
            signature = header(sql, INTAKE)
            self.assertIn("p_received_by_name text default null", signature)
            self.assertIn("p_terms_version text default null", signature)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)

    def test_the_old_signatures_are_dropped_first(self):
        self.assertIn(
            "drop function if exists public.submit_staff_custody( "
            "text, text, text, text, text, text, vector, date, numeric, "
            "text, text, uuid, text, vector, vector )",
            MIGRATION,
        )
        self.assertIn(
            "drop function if exists public.submit_staff_custody( "
            "text, text, text, text, text, text, vector, date, numeric, "
            "text, text, uuid, text, vector, vector, text )",
            MIGRATION,
        )

    def test_the_contact_format_guard_survives(self):
        guard = (
            "if p_finder_contact is not null and "
            "btrim(p_finder_contact) <> '' and "
            "not public.is_valid_contact(p_finder_contact) then"
        )
        date_check = "p_date_received > (now() at time zone 'asia/manila')::date"
        for sql in SHIPPED:
            fn = body(sql, INTAKE)
            self.assertIn(guard, fn)
            self.assertIn("using errcode = '22023'", fn)
            self.assertLess(fn.index(date_check), fn.index(guard))

    def test_the_handler_name_is_validated_and_written(self):
        for sql in SHIPPED:
            fn = body(sql, INTAKE)
            self.assertIn(
                "v_received_by_name text := "
                "btrim(coalesce(p_received_by_name, ''))",
                fn,
            )
            self.assertIn(
                "if v_received_by_name = '' then", fn
            )
            self.assertIn(
                "char_length(v_received_by_name) > 80", fn
            )

    def test_the_version_and_time_are_written_with_the_item(self):
        for sql in SHIPPED:
            fn = body(sql, INTAKE)
            self.assertIn(
                "v_terms_version text := "
                "nullif(btrim(coalesce(p_terms_version, '')), '')",
                fn,
            )
            self.assertIn(
                "ai_caption, received_by_name, terms_version, "
                "terms_acknowledged_at",
                fn,
            )
            self.assertIn(
                "case when v_terms_version is null then null else now() end",
                fn,
            )

    def test_execute_keeps_the_dev_anon_grant(self):
        for sql in SHIPPED:
            self.assertIn(
                "revoke all on function public.submit_staff_custody( "
                "text, text, text, text, text, text, vector, date, numeric, "
                "text, text, uuid, text, vector, vector, text, text ) "
                "from public",
                sql,
            )
            self.assertIn(
                "grant execute on function public.submit_staff_custody( "
                "text, text, text, text, text, text, vector, date, numeric, "
                "text, text, uuid, text, vector, vector, text, text ) "
                "to anon, authenticated",
                sql,
            )


class SchemaMirror(unittest.TestCase):
    def test_the_intake_rpc_matches_the_migration(self):
        # A later migration may supersede the intake RPC (e.g. #213 changes
        # its category default); the schema must match the latest shipped
        # definition, not necessarily this migration's original body.
        shipped = "\n".join(
            read(path) for path in sorted(MIGRATIONS.glob("*.sql"))
        )
        for part in (last_header, last_body):
            self.assertEqual(
                part(shipped, INTAKE),
                part(SCHEMA, INTAKE),
                f"{INTAKE} drifted between the migrations and schema.sql",
            )


if __name__ == "__main__":
    unittest.main()

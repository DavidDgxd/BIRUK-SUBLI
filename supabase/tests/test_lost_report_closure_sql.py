"""Checks for the lost-report closure guarantees.

These tests assert on the SQL that ships: the privilege model, the staff-only
closure contract, and the non-open preservation rules cannot be weakened
without failing here. They need no database, and the CI `schema` job runs them.
Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLOSE_KEY_SQL = ROOT / "supabase" / "migrations" / "20261115120000_lost_report_close_key.sql"
STAFF_SQL = ROOT / "supabase" / "migrations" / "20261115120100_lost_report_staff_closure.sql"
FLOOR_SQL = ROOT / "supabase" / "migrations" / "20261127051448_reverse_match_floor_closed_guard.sql"
# Issue #151 replaces the single raw-cosine floor with per-modality scoring.
TWO_TOWER_SQL = (
    ROOT / "supabase" / "migrations" / "20261130040000_issue151_reverse_match_two_tower.sql"
)
# Issue #193 retires the public self-close path: drops the close RPC and column
# and returns only ref_code from submission.
RETIRE_SQL = (
    ROOT / "supabase" / "migrations" / "20261204120000_issue193_retire_public_close.sql"
)
# Issue #231 adds the contact-format guard to submit_lost_report. Found by
# name, not timestamp: the timestamp is renamed at merge time (#215 review).
CONTACT_SQL = sorted(
    (ROOT / "supabase" / "migrations").glob("*_issue231_contact_format.sql")
)[0]
# Issue 188 adds an optional time_lost column, submission parameter and staff
# lookup column. It runs after the contact migration and supersedes its
# submit_lost_report and staff_lookup_lost_report. Found by name, not timestamp:
# the version is renamed when it would collide with a migration merged first.
TIME_LOST_SQL = sorted(
    (ROOT / "supabase" / "migrations").glob("*_issue188_optional_time_lost.sql")
)[0]
# US-34 adds 'paid_to_finder' to the same custody exclusion list.
US34_SEARCH_SQL = (
    ROOT / "supabase" / "migrations" / "20261129140000_us34_exclude_payout_from_search.sql"
)
# US-44 adds the citywide open queue and the staff close reason.
US44_SQL = (
    ROOT / "supabase" / "migrations" / "20261210090000_us44_open_lost_reports.sql"
)
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def header(sql, name):
    start = sql.index(f"function public.{name}")
    return sql[start : sql.index("as $$", start)]


def body(sql, name):
    start = sql.index(f"function public.{name}")
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


DEFINITION = re.compile(r"create (?:or replace )?function public\.(\w+)")


def last_body(sql, name):
    # A function re-created by a later migration ships with its last body, so
    # the mirror must read the last definition. Grant and revoke lines also name
    # the function, so match the definition form only.
    starts = [m.end() for m in DEFINITION.finditer(sql) if m.group(1) == name]
    start = starts[-1]
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


MIGRATION_CLOSE_KEY = read(CLOSE_KEY_SQL)
MIGRATION_STAFF = read(STAFF_SQL)
MIGRATION_FLOOR = read(FLOOR_SQL)
MIGRATION_RETIRE = read(RETIRE_SQL)
MIGRATION_US44 = read(US44_SQL)
MIGRATION_CONTACT = read(CONTACT_SQL)
MIGRATION_TIME_LOST = read(TIME_LOST_SQL)
SCHEMA = read(SCHEMA_SQL)
FUNCTIONS = (
    "submit_lost_report",
    "staff_lookup_lost_report",
    "staff_list_open_lost_reports",
    "staff_close_lost_report",
    "match_lost_reports",
)


class PublicCloseRetired(unittest.TestCase):
    """Issue #193: no public endpoint accepts a close key, and none is stored."""

    def test_public_close_rpc_is_dropped_and_not_recreated(self):
        # The retirement migration drops the RPC; no later definition may bring
        # it back, and schema.sql (a fresh install) must not create it either.
        self.assertIn(
            "drop function if exists public.close_lost_report_by_key(text, text)",
            MIGRATION_RETIRE,
        )
        for sql in (MIGRATION_RETIRE, SCHEMA):
            self.assertNotIn("create or replace function public.close_lost_report_by_key", sql)

    def test_close_key_column_and_index_are_dropped(self):
        self.assertIn(
            "alter table public.lost_reports drop column if exists close_key",
            MIGRATION_RETIRE,
        )
        for sql in (MIGRATION_RETIRE, SCHEMA):
            self.assertNotIn("lost_reports_close_key_idx", sql)

    def test_schema_lost_reports_table_has_no_close_key(self):
        # A fresh install from schema.sql must not create the column at all,
        # not just skip its index.
        start = SCHEMA.index("create table if not exists public.lost_reports (")
        table = SCHEMA[start : SCHEMA.index(");", start)]
        self.assertIn("ref_code text", table)
        self.assertNotIn("close_key", table)

    def test_submission_returns_only_the_ref_code(self):
        for sql in (MIGRATION_RETIRE, SCHEMA):
            signature = header(sql, "submit_lost_report")
            fn = body(sql, "submit_lost_report")
            self.assertIn("returns table (ref_code text)", signature)
            self.assertNotIn("close_key", signature)
            self.assertNotIn("close_key", fn)

    def test_closure_is_staff_only_but_history_is_preserved(self):
        # 'self' is no longer reachable (the keyed close RPC is dropped), but the
        # check keeps it so pre-#193 rows keep their original attribution rather
        # than being rewritten to 'staff'.
        for sql in (MIGRATION_RETIRE, SCHEMA):
            self.assertIn(
                "closed_by is null or closed_by in ('self', 'staff')", sql
            )
        # No data rewrite of historical audit rows.
        self.assertNotIn("set closed_by = 'staff'", MIGRATION_RETIRE)

    def test_submission_signature_and_grants_are_unchanged(self):
        args = "text, text, date, text, text, vector, vector, vector"
        self.assertIn(
            f"revoke all on function public.submit_lost_report( {args} ) from public",
            MIGRATION_RETIRE,
        )
        self.assertIn(
            f"grant execute on function public.submit_lost_report( {args} ) "
            "to anon, authenticated",
            MIGRATION_RETIRE,
        )


class OptionalTimeLost(unittest.TestCase):
    """Issue 188: the time is optional and never required at write or read."""

    def test_column_is_nullable_time(self):
        self.assertIn(
            "alter table public.lost_reports add column if not exists time_lost time",
            MIGRATION_TIME_LOST,
        )
        # The schema mirror declares the column with no NOT NULL / DEFAULT that
        # would turn an omitted time into a value.
        self.assertIn("time_lost time,", SCHEMA)
        self.assertNotRegex(SCHEMA, r"time_lost time not null")

    def test_submission_accepts_a_nullable_trailing_time_argument(self):
        for sql in (MIGRATION_TIME_LOST, SCHEMA):
            signature = header(sql, "submit_lost_report")
            fn = body(sql, "submit_lost_report")
            self.assertIn("p_time_lost time default null", signature)
            # A trailing defaulted argument keeps older clients working without
            # a time, and the schema still returns only the ref_code.
            self.assertIn("returns table (ref_code text)", signature)
            self.assertIn("p_time_lost,", fn)
            self.assertIn("date_lost, time_lost,", fn)

    def test_submission_grants_name_the_new_signature(self):
        args = "text, text, date, text, text, vector, vector, vector, time"
        for sql in (MIGRATION_TIME_LOST, SCHEMA):
            self.assertIn(
                f"revoke all on function public.submit_lost_report( {args} ) "
                "from public",
                sql,
            )
            self.assertIn(
                f"grant execute on function public.submit_lost_report( {args} ) "
                "to anon, authenticated",
                sql,
            )

    def test_staff_lookup_returns_the_time_and_is_recreated(self):
        self.assertIn(
            "drop function if exists public.staff_lookup_lost_report(text)",
            MIGRATION_TIME_LOST,
        )
        for sql in (MIGRATION_TIME_LOST, SCHEMA):
            signature = header(sql, "staff_lookup_lost_report")
            fn = body(sql, "staff_lookup_lost_report")
            self.assertIn("time_lost time,", signature)
            self.assertIn("lr.time_lost,", fn)
            # The rest of the counter contract is untouched.
            self.assertIn("o.status = 'active'", fn)


class CloseStatusTests(unittest.TestCase):
    def test_closure_status_values_are_constrained(self):
        for sql in (MIGRATION_CLOSE_KEY, SCHEMA):
            self.assertIn(
                "status in ('open', 'resolved', 'closed_by_user', 'closed')", sql
            )


class ReadPrivileges(unittest.TestCase):
    """contact_info must not be reachable through PostgREST."""

    def test_no_anon_or_authenticated_select_on_lost_reports(self):
        for sql in (MIGRATION_CLOSE_KEY, SCHEMA):
            for role in ("anon", "authenticated", "public"):
                self.assertIn(
                    f"revoke select on public.lost_reports from {role}", sql
                )
                self.assertNotIn(
                    f"grant select on public.lost_reports to {role}", sql
                )
            self.assertIn(
                "grant select on public.lost_reports to service_role", sql
            )


class StaffCloseRpc(unittest.TestCase):
    def test_staff_calls_require_an_active_office_or_admin(self):
        for sql in (MIGRATION_STAFF, SCHEMA):
            for name in ("staff_lookup_lost_report", "staff_close_lost_report"):
                fn = body(sql, name)
                self.assertIn("errcode = '42501'", fn)
                self.assertIn("o.auth_user_id = auth.uid()", fn)
                self.assertIn("o.status = 'active'", fn)

    def test_lookup_never_projects_pii_or_a_secret(self):
        for sql in (MIGRATION_STAFF, SCHEMA):
            signature = header(sql, "staff_lookup_lost_report")
            fn = body(sql, "staff_lookup_lost_report")
            for leaked in ("contact_info", "created_at"):
                self.assertNotIn(leaked, signature)
                self.assertNotIn(leaked, fn)

    def test_staff_close_requires_a_ref_and_preserves_non_open_rows(self):
        for sql in (MIGRATION_STAFF, SCHEMA):
            fn = body(sql, "staff_close_lost_report")
            self.assertIn("errcode = '22023'", fn)
            self.assertIn(
                "if v_status <> 'open' then return query select v_ref_code, "
                "v_status, v_closed_at",
                fn,
            )
            self.assertIn("where lost_reports.id = v_id and lost_reports.status = 'open'", fn)
            self.assertIn("closed_by = 'staff'", fn)
            self.assertNotIn("close_key", fn)


class MatchingExclusion(unittest.TestCase):
    def test_closed_reports_are_never_candidates(self):
        for sql in (MIGRATION_STAFF, MIGRATION_FLOOR, read(TWO_TOWER_SQL), SCHEMA):
            fn = body(sql, "match_lost_reports")
            self.assertIn("lr.status = 'open'", fn)
            self.assertIn("lr.closed_at is null", fn)

    def test_two_tower_scoring_keeps_the_custody_guard_and_floors(self):
        for sql in (read(TWO_TOWER_SQL), SCHEMA):
            signature = header(sql, "match_lost_reports")
            fn = body(sql, "match_lost_reports")
            self.assertIn("security definer", signature)
            self.assertIn("item_id uuid", signature)
            self.assertIn("match_threshold float default null", signature)
            # The terminal list may grow (US-34 adds 'paid_to_finder'), but the
            # release exclusion itself must stay stated, not dropped.
            self.assertIn("items.status not in (", fn)
            self.assertIn("'released'", fn)
            self.assertIn("'disposed'", fn)
            self.assertIn("from public.items", fn)
            # Issue #151: each modality clears the search side's calibrated
            # floor instead of one raw-cosine floor on the legacy vector.
            self.assertIn(
                "public.cosine_similarity_or_null( items.text_embedding, lr.text_embedding )",
                fn,
            )
            self.assertIn(
                "public.cosine_similarity_or_null( items.image_embedding, lr.image_embedding )",
                fn,
            )
            self.assertIn(
                "where (text_similarity >= 0.75 or image_similarity >= 0.82)",
                fn,
            )
            self.assertNotIn("greatest(coalesce(match_threshold, 0.68", fn)

    def test_degenerate_embeddings_never_flag(self):
        # A zero-norm vector has no cosine. Routing every comparison through the
        # null-returning helper is what keeps probed or degenerate rows from
        # passing a floor (replacing the old self-distance check).
        for sql in (read(TWO_TOWER_SQL), SCHEMA):
            fn = body(sql, "match_lost_reports")
            self.assertGreaterEqual(
                fn.count("public.cosine_similarity_or_null("), 2
            )
            self.assertNotIn("items.embedding <=> items.embedding", fn)
            self.assertNotIn("lr.embedding <=> lr.embedding", fn)


class OpenLostReportQueue(unittest.TestCase):
    """US-44: the counter queue is citywide and PII-free."""

    def test_queue_projects_neither_contact_details_nor_the_secret(self):
        for sql in (MIGRATION_US44, SCHEMA):
            signature = header(sql, "staff_list_open_lost_reports")
            fn = last_body(sql, "staff_list_open_lost_reports")
            for leaked in ("contact_info", "close_key"):
                self.assertNotIn(leaked, signature)
                self.assertNotIn(leaked, fn)

    def test_queue_lists_only_open_reports_newest_first(self):
        for sql in (MIGRATION_US44, SCHEMA):
            fn = last_body(sql, "staff_list_open_lost_reports")
            self.assertIn("where lr.status = 'open'", fn)
            self.assertIn("lr.closed_at is null", fn)
            self.assertIn("order by lr.created_at desc", fn)

    def test_queue_requires_active_counter_staff(self):
        for sql in (MIGRATION_US44, SCHEMA):
            fn = last_body(sql, "staff_list_open_lost_reports")
            self.assertIn("errcode = '42501'", fn)
            self.assertIn("o.auth_user_id = auth.uid()", fn)
            self.assertIn("o.status = 'active'", fn)
            self.assertIn("auth.jwt() -> 'app_metadata' ->> 'role'", fn)
            self.assertIn(
                "grant execute on function public.staff_list_open_lost_reports() "
                "to authenticated",
                sql,
            )
            self.assertIn(
                "revoke all on function public.staff_list_open_lost_reports() "
                "from public, anon",
                sql,
            )


class StaffCloseReason(unittest.TestCase):
    """US-44: every staff closure records why the report was closed."""

    def test_reason_and_note_columns_are_constrained(self):
        for sql in (MIGRATION_US44, SCHEMA):
            self.assertIn("close_reason", sql)
            self.assertIn("('claimed', 'invalid', 'duplicate', 'other')", sql)
            self.assertIn("between 1 and 280", sql)
        self.assertIn(
            "add constraint lost_reports_close_reason_check", MIGRATION_US44
        )
        self.assertIn(
            "add constraint lost_reports_close_note_check", MIGRATION_US44
        )

    def test_old_one_argument_signature_is_dropped(self):
        self.assertIn(
            "drop function if exists public.staff_close_lost_report(text);",
            MIGRATION_US44,
        )

    def test_reason_is_required_and_other_needs_a_note(self):
        for sql in (MIGRATION_US44, SCHEMA):
            signature = header(sql, "staff_close_lost_report")
            fn = last_body(sql, "staff_close_lost_report")
            self.assertIn("p_reason", signature)
            self.assertIn(
                "v_reason not in ('claimed', 'invalid', 'duplicate', 'other')",
                fn,
            )
            self.assertIn("v_reason = 'other' and v_note is null", fn)
            self.assertIn("errcode = '22023'", fn)
            self.assertIn("char_length(v_note) > 280", fn)

    def test_closure_saves_the_reason_and_keeps_non_open_rows(self):
        for sql in (MIGRATION_US44, SCHEMA):
            fn = last_body(sql, "staff_close_lost_report")
            self.assertIn("close_reason = v_reason", fn)
            self.assertIn("close_note = v_note", fn)
            self.assertIn("closed_by = 'staff'", fn)
            self.assertIn(
                "if v_status <> 'open' then return query select v_ref_code, "
                "v_status, v_closed_at",
                fn,
            )
            self.assertIn(
                "where lost_reports.id = v_id and lost_reports.status = 'open'", fn
            )
            self.assertNotIn("close_key", fn)


class SchemaMirror(unittest.TestCase):
    def test_ai_service_schema_matches_the_migrations(self):
        # The contact-format migration runs last so its submit_lost_report
        # wins, exactly as a fresh sequential apply would.
        migrations = (
            MIGRATION_CLOSE_KEY
            + " "
            + MIGRATION_STAFF
            + " "
            + MIGRATION_FLOOR
            + " "
            + read(US34_SEARCH_SQL)
            + " "
            + read(TWO_TOWER_SQL)
            + " "
            + MIGRATION_RETIRE
            + " "
            + MIGRATION_US44
            + " "
            + MIGRATION_CONTACT
            + " "
            + MIGRATION_TIME_LOST
        )
        for name in FUNCTIONS:
            self.assertEqual(
                last_body(migrations, name),
                last_body(SCHEMA, name),
                f"{name} drifted between the migrations and schema.sql",
            )


if __name__ == "__main__":
    unittest.main()

"""Checks for the US-34 finder cash reward guarantees.

The schema job has no application against which to execute these RPCs, so the
suite asserts on the SQL that ships: the payout record, the validation and
office checks, the Art. 720 owner-claim path, and the read paths that must drop
a paid-out item. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
PAYOUT_SQL = MIGRATIONS / "20261129120000_us34_release_cash_reward.sql"
CLAIM_SQL = MIGRATIONS / "20261129130000_us34_owner_claim_art720.sql"
SEARCH_SQL = MIGRATIONS / "20261129140000_us34_exclude_payout_from_search.sql"
# Issue #151 replaces the legacy raw-cosine reverse-match body.
TWO_TOWER_SQL = MIGRATIONS / "20261130040000_issue151_reverse_match_two_tower.sql"
REMINDERS_SQL = MIGRATIONS / "20261127180000_us28_cash_reminders.sql"
# US-43 re-creates the payout RPC with the paid-out-by handler name. Found by
# name, not timestamp: the timestamp is renamed at merge time (#215 review).
US43_SQL = sorted(MIGRATIONS.glob("*_us43_handler_names.sql"))[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"

DEFINITION = re.compile(r"create (?:or replace )?function public\.(\w+)")


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_body(sql, name):
    """The last definition of a function, as shipped after all migrations."""
    starts = [m.end() for m in DEFINITION.finditer(sql) if m.group(1) == name]
    start = starts[-1]
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


def last_header(sql, name):
    starts = [m.end() for m in DEFINITION.finditer(sql) if m.group(1) == name]
    start = starts[-1]
    return sql[start : sql.index("as $$", start)]


PAYOUT = read(PAYOUT_SQL) + " " + read(US43_SQL)
CLAIM = read(CLAIM_SQL)
SEARCH = read(SEARCH_SQL)
TWO_TOWER = read(TWO_TOWER_SQL)
SCHEMA = read(SCHEMA_SQL)


class PayoutRecord(unittest.TestCase):
    def test_paid_to_finder_is_its_own_status(self):
        for sql in (PAYOUT, SCHEMA):
            self.assertIn(
                "status in ('held', 'released', 'paid_to_finder', 'transferred', 'disposed')",
                sql,
            )

    def test_only_four_digit_id_suffix_can_be_stored(self):
        for sql in (PAYOUT, SCHEMA):
            self.assertIn(
                "check (finder_payout_id_last4 ~ '^[0-9]{4}$')", sql
            )
            self.assertNotIn("finder_payout_id_number", sql)

    def test_payout_and_art_720_columns_exist(self):
        for column in (
            "finder_payout_name",
            "finder_payout_id_type",
            "finder_payout_id_last4",
            "finder_payout_receipt_no",
            "finder_payout_amount",
            "finder_payout_by",
            "finder_payout_at",
            "pending_payout_cancelled_at",
            "pending_payout_cancelled_by",
            "pending_payout_cancel_reason",
            "one_tenth_reward_amount",
            "one_tenth_reward_receipt_no",
        ):
            self.assertIn(column, PAYOUT)
            self.assertIn(column, SCHEMA)

    def test_anon_has_no_direct_items_access(self):
        for sql in (PAYOUT, SCHEMA):
            # One form in both files: everything from anon, in one statement.
            self.assertIn("revoke all on table public.items from anon;", sql)
            self.assertNotIn("revoke select on public.items from anon;", sql)
            self.assertIn("public.items from public;", sql)
            self.assertTrue(
                "grant select on public.items to authenticated;" in sql
                or "grant select on table public.items to authenticated;" in sql
            )
            self.assertNotRegex(
                sql, r"grant [a-z, ]* on (table )?public\.items to anon"
            )


class ReleaseCashRewardToFinder(unittest.TestCase):
    def assert_definition(self, sql):
        header = last_header(sql, "release_cash_reward_to_finder")
        body = last_body(sql, "release_cash_reward_to_finder")

        # SECURITY DEFINER with a pinned search_path, staff-only.
        self.assertIn("security definer", header)
        self.assertIn("set search_path = public, pg_temp", header)
        self.assertIn(
            "revoke all on function public.release_cash_reward_to_finder(uuid, text, text, text, text, text) from public, anon;",
            sql,
        )
        self.assertIn(
            "grant execute on function public.release_cash_reward_to_finder(uuid, text, text, text, text, text) to authenticated;",
            sql,
        )

        # The custody row is locked before the decision.
        self.assertIn("for update", body)

        # Holding-office check and the 42501 refusal.
        self.assertIn("v_holding_office_id is distinct from v_office_id", body)
        self.assertIn("errcode = '42501'", body)

        # Field validation names each missing value.
        self.assertIn("a finder name is required.", body)
        self.assertIn("an id type is required.", body)
        self.assertIn("the last 4 digits of the finder''s id are required.", body)
        self.assertIn("a payout receipt number is required.", body)

    def test_migration_and_schema_definitions(self):
        self.assert_definition(PAYOUT)
        self.assert_definition(SCHEMA)

    def test_migration_matches_schema_body(self):
        self.assertEqual(
            last_body(PAYOUT, "release_cash_reward_to_finder"),
            last_body(SCHEMA, "release_cash_reward_to_finder"),
        )

    def test_rejects_full_or_non_four_digit_id(self):
        for sql in (PAYOUT, SCHEMA):
            body = last_body(sql, "release_cash_reward_to_finder")
            self.assertIn("if v_id_last4 !~ '^[0-9]{4}$' then", body)
            self.assertIn(
                "enter only the last 4 digits of the id number.", body
            )

    def test_refuses_terminal_and_non_cash_rows(self):
        for sql in (PAYOUT, SCHEMA):
            body = last_body(sql, "release_cash_reward_to_finder")
            self.assertIn("if v_status = 'paid_to_finder' then", body)
            self.assertIn("if v_status <> 'held' then", body)
            self.assertIn("v_is_cash is not true", body)

    def test_refuses_before_the_six_month_reward_date(self):
        for sql in (PAYOUT, SCHEMA):
            body = last_body(sql, "release_cash_reward_to_finder")
            self.assertIn("(now() at time zone 'asia/manila')::date", body)
            self.assertIn(
                "if v_reward_date is null or v_reward_date > v_today then",
                body,
            )

    def test_records_full_amount_and_payout_audit(self):
        for sql in (PAYOUT, SCHEMA):
            body = last_body(sql, "release_cash_reward_to_finder")
            self.assertIn("status = 'paid_to_finder'", body)
            # Art. 719: the whole amount, no share or deduction.
            self.assertIn("finder_payout_amount = v_cash_amount", body)
            self.assertIn("finder_payout_by = v_office_id", body)
            self.assertIn("finder_payout_at = timezone('utc'::text, now())", body)
            self.assertNotIn("* 0.9", body)
            self.assertNotIn("* 0.10", body)


class OwnerClaimArt720(unittest.TestCase):
    DROP = (
        "drop function if exists public.release_item_at_counter"
        "(uuid, text, text, text, text);"
    )

    def test_old_five_argument_overload_is_dropped(self):
        for sql, path in ((CLAIM, "migration"), (SCHEMA, "schema.sql")):
            self.assertIn(self.DROP, sql, path)
            # The drop has to precede the seven-argument create, or PostgREST
            # sees two overloads with the same named arguments and refuses.
            drop_at = sql.index(self.DROP)
            creates = [
                m.start()
                for m in DEFINITION.finditer(sql)
                if m.group(1) == "release_item_at_counter"
            ]
            self.assertLess(drop_at, creates[-1], path)

    def test_new_parameters_are_optional(self):
        header = last_header(SCHEMA, "release_item_at_counter")
        self.assertIn("p_cancel_reason text default null", header)
        self.assertIn("p_one_tenth_reward_receipt_no text default null", header)

    def test_paid_out_item_cannot_be_released_to_owner(self):
        for sql in (CLAIM, SCHEMA):
            body = last_body(sql, "release_item_at_counter")
            self.assertIn("if v_status = 'paid_to_finder' then", body)
            self.assertIn("it cannot be released to the owner.", body)

    def test_past_due_cash_requires_art_720_fields(self):
        for sql in (CLAIM, SCHEMA):
            body = last_body(sql, "release_item_at_counter")
            self.assertIn("v_reward_date <= v_today", body)
            self.assertIn(
                "a reason for cancelling the pending finder payout is required.",
                body,
            )
            self.assertIn(
                "a receipt number for the 1/10th finder reward is required.",
                body,
            )

    def test_records_cancellation_and_one_tenth_reward(self):
        for sql in (CLAIM, SCHEMA):
            body = last_body(sql, "release_item_at_counter")
            self.assertIn("pending_payout_cancelled_at = case", body)
            self.assertIn("pending_payout_cancelled_by = case", body)
            self.assertIn("pending_payout_cancel_reason = case", body)
            self.assertIn("round(v_cash_amount * 0.10, 2)", body)
            self.assertIn("one_tenth_reward_receipt_no = case", body)
            self.assertIn("status = 'released'", body)

    def test_ordinary_releases_stay_unchanged(self):
        for sql in (CLAIM, SCHEMA):
            body = last_body(sql, "release_item_at_counter")
            self.assertIn("a claimant name is required.", body)
            self.assertIn("an id reference is required.", body)
            self.assertIn("status = 'released'", body)


class ReadPathsExcludePayout(unittest.TestCase):
    TERMINAL = "status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')"

    def test_every_public_search_rpc_excludes_paid_out_items(self):
        for sql in (SEARCH, SCHEMA):
            for name in (
                "match_items",
                "match_items_hybrid",
                "match_items_two_tower",
            ):
                body = last_body(sql, name)
                self.assertIn(self.TERMINAL, body, name)

    def test_public_detail_rpc_excludes_paid_out_items(self):
        for sql in (SEARCH, SCHEMA):
            body = last_body(sql, "get_item_public")
            self.assertIn(self.TERMINAL, body)

    def test_reverse_match_excludes_paid_out_items(self):
        for sql in (TWO_TOWER, SCHEMA):
            header = last_header(sql, "match_lost_reports")
            body = last_body(sql, "match_lost_reports")
            self.assertIn("security definer", header)
            self.assertIn("set search_path = public, pg_temp", header)
            self.assertIn(self.TERMINAL, body)
            # The custody guard and closed-report filter stay. Issue #151 moved
            # scoring to the two-tower floors.
            self.assertIn("and lr.closed_at is null", body)
            self.assertIn(
                "where (text_similarity >= 0.75 or image_similarity >= 0.82)",
                body,
            )

    def test_reverse_match_migration_matches_schema_body(self):
        self.assertEqual(
            last_body(TWO_TOWER, "match_lost_reports"),
            last_body(SCHEMA, "match_lost_reports"),
        )

    def test_public_browse_only_lists_held_items(self):
        browse = last_body(SCHEMA, "list_public_items")
        self.assertIn("where items.status = 'held'", browse)

    def test_held_list_only_lists_held_items(self):
        held = (ROOT / "web" / "src" / "lib" / "staffItems.js").read_text(
            encoding="utf-8"
        )
        self.assertIn(".eq('status', 'held')", held)

    def test_six_month_reminders_skip_paid_out_items(self):
        reminders = read(REMINDERS_SQL)
        self.assertIn("i.status = 'held'", reminders)
        # Past-due cash stays visible until payout or owner claim.
        self.assertIn("i.reward_date <= campus.today + 14", reminders)


if __name__ == "__main__":
    unittest.main()

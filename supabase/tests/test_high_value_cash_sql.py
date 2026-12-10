"""Checks for the US-46 high-value cash flag (#236).

The flag is a stored generated column, new cash intake must carry a positive
amount, releasing high-value cash to an owner needs the acknowledgment, and the
holding office can correct a legacy null amount. The flag stays on staff-only
read paths; the public search and item-detail RPCs never select it.

Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Found by name, not timestamp: the timestamp is renamed at merge time.
MATCHES = sorted(
    (ROOT / "supabase" / "migrations").glob("*_us46_high_value_cash.sql")
)
assert len(MATCHES) == 1, f"expected one us46_high_value_cash migration, found {MATCHES}"
MIGRATION_SQL = MATCHES[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"


def read(path):
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql, name):
    starts = [
        m.start()
        for m in re.finditer(rf"create or replace function public\.{name}\s*\(", sql)
    ]
    start = starts[-1]
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class FlagAndConstraintTests(unittest.TestCase):
    def test_flag_is_a_stored_generated_column(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            sql = read(path)
            self.assertIn("is_high_value_cash boolean generated always as", sql)
            self.assertIn("category = 'cash'", sql)
            self.assertIn("cash_amount >= 1000", sql)
            self.assertIn(") stored", sql)

    def test_legacy_amounts_stay_valid(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            sql = read(path)
            self.assertIn(
                "not is_cash or cash_amount is null or cash_amount > 0", sql
            )
        # The migration validates only new writes so pre-US-46 rows survive.
        self.assertIn("not valid", read(MIGRATION_SQL))


class IntakeTests(unittest.TestCase):
    def test_new_cash_needs_a_positive_amount(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "submit_staff_custody")
            self.assertIn("p_cash_amount is null or p_cash_amount <= 0", fn)
            self.assertIn(
                "a cash amount greater than zero is required.", fn
            )
            self.assertIn("v_amount := round(p_cash_amount, 2)", fn)


class ReleaseTests(unittest.TestCase):
    def test_acknowledgment_is_the_final_defaulted_parameter(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "release_item_at_counter")
            self.assertIn("p_high_value_acknowledged boolean default false", fn)

    def test_high_value_cash_requires_the_acknowledgment(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "release_item_at_counter")
            self.assertIn("v_is_high_value", fn)
            self.assertIn(
                "confirm the claimant correctly stated the amount and the bills or coins.",
                fn,
            )
            self.assertIn("errcode = '22023'", fn)

    def test_execute_is_authenticated_only(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            sql = read(path)
            self.assertIn(
                "revoke all on function public.release_item_at_counter( uuid, text, text, text, text, text, text, text, boolean ) from public, anon",
                sql,
            )
            self.assertIn(
                "grant execute on function public.release_item_at_counter( uuid, text, text, text, text, text, text, text, boolean ) to authenticated",
                sql,
            )


class LegacyAmountTests(unittest.TestCase):
    def test_counter_rpc_records_a_positive_amount(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "set_item_cash_amount")
            self.assertIn("security definer", fn)
            self.assertIn("set search_path = public, pg_temp", fn)
            self.assertIn("p_cash_amount is null or p_cash_amount <= 0", fn)
            self.assertIn("v_is_cash is not true", fn)
            self.assertIn("v_status <> 'held'", fn)
            self.assertIn("update public.items", fn)
            self.assertIn("cash_amount = v_amount", fn)

    def test_counter_rpc_is_authenticated_only(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            sql = read(path)
            self.assertIn(
                "revoke all on function public.set_item_cash_amount(uuid, numeric) from public, anon",
                sql,
            )
            self.assertIn(
                "grant execute on function public.set_item_cash_amount(uuid, numeric) to authenticated",
                sql,
            )


class StaffSurfacesTests(unittest.TestCase):
    def test_custody_record_and_reminders_carry_the_flag(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            sql = read(path)
            custody = last_definition(sql, "get_item_custody_record")
            self.assertIn("is_high_value_cash boolean", custody)
            self.assertIn("i.is_high_value_cash", custody)
            # The reminder view selects the flag for the counter only.
            view = sql[sql.index("create view public.staff_reminders_view") :]
            self.assertIn("i.is_high_value_cash", view)
            self.assertIn("revoke all on public.staff_reminders_view from anon, public", sql)

    def test_public_read_paths_never_select_the_flag(self):
        sql = read(SCHEMA_SQL)
        for name in ("get_item_public", "match_items", "list_public_items"):
            fn = last_definition(sql, name)
            self.assertNotIn("is_high_value_cash", fn, name)
            self.assertNotIn("cash_amount", fn, name)


if __name__ == "__main__":
    unittest.main()

"""Checks that receive/release/payout record the staff handler's name (US-43).

submit_staff_custody, release_item_at_counter and
release_cash_reward_to_finder each require a handler name (blank or over 80
characters rejected with 22023), stored on the item, and
get_item_custody_record returns the names to the holding office only. The
public read paths never select them.
Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Found by name, not timestamp: the timestamp is renamed at merge time so the
# migration sorts after anything that lands first (#215 review).
_MATCHES = sorted((ROOT / "supabase" / "migrations").glob("*_us43_handler_names.sql"))
assert len(_MATCHES) == 1, f"expected one us43_handler_names migration, found {_MATCHES}"
MIGRATION_SQL = _MATCHES[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"

# function -> (handler parameter, missing message, length message, stored assignment)
HANDLERS = {
    "submit_staff_custody": (
        "p_received_by_name",
        "a received-by name is required.",
        "the received-by name must be 80 characters or fewer.",
        "v_received_by_name",
    ),
    "release_item_at_counter": (
        "p_released_by_name",
        "a released-by name is required.",
        "the released-by name must be 80 characters or fewer.",
        "released_by_name = v_released_by_name",
    ),
    "release_cash_reward_to_finder": (
        "p_paid_out_by_name",
        "a paid-out-by name is required.",
        "the paid-out-by name must be 80 characters or fewer.",
        "finder_payout_by_name = v_paid_out_by_name",
    ),
}


def read(path):
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql, name):
    starts = [m.start() for m in re.finditer(rf"create or replace function public\.{name}\s*\(", sql)]
    start = starts[-1]
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class HandlerNameTests(unittest.TestCase):
    def assert_handler_rule(self, path):
        sql = read(path)
        for name, (param, required, too_long, stored) in HANDLERS.items():
            fn = last_definition(sql, name)
            self.assertIn(f"{param} text default null", fn, name)
            self.assertIn(required, fn, name)
            self.assertIn(too_long, fn, name)
            self.assertIn("char_length(", fn, name)
            self.assertIn(stored, fn, name)
            self.assertEqual(fn.count("errcode ="), fn.count("raise exception"), name)

    def test_migration_enforces_handler_names(self):
        self.assert_handler_rule(MIGRATION_SQL)

    def test_schema_mirror_enforces_handler_names(self):
        self.assert_handler_rule(SCHEMA_SQL)

    def test_custody_record_returns_the_names(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "get_item_custody_record")
            for column in ("received_by_name", "released_by_name", "finder_payout_by_name"):
                self.assertIn(column, fn, column)

    def test_public_read_paths_never_select_the_names(self):
        sql = read(SCHEMA_SQL)
        for name in ("match_items", "list_public_items"):
            fn = last_definition(sql, name)
            for column in ("received_by_name", "released_by_name", "finder_payout_by_name"):
                self.assertNotIn(column, fn, f"{name} selects {column}")

    def test_public_item_page_releases_received_by_to_staff_only(self):
        for path in (MIGRATION_SQL, SCHEMA_SQL):
            fn = last_definition(read(path), "get_item_public")
            # Only the receiving name, and only inside the staff condition.
            self.assertIn("items.received_by_name", fn)
            self.assertIn("o.id = items.holding_office_id", fn)
            self.assertIn("o.auth_user_id = auth.uid()", fn)
            self.assertIn("o.status = 'active'", fn)
            self.assertNotIn("released_by_name", fn)
            self.assertNotIn("finder_payout_by_name", fn)

    def test_migration_adds_nullable_columns_only(self):
        sql = read(MIGRATION_SQL)
        self.assertIn("add column if not exists received_by_name text", sql)
        self.assertIn("add column if not exists released_by_name text", sql)
        self.assertIn("add column if not exists finder_payout_by_name text", sql)
        # Existing rows keep null names; nothing is backfilled or rewritten.
        self.assertNotIn("update public.items set received_by_name", sql)
        self.assertNotIn("update public.items set released_by_name", sql)


if __name__ == "__main__":
    unittest.main()

"""Checks the 100-character cap on private verification notes (#202).

The notes are items.description. The web form caps them at 100 characters with
a live counter, and submit_staff_custody must reject anything longer with 22023
so a direct RPC call cannot store more. The items_description_length check is
NOT VALID initially so legacy long rows do not block deployment. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_SQL = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261130050000_intake_private_verification_notes_cap.sql"
)
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
CAP_GUARD = "if char_length(btrim(p_description)) > 100 then"
CAP_CHECK = "char_length(btrim(description)) between 1 and 100"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql, name):
    """The final create-or-replace of a function, up to its closing $$."""
    start = sql.rindex(f"create or replace function public.{name}(")
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class VerificationNotesCapTests(unittest.TestCase):
    def assert_rpc_rejects_long_notes(self, path):
        fn = last_definition(read(path), "submit_staff_custody")
        self.assertIn(CAP_GUARD, fn)
        self.assertIn("using errcode = '22023'", fn)

    def assert_constraint(self, sql):
        self.assertIn(f"constraint items_description_length check ( {CAP_CHECK} )", sql)

    def test_migration_caps_notes_in_the_rpc(self):
        self.assert_rpc_rejects_long_notes(MIGRATION_SQL)

    def test_schema_mirror_caps_notes_in_the_rpc(self):
        self.assert_rpc_rejects_long_notes(SCHEMA_SQL)

    def test_migration_adds_constraint_not_valid(self):
        sql = read(MIGRATION_SQL)
        self.assert_constraint(sql)
        self.assertIn("not valid", sql)

    def test_schema_mirror_has_the_constraint(self):
        self.assert_constraint(read(SCHEMA_SQL))

    def test_migration_keeps_signature_so_grants_survive(self):
        sql = read(MIGRATION_SQL)
        self.assertNotIn("drop function", sql)
        self.assertIn("returns table ( ref_code text, item_id uuid )", sql)
        self.assertIn("security definer", sql)

    def test_migration_documents_the_legacy_row_audit(self):
        # Existing long rows are handled deliberately, never silently deleted.
        raw = MIGRATION_SQL.read_text(encoding="utf-8")
        self.assertIn("where char_length(btrim(description)) > 100", raw)
        self.assertIn("validate constraint items_description_length", raw)


if __name__ == "__main__":
    unittest.main()

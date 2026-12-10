"""Checks that saved contacts must be a real email or PH mobile (#231).

The shared rule lives in is_valid_contact() (mirroring
web/src/lib/contactFormat.js) and is enforced by submit_lost_report,
submit_found_report and submit_staff_custody, so a badly formatted contact
sent straight to the database is rejected. Blank contacts stay allowed and
existing rows are never re-checked.
Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Found by name, not timestamp: the timestamp is renamed at merge time so the
# migration sorts after anything that lands first (#215 review).
_MATCHES = sorted((ROOT / "supabase" / "migrations").glob("*_issue231_contact_format.sql"))
assert len(_MATCHES) == 1, f"expected one issue231_contact_format migration, found {_MATCHES}"
MIGRATION_SQL = _MATCHES[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"

GUARDS = {
    "submit_lost_report": "p_contact_info",
    "submit_found_report": "p_finder_contact",
    "submit_staff_custody": "p_finder_contact",
}
EMAIL_PATTERN = r"'^[a-za-z0-9._%+\-]+@[a-za-z0-9.\-]+\.[a-za-z]{2,}$'"
PHONE_PATTERN = r"'^(\+639[0-9]{9}|09[0-9]{9})$'"


def read(path):
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql, name):
    start = sql.rindex(f"create or replace function public.{name}(")
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class ContactFormatTests(unittest.TestCase):
    def assert_contact_rule(self, path):
        sql = read(path)

        helper = last_definition(sql, "is_valid_contact")
        self.assertIn(EMAIL_PATTERN, helper)
        self.assertIn(PHONE_PATTERN, helper)
        self.assertIn("immutable", helper)
        self.assertIn(
            "revoke all on function public.is_valid_contact(text) "
            "from public, anon, authenticated, service_role",
            sql,
        )

        for name, param in GUARDS.items():
            fn = last_definition(sql, name)
            guard = (
                f"if {param} is not null and btrim({param}) <> '' "
                f"and not public.is_valid_contact({param}) then"
            )
            self.assertIn(guard, fn, f"{name} does not guard {param}")
            self.assertIn("using errcode = '22023'", fn)

    def test_migration_enforces_the_contact_rule(self):
        self.assert_contact_rule(MIGRATION_SQL)

    def test_schema_mirror_enforces_the_contact_rule(self):
        self.assert_contact_rule(SCHEMA_SQL)

    def test_migration_leaves_existing_rows_alone(self):
        sql = read(MIGRATION_SQL)
        # No table rewrites or backfills: only functions are replaced, and
        # every replaced signature keeps its grants.
        self.assertNotIn("add constraint", sql)
        self.assertNotIn("update public.lost_reports set contact_info", sql)
        self.assertNotIn("update public.found_reports set finder_contact", sql)
        self.assertNotIn("update public.items set finder_contact", sql)


if __name__ == "__main__":
    unittest.main()

"""Checks that submit_lost_report only accepts the past 30 days (#189).

The window is [today - 30, today] on the Asia/Manila calendar, inclusive at both
ends, enforced in the database so a request that bypasses the form is rejected.
Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Found by name, not timestamp: the timestamp is renamed at merge time so the
# migration sorts after anything that lands first (#215 review).
_MATCHES = sorted((ROOT / "supabase" / "migrations").glob("*_lost_report_30_day_window.sql"))
assert len(_MATCHES) == 1, f"expected one lost_report_30_day_window migration, found {_MATCHES}"
MIGRATION_SQL = _MATCHES[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
CAMPUS_TODAY = "(now() at time zone 'asia/manila')::date"
FUTURE = f"if p_date_lost > {CAMPUS_TODAY} then"
TOO_OLD = f"if p_date_lost < {CAMPUS_TODAY} - 30 then"


def read(path):
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql):
    start = sql.rindex("create or replace function public.submit_lost_report(")
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class LostReportWindowTests(unittest.TestCase):
    def assert_window(self, path):
        fn = last_definition(read(path))
        self.assertIn(FUTURE, fn)
        self.assertIn(TOO_OLD, fn)
        self.assertEqual(fn.count("using errcode = '22023'"), fn.count("raise exception"))
        # Strict comparisons keep today and today - 30 inclusive.
        self.assertNotIn("p_date_lost >=", fn)
        self.assertNotIn("p_date_lost <=", fn)

    def test_migration_rejects_dates_outside_the_window(self):
        self.assert_window(MIGRATION_SQL)

    def test_schema_mirror_rejects_dates_outside_the_window(self):
        self.assert_window(SCHEMA_SQL)

    def test_migration_keeps_signature_and_public_grants(self):
        sql = read(MIGRATION_SQL)
        self.assertNotIn("drop function", sql)
        args = "text, text, date, text, text, vector, vector, vector"
        self.assertIn(f"revoke all on function public.submit_lost_report( {args} ) from public", sql)
        self.assertIn(
            f"grant execute on function public.submit_lost_report( {args} ) to anon, authenticated",
            sql,
        )


if __name__ == "__main__":
    unittest.main()

"""Checks for the #163 items RLS scope.

These tests assert on the SQL that ships: the policy text, the privilege
reset and the schema.sql mirror. The behaviour itself is exercised on real
Postgres, as the `authenticated` role, by supabase/tests/items_rls_scope.sql,
which the CI `schema` job runs in a fresh database. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = (
    ROOT / "supabase" / "migrations" / "20261129190000_scope_items_rls_to_holding_office.sql"
)
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"

POLICY = (
    "create policy \"offices read the items they hold\" on public.items "
    "for select to authenticated using ( holding_office_id in ( select o.id "
    "from public.offices o where o.auth_user_id = (select auth.uid()) "
    "and o.status = 'active' ) );"
)


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


MIGRATION = read(MIGRATION_PATH)
SCHEMA = read(SCHEMA_SQL)
SHIPPED = (MIGRATION, SCHEMA)


class Policy(unittest.TestCase):
    def test_offices_read_only_the_items_they_hold(self):
        for sql in SHIPPED:
            self.assertIn(POLICY, sql)

    def test_the_open_policy_is_gone(self):
        self.assertIn(
            'drop policy if exists "staff have full access to items" on public.items;',
            MIGRATION,
        )
        for sql in SHIPPED:
            self.assertNotIn('create policy "staff have full access to items"', sql)
            self.assertNotRegex(sql, r"on public\.items for all to authenticated")

    def test_no_items_policy_is_left_open_to_every_row(self):
        for sql in SHIPPED:
            for match in re.finditer(r"create policy [^;]* on public\.items [^;]*;", sql):
                self.assertNotIn("using (true)", match.group(0))


class Privileges(unittest.TestCase):
    def test_authenticated_keeps_select_only(self):
        for sql in SHIPPED:
            reset = sql.index("revoke all on table public.items from authenticated;")
            grant = sql.index("grant select on table public.items to authenticated;")
            self.assertLess(reset, grant)
            self.assertNotRegex(
                sql,
                r"grant [a-z, ]*(insert|update|delete|all)[a-z, ]* on (table )?"
                r"public\.items to authenticated",
            )

    def test_anon_stays_locked_out(self):
        self.assertIn("revoke all on table public.items from anon;", SCHEMA)
        for sql in SHIPPED:
            self.assertNotRegex(sql, r"grant [a-z, ]* on (table )?public\.items to anon")


if __name__ == "__main__":
    unittest.main()

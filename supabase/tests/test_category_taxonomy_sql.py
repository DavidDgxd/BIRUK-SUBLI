"""Checks for the concrete category taxonomy migration (#213).

The web taxonomy (web/src/lib/categories.js) splits Documents / IDs into
Government IDs & Documents and Campus IDs & Documents. Both must stay masked
under the generic 'Documents / IDs' label on every public RPC, legacy document
spellings must stay masked, masked rows must be scored against generic text
only (never the raw category), and new rows must default to 'Other' instead
of the retired 'General'. No stored row is rewritten: legacy splits cannot be
guessed.
Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Found by name, not timestamp: the timestamp is renamed at merge time so the
# migration sorts after anything that lands first (#215 review).
_MATCHES = sorted((ROOT / "supabase" / "migrations").glob("*_issue213_category_taxonomy.sql"))
assert len(_MATCHES) == 1, f"expected one issue213_category_taxonomy migration, found {_MATCHES}"
MIGRATION_SQL = _MATCHES[0]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"

DOCUMENT_SPELLINGS = [
    "'documents / ids'",
    "'document/id'",
    "'government ids & documents'",
    "'campus ids & documents'",
]
PUBLIC_RPCS = [
    "match_items",
    "match_items_hybrid",
    "match_items_two_tower",
    "list_public_items",
    "get_item_public",
]


def read(path):
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def last_definition(sql, name):
    starts = [m.start() for m in re.finditer(rf"create or replace function public\.{re.escape(name)}\s*\(", sql)]
    assert starts, f"no definition of {name}"
    start = starts[-1]
    body_start = sql.index("as $$", start) + len("as $$")
    return sql[start : sql.index("$$", body_start)]


class CategoryTaxonomySqlTests(unittest.TestCase):
    def assert_document_masking(self, path):
        sql = read(path)

        kind = last_definition(sql, "mask_public_kind")
        for spelling in DOCUMENT_SPELLINGS:
            self.assertIn(spelling, kind, f"mask_public_kind is missing {spelling}")

        title = last_definition(sql, "mask_public_title")
        self.assertIn("when 'documents' then 'documents / ids'", title)

        search_text = last_definition(sql, "mask_public_search_text")
        self.assertIn("when 'documents' then 'documents / ids documents / ids'", search_text)
        self.assertNotIn("|| p_category", search_text)

        generic_category = (
            "case public.mask_public_kind(items.category, items.is_cash) "
            "when 'cash' then 'cash' when 'documents' then 'documents / ids' "
            "else items.category end as category"
        )
        for name in PUBLIC_RPCS:
            body = last_definition(sql, name)
            self.assertIn(generic_category, body, f"{name} leaks the raw document category")

    def assert_other_default(self, path):
        sql = read(path)
        submit = last_definition(sql, "submit_staff_custody")
        self.assertIn("p_category text default 'other'", submit)
        self.assertIn("coalesce(nullif(btrim(p_category), ''), 'other')", submit)
        self.assertNotIn("'general'", submit)

    def test_migration_masks_both_document_categories(self):
        self.assert_document_masking(MIGRATION_SQL)

    def test_schema_mirror_masks_both_document_categories(self):
        self.assert_document_masking(SCHEMA_SQL)

    def test_migration_defaults_new_rows_to_other(self):
        self.assert_other_default(MIGRATION_SQL)
        self.assertIn("alter column category set default 'other'", read(MIGRATION_SQL))

    def test_schema_mirror_defaults_new_rows_to_other(self):
        self.assert_other_default(SCHEMA_SQL)
        self.assertIn("category text not null default 'other'", read(SCHEMA_SQL))

    def test_migration_rewrites_no_rows(self):
        sql = read(MIGRATION_SQL)
        self.assertNotIn("update public.items set category", sql)
        self.assertNotIn("add constraint", sql)


if __name__ == "__main__":
    unittest.main()

"""#168: internal helpers are locked to client roles; public RPCs keep grants.

Run with: python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = (
    ROOT
    / "supabase"
    / "migrations"
    / "20261129200000_revoke_internal_helper_execute.sql"
)
SCHEMA = ROOT / "ai-service" / "supabase" / "schema.sql"
SQL_TEST = ROOT / "supabase" / "tests" / "internal_helper_privileges.sql"

HELPERS = (
    "public.touch_search_synonyms()",
    "public.normalize_search_synonyms()",
    "public.calculate_cash_reward_date()",
    "public.cosine_similarity_or_null(vector, vector)",
    "public.reject_zero_norm_embeddings()",
    "public.mask_public_kind(text, boolean)",
    "public.mask_public_title(text, text, boolean)",
    "public.mask_public_image_url(text, text, boolean)",
    "public.mask_public_search_text(text, text, boolean)",
    "public.mask_public_similarity(float, text, boolean)",
    "public.mask_public_image_similarity(float, text, boolean)",
    "public.search_tokens(text)",
    "public.is_valid_contact(text)",
)
PUBLIC_RPCS = (
    "match_items",
    "match_items_hybrid",
    "match_items_two_tower",
    "match_lost_reports",
    "get_item_public",
    "get_item_custody_record",
    "record_login_attempt",
    "admin_list_login_history",
    "admin_prune_login_history",
    "get_usage_report",
)


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


# is_valid_contact arrived with the #231 contact-format migration, which
# carries its own revoke; the chain reads like a fresh sequential apply.
CONTACT_MIGRATION = sorted(
    (ROOT / "supabase" / "migrations").glob("*_issue231_contact_format.sql")
)[0]
MIGRATION_SQL = read(MIGRATION) + " " + read(CONTACT_MIGRATION)
SCHEMA_SQL = read(SCHEMA)
TEST_SQL = read(SQL_TEST)


class Migration(unittest.TestCase):
    def test_revokes_every_helper_from_client_roles(self):
        for helper in HELPERS:
            self.assertIn(
                f"revoke all on function {helper.lower()} "
                "from public, anon, authenticated, service_role;",
                MIGRATION_SQL,
                helper,
            )

    def test_has_exactly_one_revoke_per_helper(self):
        # The concatenated chain also revokes the save RPCs in the contact
        # migration, so count per helper rather than across the whole file.
        for helper in HELPERS:
            self.assertEqual(
                MIGRATION_SQL.count(f"revoke all on function {helper.lower()}"),
                1,
                helper,
            )

    def test_never_revokes_a_public_rpc(self):
        for rpc in PUBLIC_RPCS:
            self.assertNotIn(
                f"revoke all on function public.{rpc}", MIGRATION_SQL, rpc
            )


class SchemaMirror(unittest.TestCase):
    def test_mirrors_every_helper_revoke(self):
        for helper in HELPERS:
            self.assertIn(
                f"revoke all on function {helper.lower()} "
                "from public, anon, authenticated, service_role;",
                SCHEMA_SQL,
                helper,
            )

    def test_keeps_public_rpc_execute_grants(self):
        for rpc in PUBLIC_RPCS:
            self.assertIn(
                f"grant execute on function public.{rpc}", SCHEMA_SQL, rpc
            )


class SqlTest(unittest.TestCase):
    def test_covers_the_same_helpers(self):
        for helper in HELPERS:
            self.assertIn(helper.lower(), TEST_SQL, helper)

    def test_checks_client_roles_and_public_rpcs(self):
        for role in ("anon", "authenticated", "service_role"):
            self.assertIn(role, TEST_SQL)
        self.assertIn("has_function_privilege", TEST_SQL)
        self.assertIn("public.match_items", TEST_SQL)
        self.assertIn("public.get_item_public", TEST_SQL)


if __name__ == "__main__":
    unittest.main()

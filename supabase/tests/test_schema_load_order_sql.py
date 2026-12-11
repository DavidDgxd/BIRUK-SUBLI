"""Checks that schema.sql defines functions before anything calls them.

The schema file is the one-pass recreation path for a fresh local database.
PostgreSQL validates a SQL function body when it is created, so a function that
calls a later definition fails the first load and only succeeds on a second run.
This test catches that class of ordering regression without needing PostgreSQL.

Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"
MIGRATIONS_DIR = ROOT / "supabase" / "migrations"
SEARCH_TOKENS_MIGRATION = MIGRATIONS_DIR / "20261107142444_bilingual_lexical_search.sql"

FUNCTION_RE = re.compile(
    r"create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"
    r"(?P<name>[a-z_][a-z0-9_]*)\s*"
    r".*?\bas\s+\$(?P<tag>[a-z0-9_]*)\$(?P<body>.*?)\$(?P=tag)\$",
    re.IGNORECASE | re.DOTALL,
)


def strip_line_comments(sql):
    return "\n".join(re.sub(r"--.*$", "", line) for line in sql.splitlines())


def function_blocks(sql):
    """Returns (name, line, body) for every CREATE FUNCTION in the file."""
    sql = strip_line_comments(sql)
    blocks = []
    for match in FUNCTION_RE.finditer(sql):
        blocks.append(
            (
                match.group("name").lower(),
                sql.count("\n", 0, match.start()) + 1,
                match.group("body"),
            )
        )
    return blocks


def called_functions(body, names):
    found = set()
    for name in names:
        # Match public.name(...) and an unqualified name(...). The lookbehind
        # keeps table names and qualified calls out of the unqualified match.
        if re.search(rf"(?<![\w.]){re.escape(name)}\s*\(", body):
            found.add(name)
        if re.search(rf"\bpublic\.{re.escape(name)}\s*\(", body):
            found.add(name)
    return found


class SchemaFunctionOrderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = function_blocks(SCHEMA_SQL.read_text(encoding="utf-8"))
        cls.first_definition = {}
        for name, line, _body in cls.blocks:
            cls.first_definition.setdefault(name, line)

    def test_search_tokens_is_defined_before_match_items(self):
        self.assertLess(
            self.first_definition["search_tokens"],
            self.first_definition["match_items"],
        )

    def test_no_function_calls_a_later_definition(self):
        names = set(self.first_definition)
        failures = []
        for name, line, body in self.blocks:
            for called in called_functions(body, names):
                defined_at = self.first_definition[called]
                if defined_at > line:
                    failures.append(
                        f"{name} at line {line} calls {called}, "
                        f"defined later at line {defined_at}"
                    )
        self.assertEqual([], failures)

    def test_search_tokens_body_is_unchanged(self):
        definition = next(
            body for name, line, body in self.blocks
            if name == "search_tokens"
            and line == self.first_definition["search_tokens"]
        )
        self.assertIn("regexp_split_to_array(lower(coalesce(q, '')), '[^[:alnum:]]+')", definition)
        self.assertIn("length(token) >= 3", definition)
        self.assertIn("'the', 'and', 'for', 'with', 'my', 'our', 'your', 'from'", definition)

    def test_search_tokens_body_matches_migration(self):
        canonical = next(
            body
            for name, _line, body in function_blocks(
                SEARCH_TOKENS_MIGRATION.read_text(encoding="utf-8")
            )
            if name == "search_tokens"
        )
        moved = next(
            body for name, line, body in self.blocks
            if name == "search_tokens"
            and line == self.first_definition["search_tokens"]
        )
        def normalize(sql):
            return re.sub(r"\s+", " ", sql).strip()

        self.assertEqual(normalize(canonical), normalize(moved))


if __name__ == "__main__":
    unittest.main()

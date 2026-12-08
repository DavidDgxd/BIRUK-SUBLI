"""Checks for the US-37 login-history guarantees.

These tests assert on the SQL that ships: the privilege model, the coarse
failure bucket, and the admin-only read path cannot be weakened without
failing here. The bucketed rate limit and #182's IP-first order are also
exercised on real Postgres by supabase/tests/login_history_rate_limit.sql,
which the CI `schema` job runs in a fresh database. Run with:

    python3 -m unittest discover -s supabase/tests -p 'test_*.py'
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
SCHEMA_SQL = ROOT / "ai-service" / "supabase" / "schema.sql"


def read(path):
    """Comment-free, lowercase, whitespace-collapsed SQL for token checks."""
    raw = path.read_text(encoding="utf-8")
    body = "\n".join(re.sub(r"--.*", "", line) for line in raw.splitlines())
    return re.sub(r"\s+", " ", body).strip().lower()


def definition_start(sql, name):
    # Skip a leading `drop function` when a later migration replaces the RPC.
    return sql.index(f"create or replace function public.{name}")


def header(sql, name):
    start = definition_start(sql, name)
    return sql[start : sql.index("as $$", start)]


def body(sql, name):
    start = definition_start(sql, name)
    opening = sql.index("$$", start) + 2
    return sql[opening : sql.index("$$", opening)].strip()


BASE = read(MIGRATIONS / "20261126120000_us37_login_history.sql")
PAGINATION = read(
    MIGRATIONS / "20261204121000_login_history_retention_pagination.sql"
)
PRUNE_AUDIT = read(MIGRATIONS / "20261130010000_login_history_prune_audit.sql")
BUCKETED = read(MIGRATIONS / "20261129170000_login_history_bucketed_rate_limit.sql")
IP_FIRST = read(MIGRATIONS / "20261130030000_login_attempt_ip_first_buckets.sql")
SCHEMA = read(SCHEMA_SQL)
TABLE_SHIPPED = (BASE, SCHEMA)
# #208 last replaced the read RPC, the retention trigger and the prune RPC.
SHIPPED = (PAGINATION, SCHEMA)
PRUNE_SHIPPED = (PAGINATION, SCHEMA)
AUDIT_TABLE_SHIPPED = (PRUNE_AUDIT, SCHEMA)
# #154 added the bucket table; #182 last replaced record_login_attempt. The read
# RPC is the #208 paginated one.
BUCKET_TABLE_SHIPPED = (BUCKETED, SCHEMA)
WRITE_SHIPPED = (IP_FIRST, SCHEMA)
FUNCTIONS = ("record_login_attempt", "admin_list_login_history")


class TableShape(unittest.TestCase):
    def test_table_carries_the_audit_columns_and_checks(self):
        for sql in TABLE_SHIPPED:
            self.assertIn(
                "create table if not exists public.login_history", sql
            )
            self.assertIn(
                "id uuid primary key default gen_random_uuid()", sql
            )
            self.assertIn(
                "occurred_at timestamptz not null default now()", sql
            )
            self.assertIn("account_label text not null", sql)
            self.assertIn(
                "role text not null check (role in ('office_staff', "
                "'central_admin', 'unknown'))",
                sql,
            )
            self.assertIn(
                "status text not null check (status in ('success', 'failed'))",
                sql,
            )
            self.assertIn("failure_reason text null", sql)
            self.assertIn(
                "device_info text not null default ''", sql
            )

    def test_office_id_matches_the_text_offices_key(self):
        for sql in TABLE_SHIPPED:
            self.assertIn(
                "office_id text null references public.offices(id) "
                "on delete set null",
                sql,
            )

    def test_rows_survive_a_deleted_office_or_user(self):
        for sql in TABLE_SHIPPED:
            self.assertIn(
                "user_id uuid null references auth.users(id) on delete set null",
                sql,
            )

    def test_indexes_cover_newest_first_office_and_status(self):
        for sql in TABLE_SHIPPED:
            for index, columns in (
                ("login_history_occurred_at_idx", "(occurred_at desc)"),
                (
                    "login_history_office_idx",
                    "(office_id, occurred_at desc)",
                ),
                (
                    "login_history_status_idx",
                    "(status, occurred_at desc)",
                ),
            ):
                self.assertIn(
                    f"create index if not exists {index} on "
                    f"public.login_history {columns}",
                    sql,
                )

    def test_rls_is_enabled(self):
        for sql in TABLE_SHIPPED:
            self.assertIn(
                "alter table public.login_history enable row level security",
                sql,
            )


class TablePrivileges(unittest.TestCase):
    """No browser role may touch rows, so PostgREST has nothing to expose."""

    def test_every_direct_privilege_is_revoked_from_client_roles(self):
        for sql in TABLE_SHIPPED:
            self.assertIn(
                "revoke all on table public.login_history from public, anon, "
                "authenticated",
                sql,
            )

    def test_no_table_grant_is_issued_to_a_client_role(self):
        for sql in TABLE_SHIPPED:
            for command in ("select", "insert", "update", "delete", "all"):
                for role in ("public", "anon", "authenticated"):
                    self.assertNotIn(
                        f"grant {command} on table public.login_history "
                        f"to {role}",
                        sql,
                    )
                    self.assertNotIn(
                        f"grant {command} on public.login_history to {role}",
                        sql,
                    )


class BucketTable(unittest.TestCase):
    """The rate-limit buckets are private: no client role can read or write them."""

    def test_bucket_table_shape_and_privileges(self):
        for sql in BUCKET_TABLE_SHIPPED:
            self.assertIn(
                "create table if not exists public.login_attempt_buckets ( "
                "bucket text not null, window_start timestamptz not null, "
                "hits integer not null default 0, primary key (bucket, window_start) )",
                sql,
            )
            self.assertIn(
                "alter table public.login_attempt_buckets enable row level security",
                sql,
            )
            self.assertIn(
                "revoke all on table public.login_attempt_buckets from public, anon, "
                "authenticated",
                sql,
            )
            self.assertNotRegex(sql, r"grant [a-z, ]+ on (table )?public\.login_attempt_buckets")


class WriteRpc(unittest.TestCase):
    def test_write_rpc_is_definer_with_a_fixed_search_path(self):
        for sql in WRITE_SHIPPED:
            signature = header(sql, "record_login_attempt")
            self.assertIn("returns void", signature)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)
            self.assertIn("p_device_info text default ''", signature)
            self.assertNotIn(" stable", signature)

    def test_signed_out_callers_may_record_a_failed_attempt(self):
        for sql in WRITE_SHIPPED:
            self.assertIn(
                "grant execute on function public.record_login_attempt("
                "text, text, text, text) to anon, authenticated",
                sql,
            )

    def test_failed_attempts_leak_nothing_and_store_one_coarse_reason(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            failed = fn[
                fn.index("if p_status is distinct from 'success' then") :
                fn.index("if v_user_id is null then return; end if;")
            ]
            # No lookup of a user or office row: the write path cannot depend on
            # whether the account exists.
            self.assertNotIn("from public.offices", failed)
            self.assertNotIn("auth.users", failed)
            self.assertNotIn("auth.jwt()", failed)
            self.assertIn(
                "when p_failure_reason = 'inactive_office' and "
                "v_user_id is null then 'auth_error' when p_failure_reason in "
                "( 'invalid_credentials', 'inactive_office', 'auth_error' ) "
                "then p_failure_reason else 'auth_error'",
                failed,
            )
            self.assertIn(
                "null, coalesce(nullif(v_account, ''), 'unknown account'), "
                "null, 'unknown', 'failed', v_reason, v_device",
                failed,
            )

    def test_inactive_office_and_anonymous_writes_are_hardened(self):
        for sql in WRITE_SHIPPED:
            failed = body(sql, "record_login_attempt")
            self.assertIn(
                "when p_failure_reason = 'inactive_office' and "
                "v_user_id is null then 'auth_error'",
                failed,
            )
            self.assertIn(
                "select count(*) into v_recent from public.login_history lh "
                "where lh.user_id is null and lh.occurred_at > now() - "
                "interval '1 minute'",
                failed,
            )
            # #154: the shared cap is now a high backstop, not the limit.
            self.assertIn("if v_recent >= 1000 then return; end if;", failed)
            self.assertNotIn("v_recent >= 120", failed)

    def test_anonymous_failures_are_bucketed_per_account_and_ip(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertIn("v_window := date_trunc('minute', now());", fn)
            # #182: a full bucket is not incremented, so it counts kept rows only.
            self.assertIn(
                "values ('account:' || md5(lower(v_account)), v_window, 1) "
                "on conflict (bucket, window_start) do update set hits = b.hits + 1 "
                "where b.hits < 10; if not found then",
                fn,
            )
            self.assertIn(
                "values ('ip:' || md5(v_ip), v_window, 1) "
                "on conflict (bucket, window_start) do update set hits = b.hits + 1 "
                "where b.hits < 30; if not found then return; end if;",
                fn,
            )
            self.assertNotIn("v_hits", fn)
            # Old windows are pruned, and no raw IP reaches either table.
            self.assertIn(
                "delete from public.login_attempt_buckets b "
                "where b.window_start < v_window - interval '5 minutes';",
                fn,
            )
            self.assertNotIn("x-forwarded-for", fn.split("insert into public.login_history")[1])
            self.assertNotIn("v_ip", fn.split("insert into public.login_history")[1])

    def test_buckets_are_checked_before_the_failed_row_is_written(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            failed_insert = fn.index("insert into public.login_history")
            self.assertLess(fn.index("if v_recent >= 1000"), failed_insert)
            self.assertLess(fn.index("where b.hits < 10"), failed_insert)
            self.assertLess(fn.index("where b.hits < 30"), failed_insert)

    def test_the_client_ip_prefers_the_edge_set_header(self):
        # #182: Cloudflare sets cf-connecting-ip itself; the first
        # x-forwarded-for entry is only the fallback where it is absent.
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertIn(
                "v_headers := nullif(current_setting('request.headers', true), '')::json;",
                fn,
            )
            self.assertIn(
                "v_ip := left(btrim(coalesce( "
                "nullif(btrim(v_headers ->> 'cf-connecting-ip'), ''), "
                "split_part(v_headers ->> 'x-forwarded-for', ',', 1) )), 64);",
                fn,
            )
            self.assertIn("exception when others then v_ip := null;", fn)

    def test_the_ip_bucket_is_checked_before_any_account_bucket(self):
        # #182: a source whose IP bucket is full must not spend an account's
        # budget, and an attempt the account cap drops gives its IP slot back.
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertLess(
                fn.index("values ('ip:' || md5(v_ip)"),
                fn.index("values ('account:' || md5(lower(v_account))"),
            )
            account_capped = fn[fn.index("where b.hits < 10; if not found then") :]
            self.assertIn(
                "update public.login_attempt_buckets b set hits = b.hits - 1 "
                "where b.bucket = 'ip:' || md5(v_ip) and b.window_start = v_window;",
                account_capped[: account_capped.index("return;")],
            )

    def test_one_uniform_void_answer(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertNotIn("return query", fn)
            # Both branches are plain `return;` (an implicit end also counts).
            self.assertGreaterEqual(fn.count("return;"), 2)

    def test_free_text_is_truncated(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertIn(
                "v_account := left(btrim(coalesce(p_account, '')), 200)", fn
            )
            self.assertIn(
                "v_device := left(btrim(coalesce(p_device_info, '')), 200)", fn
            )

    def test_success_resolves_the_role_server_side(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertIn(
                "coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = "
                "'central_admin'",
                fn,
            )
            self.assertIn("v_role := 'central_admin'", fn)
            self.assertIn("where o.auth_user_id = v_user_id", fn)
            self.assertIn("and o.status = 'active'", fn)
            self.assertIn("v_role := 'office_staff'", fn)

    def test_a_success_without_a_session_is_not_recorded(self):
        for sql in WRITE_SHIPPED:
            fn = body(sql, "record_login_attempt")
            self.assertIn(
                "if v_user_id is null then return; end if;", fn
            )


class ReadRpc(unittest.TestCase):
    def test_only_the_central_admin_may_read(self):
        for sql in SHIPPED:
            fn = body(sql, "admin_list_login_history")
            self.assertIn("errcode = '42501'", fn)
            self.assertIn(
                "coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> "
                "'central_admin'",
                fn,
            )

    def test_execute_is_authenticated_only(self):
        for sql in SHIPPED:
            revoke = sql[
                sql.index("revoke all on function public.admin_list_login_history") :
            ]
            revoke = revoke[: revoke.index(";")]
            self.assertIn("from public, anon", revoke)

            grant = sql[
                sql.index(
                    "grant execute on function "
                    "public.admin_list_login_history"
                ) :
            ]
            grant = grant[: grant.index(";")]
            self.assertIn("to authenticated", grant)
            self.assertNotIn("anon", grant)

    def test_filters_and_newest_first_ordering(self):
        for sql in SHIPPED:
            fn = body(sql, "admin_list_login_history")
            self.assertIn(
                "where (p_office_id is null or lh.office_id = p_office_id)", fn
            )
            self.assertIn(
                "position(lower(v_search) in lower(lh.account_label)) > 0", fn
            )
            self.assertIn(
                "and (p_status is null or lh.status = p_status)", fn
            )
            self.assertIn(
                "and (p_date_from is null or lh.occurred_at >= p_date_from)", fn
            )
            self.assertIn(
                "and (p_date_to is null or lh.occurred_at <= p_date_to)", fn
            )
            self.assertIn("order by lh.occurred_at desc", fn)

    def test_role_filter_is_a_server_side_parameter(self):
        for sql in SHIPPED:
            self.assertIn(
                "p_role text default null",
                header(sql, "admin_list_login_history"),
            )
            self.assertIn(
                "and (p_role is null or lh.role = p_role)",
                body(sql, "admin_list_login_history"),
            )
            self.assertIn("timestamptz, timestamptz, int, int, text", sql)

    def test_the_limit_is_clamped(self):
        for sql in SHIPPED:
            fn = body(sql, "admin_list_login_history")
            self.assertIn(
                "limit least(greatest(coalesce(p_limit, 10), 1), 100) "
                "offset greatest(coalesce(p_offset, 0), 0)",
                fn,
            )

    def test_the_read_rpc_pages_and_carries_the_total(self):
        # #208: one page of ten by default, an offset, and the total on each row.
        for sql in SHIPPED:
            signature = header(sql, "admin_list_login_history")
            self.assertIn("p_limit int default 10", signature)
            self.assertIn("p_offset int default 0", signature)
            self.assertIn("total_count bigint", signature)
            self.assertIn(
                "count(*) over () as total_count",
                body(sql, "admin_list_login_history"),
            )

    def test_old_rows_are_hidden_by_the_read_rpc(self):
        # #208: the retention window holds even before the prune trigger fires.
        for sql in SHIPPED:
            self.assertIn(
                "and lh.occurred_at >= now() - interval '30 days'",
                body(sql, "admin_list_login_history"),
            )

    def test_the_projection_never_returns_the_auth_user_id(self):
        for sql in SHIPPED:
            self.assertNotIn(
                "user_id", header(sql, "admin_list_login_history")
            )
            self.assertNotIn("user_id", body(sql, "admin_list_login_history"))


class RetentionRpc(unittest.TestCase):
    def test_prune_rpc_is_definer_guarded_and_has_no_window(self):
        for sql in PRUNE_SHIPPED:
            signature = header(sql, "admin_prune_login_history")
            fn = body(sql, "admin_prune_login_history")
            self.assertIn("returns bigint", signature)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)
            # #208: the window is fixed, so there is no parameter to widen it.
            self.assertNotIn("p_retain_days", signature)
            self.assertIn("errcode = '42501'", fn)
            self.assertIn(
                "coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> "
                "'central_admin'", fn)
            self.assertIn("lh.occurred_at < now() - interval '30 days'", fn)

    def test_prune_writes_an_audit_row_inside_the_same_call(self):
        for sql in PRUNE_SHIPPED:
            fn = body(sql, "admin_prune_login_history")
            self.assertIn(
                "insert into public.login_history_prune_audit "
                "(pruned_by, retain_days, deleted_count)", fn)
            self.assertIn("values (auth.uid(), 30, v_deleted)", fn)
            self.assertLess(
                fn.index("get diagnostics v_deleted = row_count"),
                fn.index("insert into public.login_history_prune_audit"),
            )
            self.assertLess(
                fn.index("insert into public.login_history_prune_audit"),
                fn.index("return v_deleted"),
            )

    def test_retention_trigger_prunes_on_write(self):
        # #208: a statement-level trigger removes expired rows on the next write,
        # so record_login_attempt's rate limiting is untouched.
        for sql in PRUNE_SHIPPED:
            signature = header(sql, "prune_login_history_retention")
            fn = body(sql, "prune_login_history_retention")
            self.assertIn("returns trigger", signature)
            self.assertIn("security definer", signature)
            self.assertIn("set search_path = public, pg_temp", signature)
            self.assertIn(
                "delete from public.login_history lh "
                "where lh.occurred_at < now() - interval '30 days'",
                fn,
            )
            self.assertIn("return null", fn)
            self.assertIn(
                "drop trigger if exists login_history_retention_30d "
                "on public.login_history",
                sql,
            )
            self.assertIn(
                "create trigger login_history_retention_30d "
                "after insert on public.login_history for each statement "
                "execute function public.prune_login_history_retention()",
                sql,
            )
            revoke = sql[
                sql.index(
                    "revoke all on function "
                    "public.prune_login_history_retention"
                ):
            ].split(";", 1)[0]
            self.assertIn(
                "from public, anon, authenticated, service_role", revoke
            )

    def test_prune_audit_table_is_private(self):
        for sql in AUDIT_TABLE_SHIPPED:
            self.assertIn(
                "create table if not exists public.login_history_prune_audit ( "
                "id uuid primary key default gen_random_uuid(), "
                "pruned_at timestamptz not null default now(), "
                "pruned_by uuid null references auth.users(id) on delete set null, "
                "retain_days integer not null check (retain_days >= 30), "
                "deleted_count bigint not null check (deleted_count >= 0) )",
                sql,
            )
            self.assertIn(
                "alter table public.login_history_prune_audit enable row level security",
                sql,
            )
            self.assertIn(
                "revoke all on table public.login_history_prune_audit "
                "from public, anon, authenticated",
                sql,
            )
            self.assertNotRegex(
                sql,
                r"grant [a-z, ]+ on (table )?public\.login_history_prune_audit",
            )

    def test_prune_rpc_deletes_and_grants_authenticated_only(self):
        for sql in PRUNE_SHIPPED:
            fn = body(sql, "admin_prune_login_history")
            self.assertIn("delete from public.login_history lh", fn)
            self.assertIn(
                "lh.occurred_at < now() - interval '30 days'", fn)
            self.assertIn("get diagnostics v_deleted = row_count", fn)
            self.assertIn("return v_deleted", fn)
            revoke = sql[sql.index("revoke all on function public.admin_prune_login_history"):].split(";", 1)[0]
            self.assertIn("from public, anon", revoke)
            grant = sql[sql.index("grant execute on function public.admin_prune_login_history"):].split(";", 1)[0]
            self.assertIn("to authenticated", grant)
            self.assertNotIn("anon", grant)


class SchemaMirror(unittest.TestCase):
    def test_ai_service_schema_matches_the_migration(self):
        # Each function is compared with the migration that last replaced it.
        latest = {
            "record_login_attempt": IP_FIRST,
            "admin_list_login_history": PAGINATION,
        }
        for name in FUNCTIONS:
            self.assertEqual(
                header(latest[name], name),
                header(SCHEMA, name),
                f"{name} signature drifted between the migration and schema.sql",
            )
            self.assertEqual(
                body(latest[name], name),
                body(SCHEMA, name),
                f"{name} body drifted between the migration and schema.sql",
            )

    def test_prune_function_matches_the_migration(self):
        name = "admin_prune_login_history"
        for part in (header, body):
            self.assertEqual(
                part(PAGINATION, name),
                part(SCHEMA, name),
                f"{name} drifted between the migration and schema.sql",
            )

    def test_retention_trigger_matches_the_migration(self):
        name = "prune_login_history_retention"
        for part in (header, body):
            self.assertEqual(
                part(PAGINATION, name),
                part(SCHEMA, name),
                f"{name} drifted between the migration and schema.sql",
            )
        # The trigger itself is schema, not a function body.
        self.assertIn(
            "create trigger login_history_retention_30d "
            "after insert on public.login_history for each statement "
            "execute function public.prune_login_history_retention()",
            SCHEMA,
        )


if __name__ == "__main__":
    unittest.main()

-- #154: bucket the anonymous login-history rate limit.
--
-- record_login_attempt capped every anonymous failed write with one shared
-- bucket of 120 rows a minute, so about two requests a second from one source
-- dropped everyone else's failed attempts from the audit log. Each source now
-- has its own bucket:
--
--   10 a minute per account label (lower-cased)
--   30 a minute per client IP, the first x-forwarded-for entry PostgREST passes
--
-- plus a shared ceiling of 1,000 a minute, so a flood that changes both the
-- account name and a forged x-forwarded-for on every request still cannot fill
-- the table. The ceiling is about eight times the old cap, so one source can no
-- longer crowd out the rest.
--
-- Buckets live in a private table keyed by md5 of the label or IP. Stale
-- windows are pruned lazily on the next anonymous failed attempt once they are
-- older than five minutes. Nothing new is written to login_history, and the
-- RPC still returns nothing, so the caller cannot tell whether a row was kept.
-- Signature, grants and the success path are unchanged.

create table if not exists public.login_attempt_buckets (
    bucket text not null,
    window_start timestamptz not null,
    hits integer not null default 0,
    primary key (bucket, window_start)
);

create index if not exists login_attempt_buckets_window_idx
    on public.login_attempt_buckets (window_start);

alter table public.login_attempt_buckets enable row level security;

revoke all on table public.login_attempt_buckets from public, anon, authenticated;

create or replace function public.record_login_attempt(
    p_account text, p_status text,
    p_failure_reason text default null, p_device_info text default ''
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    v_user_id uuid := auth.uid();
    v_role text := 'unknown';
    v_office_id text; v_office text; v_account text; v_device text;
    v_reason text; v_recent bigint;
    v_window timestamptz; v_ip text; v_hits integer;
begin
    v_account := left(btrim(coalesce(p_account, '')), 200);
    v_device := left(btrim(coalesce(p_device_info, '')), 200);
    if p_status is distinct from 'success' then
        if v_user_id is null then
            -- Shared ceiling: a backstop against a flood that rotates every
            -- bucket key, not the everyday limit.
            select count(*) into v_recent from public.login_history lh
             where lh.user_id is null
               and lh.occurred_at > now() - interval '1 minute';
            if v_recent >= 1000 then return; end if;

            v_window := date_trunc('minute', now());
            delete from public.login_attempt_buckets b
             where b.window_start < v_window - interval '5 minutes';

            insert into public.login_attempt_buckets as b (bucket, window_start, hits)
            values ('account:' || md5(lower(v_account)), v_window, 1)
            on conflict (bucket, window_start) do update set hits = b.hits + 1
            returning b.hits into v_hits;
            if v_hits > 10 then return; end if;

            -- PostgREST exposes the request headers as JSON. A missing or
            -- unreadable header just skips the IP bucket.
            begin
                v_ip := left(btrim(split_part(
                    nullif(current_setting('request.headers', true), '')::json
                        ->> 'x-forwarded-for',
                    ',', 1)), 64);
            exception when others then
                v_ip := null;
            end;
            if coalesce(v_ip, '') <> '' then
                insert into public.login_attempt_buckets as b (bucket, window_start, hits)
                values ('ip:' || md5(v_ip), v_window, 1)
                on conflict (bucket, window_start) do update set hits = b.hits + 1
                returning b.hits into v_hits;
                if v_hits > 30 then return; end if;
            end if;
        end if;
        v_reason := case
            when p_failure_reason = 'inactive_office' and v_user_id is null
                then 'auth_error'
            when p_failure_reason in (
                'invalid_credentials', 'inactive_office', 'auth_error'
            ) then p_failure_reason
            else 'auth_error'
        end;
        insert into public.login_history (
            user_id, account_label, office_id, role, status, failure_reason,
            device_info
        ) values (
            null, coalesce(nullif(v_account, ''), 'Unknown account'), null,
            'unknown', 'failed', v_reason, v_device
        );
        return;
    end if;
    if v_user_id is null then return; end if;
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin' then
        v_role := 'central_admin';
        v_account := left(coalesce(nullif(auth.jwt() ->> 'email', ''), v_account), 200);
    else
        select o.id, o.name into v_office_id, v_office from public.offices o
         where o.auth_user_id = v_user_id and o.status = 'active';
        if found then
            v_role := 'office_staff';
            v_account := v_office;
        else
            v_office_id := null;
            v_account := left(coalesce(nullif(v_account, ''), 'Unknown account'), 200);
        end if;
    end if;
    insert into public.login_history (
        user_id, account_label, office_id, role, status, failure_reason,
        device_info
    ) values (
        v_user_id, coalesce(nullif(v_account, ''), 'Unknown account'),
        v_office_id, v_role, 'success', null, v_device
    );
end;
$$;

revoke all on function public.record_login_attempt(text, text, text, text) from public;
grant execute on function public.record_login_attempt(text, text, text, text) to anon, authenticated;

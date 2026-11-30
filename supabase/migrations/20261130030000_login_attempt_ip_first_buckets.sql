-- #182: trust the edge-set client IP, and check the IP bucket before an
-- account bucket in record_login_attempt.
--
-- 1. Which header. Supabase's hosted API sits behind Cloudflare: the project's
--    edge logs carry cf-connecting-ip on every request, and Cloudflare sets that
--    header itself, overwriting any value the client sends. The first
--    x-forwarded-for entry (what #154 read) is whatever the client claims. The
--    right-most entry is no better here: past Cloudflare and the API gateway it
--    is a proxy hop, so unrelated clients would share one bucket. So the RPC now
--    reads cf-connecting-ip, and falls back to the first x-forwarded-for entry
--    only where Cloudflare is absent (local and self-hosted stacks). There the
--    value is forgeable, so the account bucket and the shared ceiling still hold.
--
-- 2. Bucket order. #154 incremented the account bucket before the IP bucket,
--    so a source whose IP bucket was already full still spent the 10-a-minute
--    budget of every account it named. The IP bucket is now checked first, and a
--    bucket only counts attempts that are kept: a full bucket is not
--    incremented, and an attempt the account bucket drops gives its IP slot back.
--
-- Limits (10 per account, 30 per IP, 1,000 shared), the bucket table, the
-- signature, the grants and the success path are unchanged. The RPC still
-- returns nothing, so the caller cannot tell whether a row was kept.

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
    v_window timestamptz; v_headers json; v_ip text;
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

            -- PostgREST exposes the request headers as JSON. Cloudflare's
            -- cf-connecting-ip first; a missing or unreadable header just
            -- skips the IP bucket.
            begin
                v_headers := nullif(current_setting('request.headers', true), '')::json;
                v_ip := left(btrim(coalesce(
                    nullif(btrim(v_headers ->> 'cf-connecting-ip'), ''),
                    split_part(v_headers ->> 'x-forwarded-for', ',', 1)
                )), 64);
            exception when others then
                v_ip := null;
            end;

            -- IP first. A full bucket is left as it is, so it only counts kept rows.
            if coalesce(v_ip, '') <> '' then
                insert into public.login_attempt_buckets as b (bucket, window_start, hits)
                values ('ip:' || md5(v_ip), v_window, 1)
                on conflict (bucket, window_start) do update set hits = b.hits + 1
                 where b.hits < 30;
                if not found then return; end if;
            end if;

            insert into public.login_attempt_buckets as b (bucket, window_start, hits)
            values ('account:' || md5(lower(v_account)), v_window, 1)
            on conflict (bucket, window_start) do update set hits = b.hits + 1
             where b.hits < 10;
            if not found then
                -- The account is capped: give back the IP slot this attempt took.
                if coalesce(v_ip, '') <> '' then
                    update public.login_attempt_buckets b set hits = b.hits - 1
                     where b.bucket = 'ip:' || md5(v_ip) and b.window_start = v_window;
                end if;
                return;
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

-- #155: enforce a server-side retention floor and audit every prune.
--
-- The UI only offers 30/90/180/365 days, but admin_prune_login_history accepted
-- any positive integer, so a crafted call could destroy a far shorter window.
-- The RPC now rejects anything below 30 days, and every successful prune writes
-- the caller, window, deleted count and timestamp to a private audit table.
--
-- The audit table has RLS on and no client grants, so only the SECURITY DEFINER
-- function can write it and no browser role can read it. The admin guard, the
-- fixed search path and the authenticated-only grant are unchanged.

create table if not exists public.login_history_prune_audit (
    id uuid primary key default gen_random_uuid(),
    pruned_at timestamptz not null default now(),
    pruned_by uuid null references auth.users(id) on delete set null,
    retain_days integer not null check (retain_days >= 30),
    deleted_count bigint not null check (deleted_count >= 0)
);

create index if not exists login_history_prune_audit_pruned_at_idx
    on public.login_history_prune_audit (pruned_at desc);

alter table public.login_history_prune_audit enable row level security;

revoke all on table public.login_history_prune_audit
    from public, anon, authenticated, service_role;

create or replace function public.admin_prune_login_history(
    p_retain_days integer default 90
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_deleted bigint;
begin
    -- Same guard as admin_list_login_history: signed-out and non-admin callers
    -- receive one identical 42501 before any retention validation runs.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can prune login history.'
            using errcode = '42501';
    end if;

    -- The UI's floor is 30 days; enforce the same floor server-side so a
    -- crafted call cannot delete a shorter window.
    if p_retain_days is null or p_retain_days < 30 then
        raise exception 'Retention days must be at least 30.'
            using errcode = '22023';
    end if;

    delete from public.login_history lh
     where lh.occurred_at < now() - make_interval(days => p_retain_days);

    get diagnostics v_deleted = row_count;

    -- Written in the same transaction as the delete: if the audit insert
    -- fails, the prune rolls back instead of deleting untraceable rows.
    insert into public.login_history_prune_audit (pruned_by, retain_days, deleted_count)
    values (auth.uid(), p_retain_days, v_deleted);

    return v_deleted;
end;
$$;

revoke all on function public.admin_prune_login_history(integer)
    from public, anon;
grant execute on function public.admin_prune_login_history(integer)
    to authenticated;

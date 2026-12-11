-- Issue #256: a cash item's detail page is visible only to the holding office
-- and the central admin.
--
-- #237 hid cash from public search and browse (match_items_two_tower,
-- match_items_hybrid, match_items, list_public_items) but left
-- get_item_public unchanged. That decision assumed an item id was only
-- reachable from a listing, which no longer showed cash. A stored or shared
-- id still reached the /items/:id page, though, so an anonymous visitor could
-- open a held cash item.
--
-- This migration adds the cash gate to get_item_public: a cash row is
-- returned only to the central admin or to active staff of the item's holding
-- office. Everyone else gets zero rows, the same result the function already
-- returns for a released, resolved, transferred, or disposed item. The #237
-- migration is applied and stays as is.
--
-- The RPC contract is unchanged: same signature, same 12-column OUT list,
-- same language, definer setting, and search path. Only row selection changes.
-- The revoke/grant lines are repeated so the file stands alone.

drop function if exists public.get_item_public(uuid);

create or replace function public.get_item_public (item_id_input uuid)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    image_url text,
    holding_office_id text,
    holding_office_name text,
    counter_hours text,
    office_address text,
    created_at timestamptz,
    received_by_name text
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    select
        items.id,
        items.ref_code,
        case
            when items.is_cash or items.category = 'Cash' then 'Cash'
            when lower(btrim(items.category)) in ('documents / ids', 'document/id') then 'Documents / IDs'
            else items.title
        end as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        case when items.is_cash or items.category = 'Cash' or lower(btrim(items.category)) in ('documents / ids', 'document/id') then null else items.image_url end as image_url,
        items.holding_office_id,
        offices.name as holding_office_name,
        offices.counter_hours,
        offices.address as office_address,
        items.created_at,
        -- US-43: the receiving staff member's name is staff-only. Signed-in
        -- active office staff (or the central admin) see it; anyone else
        -- gets null, so the public page never reveals it.
        case
            when coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin'
                or exists (
                    select 1 from public.offices o
                    where o.id = items.holding_office_id
                      and o.auth_user_id = auth.uid() and o.status = 'active'
                )
            then items.received_by_name
        end as received_by_name
    from public.items
    join public.offices on items.holding_office_id = offices.id
    where items.id = item_id_input
      and items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
      -- [FR-011] A cash row is returned only to the central admin or to active
      -- staff of the holding office; every other caller gets zero rows, the
      -- same as a released item.
      and (
          not (items.is_cash or items.category = 'Cash')
          or coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin'
          or exists (
              select 1 from public.offices o
              where o.id = items.holding_office_id
                and o.auth_user_id = auth.uid() and o.status = 'active'
          )
      );
$$;

revoke all on function public.get_item_public(uuid) from public;
grant execute on function public.get_item_public(uuid)
    to anon, authenticated, service_role;

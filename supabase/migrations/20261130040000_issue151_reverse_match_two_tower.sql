-- Issue #151: port reverse matching to the two-tower index.
--
-- The legacy 0.68 raw-cosine floor on the CLIP-blended `lost_reports.embedding`
-- can only flag reports backed by a photo: a genuine text-only report scores
-- 0.50-0.66 against a held item, inside the CLIP junk band (#147). Public
-- search solved the same problem by scoring each tower separately and applying
-- its own calibrated floor (see `match_items_two_tower` and
-- `web/src/lib/searchItems.js`). Reverse match now does the same:
--
--   * `lost_reports.text_embedding` mirrors `items.text_embedding` (BGE,
--     384-dim), so a text-only report can clear `TEXT_STRONG_FLOOR` (0.75).
--   * `lost_reports.image_embedding` mirrors `items.image_embedding` (CLIP,
--     512-dim), used only when the report and the item both carry an image
--     embedding. Its `IMAGE_STRONG_FLOOR` is 0.82.
--   * The legacy combined vector and its 0.68 floor are no longer scored.
--     Existing open reports are backfilled by
--     `ai-service/backfill_lost_report_embeddings.py`.
--
-- Zero-length vectors cannot reach a floor: every cosine runs through
-- `cosine_similarity_or_null`, which returns null for either side. The same
-- helper and the write-time trigger keep this aligned with the #152 guards.
--
-- Reverse-match alerts still surface only to signed-in staff. Both RPCs remain
-- SECURITY DEFINER with `set search_path = public, pg_temp`, and `anon` is
-- revoked on the match RPC.

alter table public.lost_reports
    add column if not exists text_embedding vector(384),
    add column if not exists image_embedding vector(512);


-- ----------------------------------------------------------------------------
-- Zero-norm guard for the new columns: a report may now carry three vectors.
-- ----------------------------------------------------------------------------
create or replace function public.reject_zero_norm_embeddings()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
    if new.embedding is not null and vector_norm(new.embedding) = 0 then
        raise exception 'A zero-length embedding cannot be stored on %.', tg_table_name
            using errcode = '22023';
    end if;
    if tg_table_name in ('items', 'lost_reports') then
        if (new.text_embedding is not null and vector_norm(new.text_embedding) = 0)
           or (new.image_embedding is not null and vector_norm(new.image_embedding) = 0) then
            raise exception 'A zero-length embedding cannot be stored on %.', tg_table_name
                using errcode = '22023';
        end if;
    end if;
    return new;
end;
$$;
revoke all on function public.reject_zero_norm_embeddings()
    from public, anon, authenticated, service_role;

drop trigger if exists lost_reports_reject_zero_norm_embeddings on public.lost_reports;
create trigger lost_reports_reject_zero_norm_embeddings
    before insert or update of embedding, text_embedding, image_embedding
    on public.lost_reports
    for each row execute function public.reject_zero_norm_embeddings();


-- ----------------------------------------------------------------------------
-- Reverse-match RPC: per-modality floors instead of one raw-cosine floor.
-- ----------------------------------------------------------------------------
create or replace function public.match_lost_reports (
    item_id         uuid,
    match_threshold float default null,
    match_count     int   default 5
)
returns table (
    lost_report_id uuid,
    ref_code       text,
    description    text,
    image_url      text,
    area_route     text,
    date_lost      date,
    contact_info   text,
    similarity     float
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    with candidates as (
        select
            lr.id as lost_report_id,
            lr.ref_code,
            lr.description,
            lr.image_url,
            lr.area_route,
            lr.date_lost,
            lr.contact_info,
            public.cosine_similarity_or_null(
                items.text_embedding, lr.text_embedding
            ) as text_similarity,
            public.cosine_similarity_or_null(
                items.image_embedding, lr.image_embedding
            ) as image_similarity
        from public.items
        cross join public.lost_reports lr
        where items.id = item_id
          -- An item that has left custody is no longer a match target. Empty
          -- result, never an error. A paid-out cash reward is as terminal as a
          -- release (US-34).
          and items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
          and lr.status = 'open'
          and lr.closed_at is null
          and not exists (
              select 1 from public.dismissed_matches dm
              where dm.item_id = items.id and dm.lost_report_id = lr.id
          )
    ),
    scored as (
        select
            candidates.*,
            greatest(text_similarity, image_similarity) as similarity
        from candidates
    )
    select
        lost_report_id,
        ref_code,
        description,
        image_url,
        area_route,
        date_lost,
        contact_info,
        similarity
    from scored
    -- The search side's calibrated floors. Text and image towers are not on the
    -- same scale, so each modality clears its own floor; a row qualifies on
    -- either signal. Both null (no comparable vector) fails the comparison.
    where (text_similarity >= 0.75 or image_similarity >= 0.82)
      -- A caller may raise the bar on the winning score; null leaves the
      -- calibrated per-modality floors in charge.
      and similarity >= coalesce(match_threshold, 0)
    order by similarity desc
    -- Clamp server-side: a null or oversized match_count cannot widen the
    -- result past the intended 1..25 contact rows.
    limit least(greatest(coalesce(match_count, 5), 1), 25);
$$;

revoke all on function public.match_lost_reports(uuid, double precision, integer)
    from public, anon;
grant execute on function public.match_lost_reports(uuid, double precision, integer)
    to authenticated;


-- ----------------------------------------------------------------------------
-- Lost-report submit: write the per-modality vectors alongside the legacy one.
-- The signature gains two parameters, so the old callable shape is dropped.
-- ----------------------------------------------------------------------------
drop function if exists public.submit_lost_report(text, text, date, text, text, vector);

create or replace function public.submit_lost_report(
    p_description     text,
    p_area_route      text,
    p_date_lost       date,
    p_contact_info    text default null,
    p_image_url       text default null,
    p_embedding       vector(512) default null,
    p_text_embedding  vector(384) default null,
    p_image_embedding vector(512) default null
)
returns table (ref_code text, close_key text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code  text;
    v_close_key text;
begin
    if p_description is null or btrim(p_description) = '' then
        raise exception 'A description is required.' using errcode = '22023';
    end if;
    if p_area_route is null or btrim(p_area_route) = '' then
        raise exception 'An area or route is required.' using errcode = '22023';
    end if;
    if p_date_lost is null then
        raise exception 'A date is required.' using errcode = '22023';
    end if;
    if p_date_lost > (now() at time zone 'Asia/Manila')::date then
        raise exception 'The date cannot be in the future.' using errcode = '22023';
    end if;
    if p_embedding is null then
        raise exception 'An embedding is required.' using errcode = '22023';
    end if;

    insert into public.lost_reports
        (description, area_route, date_lost, contact_info, image_url,
         embedding, text_embedding, image_embedding)
    values
        (btrim(p_description),
         btrim(p_area_route),
         p_date_lost,
         nullif(btrim(coalesce(p_contact_info, '')), ''),
         nullif(btrim(coalesce(p_image_url, '')), ''),
         p_embedding,
         p_text_embedding,
         p_image_embedding)
    returning lost_reports.ref_code, lost_reports.close_key
      into v_ref_code, v_close_key;

    return query select v_ref_code, v_close_key;
end;
$$;

revoke all on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
) from public;
grant execute on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
) to anon, authenticated;

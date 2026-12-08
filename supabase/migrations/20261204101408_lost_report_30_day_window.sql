-- ============================================================================
-- Lost reports: only accept a date lost within the past 30 days (#189).
--
-- submit_lost_report rejected future dates but accepted any past date. The
-- window is now [today - 30, today] on the Asia/Manila calendar, inclusive at
-- both ends, so a request that bypasses the form is still rejected. The
-- signature, return type and grants are unchanged.
-- ============================================================================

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
    if p_date_lost < (now() at time zone 'Asia/Manila')::date - 30 then
        raise exception 'The date cannot be more than 30 days ago.' using errcode = '22023';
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

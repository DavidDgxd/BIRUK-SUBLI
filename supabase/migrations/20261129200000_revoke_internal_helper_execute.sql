-- #168: lock internal helpers away from client roles.
--
-- Supabase's pg_default_acl grants EXECUTE on new public functions directly to
-- anon, authenticated and service_role. `revoke ... from public` removes only
-- the PUBLIC grant, so every internal helper and trigger function needs the
-- explicit role list. Client-callable RPCs keep their grants and reach these
-- helpers through SECURITY DEFINER (owner postgres).

revoke all on function public.touch_search_synonyms()
    from public, anon, authenticated, service_role;
revoke all on function public.normalize_search_synonyms()
    from public, anon, authenticated, service_role;
revoke all on function public.calculate_cash_reward_date()
    from public, anon, authenticated, service_role;
revoke all on function public.cosine_similarity_or_null(vector, vector)
    from public, anon, authenticated, service_role;
revoke all on function public.reject_zero_norm_embeddings()
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_kind(text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_title(text, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_image_url(text, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_search_text(text, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_similarity(float, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_image_similarity(float, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.search_tokens(text)
    from public, anon, authenticated, service_role;

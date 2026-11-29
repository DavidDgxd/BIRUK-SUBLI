# Project conventions

## Database / Security

- Supabase grants `EXECUTE` on new `public` functions directly to `anon`,
  `authenticated`, and `service_role` through `pg_default_acl`. `REVOKE ...
  FROM PUBLIC` alone does **not** remove those role grants.
- Every internal helper or trigger function that is not a client-callable RPC
  (for example `cosine_similarity_or_null`, `reject_zero_norm_embeddings`,
  `mask_public_kind`, `mask_public_similarity`, `mask_public_title`,
  `mask_public_image_url`, `mask_public_search_text`,
  `mask_public_image_similarity`, `search_tokens`,
  `calculate_cash_reward_date`, `touch_search_synonyms`,
  `normalize_search_synonyms`) must explicitly run:

  ```sql
  REVOKE ALL ON FUNCTION public.<helper>(<arg_types>)
    FROM PUBLIC, anon, authenticated, service_role;
  ```

- Client-callable RPCs keep their `EXECUTE` grants. `SECURITY DEFINER` public
  RPCs reach internal helpers as the function owner (`postgres`), so revoking
  the helper from client roles does not break them.
- Mirror every SQL migration change in `ai-service/supabase/schema.sql`.

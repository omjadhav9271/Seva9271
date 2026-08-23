/* Seva — Saathi: the dimension LABELS become public, the weights stay private.

   /trust is a page you read BEFORE you sign up — that is most of its job. It answers "what will I
   be judged on, and what does it take to climb" for somebody deciding whether to become a runner
   at all, and a page that redirects to sign-in cannot answer that.

   Two ways to serve it. Restate the eight dimensions as prose in the page, or let anon read them.
   Prose drifts: the form asks whatever `errand_review_dimensions` says, the page says whatever it
   said the day it was written, and the first edit to a help text makes the public promise and the
   actual question disagree — silently, because nothing compares them. So the table becomes the one
   source, and the page renders it.

   🔴 THE SPLIT SURVIVES INTACT. `weight` is granted to nobody, exactly as in 20260831120000 — anon
   gains the same five columns `authenticated` already had, and not the sixth. `runner_tier_levels`
   needed nothing: it was made anon-readable when it was created, on the same reasoning ("a ladder
   nobody can see motivates nobody"). */

DROP POLICY IF EXISTS "read_errand_dimensions" ON errand_review_dimensions;
CREATE POLICY "read_errand_dimensions" ON errand_review_dimensions
  FOR SELECT TO anon, authenticated USING (true);

-- Column-level, computed rather than listed: a column added later is included, and `weight` is
-- excluded by name. Same shape as the grant in 20260831120000, now for both roles.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'errand_review_dimensions'
    AND column_name <> 'weight';
  EXECUTE 'REVOKE SELECT ON public.errand_review_dimensions FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errand_review_dimensions TO anon, authenticated', cols);
END $$;

-- Writes stay shut for both roles; only the migration seeds this table.
REVOKE INSERT, UPDATE, DELETE ON errand_review_dimensions FROM anon, authenticated;

/* The two halves, asserted in the same block so neither can be fixed by breaking the other. */
DO $$
BEGIN
  IF has_column_privilege('anon', 'public.errand_review_dimensions', 'weight', 'SELECT')
     OR has_column_privilege('authenticated', 'public.errand_review_dimensions', 'weight', 'SELECT') THEN
    RAISE EXCEPTION 'the review weights became readable — the formula is exposed';
  END IF;

  IF NOT has_column_privilege('anon', 'public.errand_review_dimensions', 'label', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.errand_review_dimensions', 'help', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.errand_review_dimensions', 'direction', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.errand_review_dimensions', 'sort_order', 'SELECT') THEN
    RAISE EXCEPTION '/trust cannot be read signed out — the dimensions are still private';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.errand_review_dimensions', 'label', 'SELECT') THEN
    RAISE EXCEPTION 'the rating form lost its labels';
  END IF;

  IF has_table_privilege('anon', 'public.errand_review_dimensions', 'INSERT')
     OR has_table_privilege('anon', 'public.errand_review_dimensions', 'UPDATE') THEN
    RAISE EXCEPTION 'anon can write the review dimensions';
  END IF;

  -- The ladder was already public; confirm it, since /trust renders it from the same page.
  IF NOT has_table_privilege('anon', 'public.runner_tier_levels', 'SELECT') THEN
    RAISE EXCEPTION 'the tier ladder is not publicly readable';
  END IF;
END $$;

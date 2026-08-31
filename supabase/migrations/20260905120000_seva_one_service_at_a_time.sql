/* Seva — the catalogue ships ONE SERVICE AT A TIME.

   Run AFTER 20260904120000_seva_errand_receipts.sql.

   WHY THIS EXISTS
   ───────────────
   `service_categories` holds 26 rows, and /services rendered all 26. But exactly ONE of them is a
   service Seva can actually deliver end to end today: Saathi / Errand Runner — the only category
   with a decided engagement model (`lead`, 20260828120000), the only one with a flow of its own
   (/services/saathi), the only one with dispatch, runner tiers and trust wired up. The other 25
   are an undecided catalogue: real rows, real seeded providers, no decided money model and no
   built flow. Offering all 26 to a customer advertises 25 services the product does not sell yet.

   So the catalogue gets a launch switch, and it is DATA rather than a constant in the client:
   turning the next service on is an admin click on /admin/categories, not an edit and a deploy.
   That is the whole point — services get added gradually, and each addition should cost as close
   to nothing as possible.

   🔴 WHAT is_live IS NOT. It is CATALOGUE VISIBILITY, not a gate on anything that works:

     · every one of the 1,085 approved providers stays listed, rankable and bookable on /providers
     · every in-flight booking, payment, review and dispute is untouched
     · nothing in RLS, the booking transition function, escrow or the fee path reads this column

   That distinction is load-bearing and this codebase has been bitten by its absence before —
   /admin/categories already carries the warning that greying out a live category on the customer
   side "would strand its providers and any in-flight booking". Hiding a category from the
   DIRECTORY strands nobody: it stops Seva advertising a trade it cannot yet stand behind, while
   everyone already inside that trade carries on. If a future change wants to gate BOOKING on
   is_live, that is a separate decision with migrations of its own.

   A new category created through admin_create_category is born hidden (DEFAULT false) — which is
   the honest default: adding a row to the catalogue is not the same act as launching it.
*/

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) THE FLAG. NOT NULL with a DEFAULT of false, so the 25 unlaunched categories need no
--    backfill and every future insert starts hidden. Saathi is switched on by name, not by
--    "the one with an engagement_model": those two facts are independent on purpose — a category
--    can have its money model decided months before its flow is built, and deciding a model must
--    never publish a service by side effect.
ALTER TABLE service_categories ADD COLUMN IF NOT EXISTS is_live boolean NOT NULL DEFAULT false;

UPDATE service_categories SET is_live = true WHERE slug = 'saathi';

COMMENT ON COLUMN service_categories.is_live IS
  'Does the customer-facing catalogue offer this service yet? false = hidden from /services, the '
  'footer, the home page count and the become-a-provider picker. VISIBILITY ONLY: providers in a '
  'hidden category stay listed, searchable and bookable on /providers, and no booking, payment or '
  'RLS path reads this column. Flipped by admin_set_category_live from /admin/categories.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) LAUNCHING A SERVICE IS AN ADMIN ACT, and a reversible one.
--    Reversible matters as much here as it does for the engagement model: the first thing you do
--    after switching a service on is watch it, and a switch you cannot walk back is one nobody
--    dares to use.
CREATE OR REPLACE FUNCTION public.admin_set_category_live(p_id uuid, p_live boolean)
RETURNS service_categories LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE c service_categories;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  IF p_live IS NULL THEN RAISE EXCEPTION 'a category is either live or it is not — pass true or false'; END IF;

  UPDATE service_categories SET is_live = p_live WHERE id = p_id RETURNING * INTO c;
  IF c.id IS NULL THEN RAISE EXCEPTION 'category not found'; END IF;
  RETURN c;
END; $fn$;
REVOKE EXECUTE ON FUNCTION public.admin_set_category_live(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_category_live(uuid, boolean) TO authenticated; -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) HOW MANY PEOPLE ACTUALLY DO EACH TRADE — one query instead of 26, and correct for the first
--    time.
--
--    lib/categories.ts fired one head-count per category filtered on service_providers.category_id
--    alone, and wrote down that the fix, when it was needed, was "a public category_counts() RPC
--    mirroring city_anchors()". It is needed now, for a reason the fan-out could not have fixed:
--    THE COUNT WAS WRONG FOR SAATHI. A runner is a provider whose PRIMARY category is Saathi *or*
--    who offers it as a secondary service through provider_services — that is precisely what
--    my_runner_id() checks. Counting primaries only returns 0 for Saathi, so the single tile on a
--    one-service catalogue would have read "None yet" while an approved runner sat in the table.
--
--    SECURITY INVOKER (the default), deliberately: both tables it reads are already
--    SELECT USING (true) to anon, so a definer here would buy nothing and would have to be audited
--    for what it lets past. It returns counts and slugs — no PII, nothing a row read cannot give.
CREATE OR REPLACE FUNCTION public.category_provider_counts()
RETURNS TABLE (category_id uuid, slug text, providers bigint)
LANGUAGE sql STABLE SET search_path = public AS $fn$
  SELECT c.id, c.slug, COALESCE(x.n, 0)
  FROM service_categories c
  LEFT JOIN (
    SELECT cid, count(*) AS n FROM (
      -- primary trade
      SELECT sp.category_id AS cid, sp.id AS pid
        FROM service_providers sp
       WHERE sp.status = 'approved' AND sp.category_id IS NOT NULL
      UNION  -- not UNION ALL: a provider whose primary trade is ALSO listed in provider_services
             -- is one person, and must be counted once
      -- also offered
      SELECT ps.category_id, sp.id
        FROM provider_services ps
        JOIN service_providers sp ON sp.id = ps.provider_id
       WHERE sp.status = 'approved'
    ) u GROUP BY cid
  ) x ON x.cid = c.id;
$fn$;
GRANT EXECUTE ON FUNCTION public.category_provider_counts() TO anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) ASSERT THE THINGS THAT SILENTLY BREAK.
--
--    (a) is_live must be SELECTable by anon and authenticated, or the catalogue reads it as
--        undefined and shows either everything or nothing. service_categories carries a
--        TABLE-level grant so this is automatic — but that is exactly what was assumed about
--        service_providers.trust_tier, which shipped unreadable for a release (20260813120000).
--    (b) Exactly one category is live, and it is Saathi. If the UPDATE matched nothing (a renamed
--        slug), the catalogue would ship EMPTY and this migration would have said nothing.
--    (c) anon must not be able to launch a service. Supabase's ALTER DEFAULT PRIVILEGES grants
--        EXECUTE on new functions to anon, and REVOKE ... FROM PUBLIC does not remove a direct
--        role grant — hence the explicit REVOKE above, proved here.
--    (d) The counts RPC must be reachable by a signed-out visitor, since /services is read before
--        anything else.
DO $assert$
DECLARE n_live int; n_saathi int;
BEGIN
  IF NOT has_column_privilege('anon', 'public.service_categories', 'is_live', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.service_categories', 'is_live', 'SELECT')
  THEN
    RAISE EXCEPTION 'is_live is not readable — add GRANT SELECT (is_live) ON service_categories TO anon, authenticated';
  END IF;

  SELECT count(*) INTO n_live   FROM service_categories WHERE is_live;
  SELECT count(*) INTO n_saathi FROM service_categories WHERE is_live AND slug = 'saathi';
  IF n_live <> 1 OR n_saathi <> 1 THEN
    RAISE EXCEPTION 'expected exactly one live category (saathi); found % live, of which % is saathi', n_live, n_saathi;
  END IF;

  IF has_function_privilege('anon', 'public.admin_set_category_live(uuid, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can still launch a service — the REVOKE did not take';
  END IF;

  IF NOT has_function_privilege('anon', 'public.category_provider_counts()', 'EXECUTE') THEN
    RAISE EXCEPTION 'category_provider_counts() is not readable by anon — the /services counts would vanish';
  END IF;
END $assert$;

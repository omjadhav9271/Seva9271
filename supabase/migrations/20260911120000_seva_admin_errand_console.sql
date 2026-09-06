/* Seva — Saathi: the admin console could not see the only service that is live.

   WHY THIS EXISTS, STATED PLAINLY. Dispatch notified nobody for the entire life of the database
   (20260909120000) and there was no screen anywhere that would have shown it. The console covers
   disputes, provider applications and categories — all well built, all about the escrow flow —
   and holds nothing at all about errands: no list, no dispatch health, no stuck or expired view,
   no fee ledger, no way to intervene. A bug that lives in the gap between "the cron job succeeded"
   and "a customer got a runner" is invisible until someone thinks to run a query by hand.

   So: two read-only functions that answer the two questions an operator actually has on a launch
   morning — is the market clearing, and is anybody being told about the work.

   READ-ONLY BY DESIGN. No admin write path for errands ships here. Reassigning or force-settling
   someone else's errand touches money Seva does not hold and consent it does not have; if that is
   ever needed it should arrive as its own considered thing, with its own audit trail, not as a
   convenience bolted onto a dashboard. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Is the market clearing?
--
-- Fill rate is the number that matters for a marketplace: of the errands people actually posted,
-- how many found somebody. Everything else here exists to explain a bad one.
CREATE OR REPLACE FUNCTION public.admin_errand_health(p_days int DEFAULT 7)
RETURNS TABLE (
  posted_total        int,
  open_now            int,
  in_flight           int,
  settled             int,
  expired_unfilled    int,
  cancelled_by_runner int,
  cancelled_by_customer int,
  fill_rate           numeric,
  median_accept_secs  int,
  never_told_anyone   int,
  fees_accrued        numeric,
  eligible_runners    int,
  runners_without_upi int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_since timestamptz := now() - make_interval(days => GREATEST(1, COALESCE(p_days, 7)));
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;

  RETURN QUERY
  WITH e AS (SELECT * FROM errands WHERE created_at >= v_since),
  counts AS (
    SELECT
      count(*)::int AS posted_total,
      count(*) FILTER (WHERE status = 'posted')::int AS open_now,
      count(*) FILTER (WHERE status IN ('accepted','in_progress','completed'))::int AS in_flight,
      count(*) FILTER (WHERE status = 'settled')::int AS settled,
      count(*) FILTER (WHERE status = 'expired')::int AS expired_unfilled,
      COALESCE(sum(platform_fee), 0) AS fees_accrued
    FROM e
  ),
  cancels AS (
    /* Told apart by WHO, because they mean opposite things. A runner cancelling now returns the
       errand to the pool (20260910120000), so it is a supply-reliability signal; a customer
       cancelling is demand changing its mind. Averaging them hides both. */
    SELECT
      count(*) FILTER (WHERE ev.actor_role = 'runner'
                         AND ev.meta->>'event' = 'runner_abandoned')::int AS by_runner,
      count(*) FILTER (WHERE ev.actor_role = 'customer' AND ev.to_status = 'cancelled')::int AS by_customer
    FROM errand_events ev JOIN e ON e.id = ev.errand_id
  ),
  accept AS (
    SELECT percentile_cont(0.5) WITHIN GROUP (
             ORDER BY EXTRACT(EPOCH FROM (accepted_at - created_at))) AS med
      FROM e WHERE accepted_at IS NOT NULL
  ),
  silent AS (
    /* 🔴 THE NUMBER THIS WHOLE FILE EXISTS FOR. Errands where every wave that ran reached nobody.
       Had this been on a screen, the dispatch bug would have read 100% on day one instead of
       hiding behind a cron job that reported success every minute for weeks. */
    SELECT count(*)::int AS n FROM e
     WHERE NOT EXISTS (SELECT 1 FROM errand_dispatch_attempts a
                        WHERE a.errand_id = e.id AND a.runners_told > 0)
  ),
  supply AS (
    SELECT
      count(*)::int AS eligible,
      count(*) FILTER (WHERE sp.upi_vpa IS NULL)::int AS no_upi
    FROM service_providers sp
    WHERE sp.status = 'approved' AND sp.is_available AND sp.geo IS NOT NULL
      AND (sp.category_id = public.saathi_category_id()
           OR EXISTS (SELECT 1 FROM provider_services ps
                       WHERE ps.provider_id = sp.id AND ps.category_id = public.saathi_category_id()))
  )
  SELECT c.posted_total, c.open_now, c.in_flight, c.settled, c.expired_unfilled,
         x.by_runner, x.by_customer,
         CASE WHEN c.posted_total = 0 THEN 0
              ELSE round(100.0 * (c.settled + c.in_flight) / c.posted_total, 1) END,
         COALESCE(a.med, 0)::int,
         s.n, c.fees_accrued, sup.eligible, sup.no_upi
    FROM counts c, cancels x, accept a, silent s, supply sup;
END; $$;
REVOKE ALL ON FUNCTION public.admin_errand_health(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_errand_health(int) TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) The errands themselves, with the one fact that explains a stuck one.
--
-- No addresses and no phone numbers. An admin resolving a dispute reaches those through
-- errand_location()/errand_contact(), which record that they looked; a list view is browsing, and
-- browsing should not hand over every customer's home address in one query.
CREATE OR REPLACE FUNCTION public.admin_errand_list(
  p_status text DEFAULT NULL, p_limit int DEFAULT 50
) RETURNS TABLE (
  id uuid, title text, status text, errand_fee numeric, goods_estimate numeric,
  platform_fee numeric, pickup_pincode text,
  customer_name text, runner_name text,
  runners_told int, waves_run int, widest_radius_km double precision,
  created_at timestamptz, accepted_at timestamptz, age_mins int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;

  RETURN QUERY
    SELECT e.id, e.title, e.status, e.errand_fee, e.goods_estimate, e.platform_fee,
           e.pickup_pincode,
           p.full_name,
           sp.business_name,
           COALESCE((SELECT sum(a.runners_told)::int FROM errand_dispatch_attempts a
                      WHERE a.errand_id = e.id), 0),
           COALESCE((SELECT count(*)::int FROM errand_dispatch_attempts a
                      WHERE a.errand_id = e.id), 0),
           COALESCE((SELECT max(w.radius_km) FROM errand_dispatch_attempts a
                       JOIN errand_dispatch_waves w ON w.wave = a.wave
                      WHERE a.errand_id = e.id), 0)::double precision,
           e.created_at, e.accepted_at,
           (EXTRACT(EPOCH FROM (now() - e.created_at)) / 60)::int
      FROM errands e
      LEFT JOIN profiles p ON p.id = e.customer_id
      LEFT JOIN service_providers sp ON sp.id = e.runner_id
     WHERE (p_status IS NULL OR e.status = p_status)
     ORDER BY e.created_at DESC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
END; $$;
REVOKE ALL ON FUNCTION public.admin_errand_list(text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_errand_list(text, int) TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Assertions.
DO $$
DECLARE v_ok boolean;
BEGIN
  IF has_function_privilege('anon', 'public.admin_errand_health(int)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.admin_errand_list(text,int)', 'EXECUTE') THEN
    RAISE EXCEPTION 'an admin errand function is executable by anon';
  END IF;

  -- The list must not carry an address or a phone: this is a browsing surface.
  SELECT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'admin_errand_list'
      AND (prosrc LIKE '%pickup_address%' OR prosrc LIKE '%p.phone%' OR prosrc LIKE '%upi_vpa%')
  ) INTO v_ok;
  IF v_ok THEN RAISE EXCEPTION 'admin_errand_list exposes an address, phone or payment handle'; END IF;
END $$;

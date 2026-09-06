/* The console's day filter moved the summary tiles and not the list beneath them, so "Last 7 days"
   sat above errands 198 hours old and the two halves of one screen disagreed about what period
   they were describing. The window belongs to the page, not to half of it.

   DROP rather than CREATE OR REPLACE: adding a defaulted parameter creates an overload PostgREST
   resolves by guessing, and this function is days old with exactly one caller, so replacing it
   outright is cheaper than living with the ambiguity. */
DROP FUNCTION IF EXISTS public.admin_errand_list(text, int);

CREATE OR REPLACE FUNCTION public.admin_errand_list(
  p_status text DEFAULT NULL, p_limit int DEFAULT 50, p_days int DEFAULT 7
) RETURNS TABLE (
  id uuid, title text, status text, errand_fee numeric, goods_estimate numeric,
  platform_fee numeric, pickup_pincode text,
  customer_name text, runner_name text,
  runners_told int, waves_run int, widest_radius_km double precision,
  created_at timestamptz, accepted_at timestamptz, age_mins int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_since timestamptz := now() - make_interval(days => GREATEST(1, COALESCE(p_days, 7)));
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
     WHERE e.created_at >= v_since
       AND (p_status IS NULL OR e.status = p_status)
     ORDER BY e.created_at DESC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
END; $$;
REVOKE ALL ON FUNCTION public.admin_errand_list(text, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_errand_list(text, int, int) TO authenticated;  -- is_admin() inside

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.admin_errand_list(text,int,int)', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_errand_list is executable by anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'admin_errand_list'
              AND (prosrc LIKE '%pickup_address%' OR prosrc LIKE '%p.phone%' OR prosrc LIKE '%upi_vpa%')) THEN
    RAISE EXCEPTION 'admin_errand_list exposes an address, phone or payment handle';
  END IF;
END $$;

/* PROPOSED — not applied. Move to supabase/migrations/ with a fresh timestamp once approved.

   Seva — errand dispatch ranks by a distance + reputation blend instead of reputation-then-distance.
   Backlog G2. Evidence: the location lab (scripts/lab-location.mjs) on example-dense.json — wave 1
   (5 km, cap 10) went to ten runners on a 3.9 km ring rated 4.7–4.9, and the 4.1★ runner 270 m
   from the pickup waited for wave 2. Only the ORDER BY changes; every filter, the cap, the log,
   the attempts row and the event are identical to 20260919120000. The anchor is still
   COALESCE(e.pickup_geo, e.drop_geo) in exactly two places (filter + ordering), which that
   migration's guard asserts. */

CREATE OR REPLACE FUNCTION public.dispatch_errand_wave(p_errand_id uuid, p_wave int)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE e errands; w errand_dispatch_waves; v_saathi uuid; n int := 0; r RECORD; v_custody numeric;
BEGIN
  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND OR e.status <> 'posted' OR e.expires_at <= now() THEN RETURN 0; END IF;
  SELECT * INTO w FROM errand_dispatch_waves WHERE wave = p_wave;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_saathi := public.saathi_category_id();
  v_custody := public.errand_custody(e.goods_estimate, e.prepaid_goods);

  FOR r IN
    SELECT sp.id, sp.user_id
      FROM service_providers sp
     WHERE sp.status = 'approved'
       AND sp.is_available
       AND sp.geo IS NOT NULL
       AND sp.user_id <> e.customer_id                    -- never your own errand
       AND (sp.category_id = v_saathi
            OR EXISTS (SELECT 1 FROM provider_services ps
                        WHERE ps.provider_id = sp.id AND ps.category_id = v_saathi))
       -- The radius is the point of a wave. NO NULL ESCAPE: an errand we could not place reaches
       -- nobody rather than everybody. See 20260906120000's header.
       AND ST_DWithin(sp.geo, COALESCE(e.pickup_geo, e.drop_geo), w.radius_km * 1000)
       AND (NOT w.top_only OR COALESCE(sp.trust_tier, 1) >= 2 OR COALESCE(sp.reputation_score, 0) >= 4.0)
       AND public.errand_within_goods_limit(sp.id, v_custody)
       AND sp.upi_vpa IS NOT NULL                          -- accept_errand would refuse them
       AND NOT EXISTS (SELECT 1 FROM errand_dispatch_log d
                        WHERE d.errand_id = e.id AND d.runner_id = sp.id)
     -- Blend, not a lexicographic sort. Reputation-first let ten 4.7★ runners 3.9 km away fill
     -- wave 1 ahead of a 4.1★ runner 270 m from the pickup (scripts/lab/scenarios/example-dense.json).
     -- Same shape as search_providers' match_score, with a tighter 2 km decay: an errand is
     -- walked or ridden to, so a few hundred metres matters more than it does for a booking.
     ORDER BY ( 0.45 * exp(-(ST_Distance(sp.geo, COALESCE(e.pickup_geo, e.drop_geo)) / 1000) / 2.0)
              + 0.40 * (COALESCE(sp.reputation_score, 0) / 5.0)
              + 0.05 * (COALESCE(sp.trust_tier, 1) / 3.0) ) DESC,
              sp.id
     LIMIT w.max_runners
  LOOP
    INSERT INTO errand_dispatch_log (errand_id, runner_id, wave) VALUES (e.id, r.id, p_wave)
    ON CONFLICT DO NOTHING;
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (r.user_id, 'Errand near you',
            '"' || e.title || '" — ₹' || trim_scale(e.errand_fee) || ' fee' ||
            CASE WHEN v_custody > 0 THEN ', ₹' || trim_scale(v_custody) || ' of goods'
                 WHEN e.prepaid_goods THEN ', nothing to pay for'
                 ELSE '' END || '.',
            'info', '/services/saathi/runner');
    n := n + 1;
  END LOOP;

  -- Every wave that RAN is recorded, including one that reached nobody (20260909120000).
  INSERT INTO errand_dispatch_attempts (errand_id, wave, runners_told)
  VALUES (e.id, p_wave, n)
  ON CONFLICT (errand_id, wave) DO UPDATE
    SET runners_told = errand_dispatch_attempts.runners_told + EXCLUDED.runners_told;

  IF n > 0 THEN
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_role, meta)
    VALUES (e.id, e.status, e.status, 'system',
            jsonb_build_object('event', 'dispatch', 'wave', p_wave,
                               'radius_km', w.radius_km, 'runners', n));
  END IF;
  RETURN n;
END; $$;
REVOKE ALL ON FUNCTION public.dispatch_errand_wave(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_errand_wave(uuid, int) TO service_role;

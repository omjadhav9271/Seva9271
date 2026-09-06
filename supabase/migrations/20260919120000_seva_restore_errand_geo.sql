/* Seva — Saathi: restoring the geo logic I clobbered, and the coordinate grant I opened.
 *
 * WHAT HAPPENED. 20260909120000 and 20260916120000 both needed to change post_errand,
 * dispatch_errand_wave and open_errands. CREATE OR REPLACE cannot patch a body, so each had to be
 * restated whole — and I restated them from 20260830120000, the version I happened to be reading,
 * without checking whether anything had replaced it since. Two migrations had:
 * 20260906120000 (device fix / pincode resolution / refuse the placeless) and 20260907120000
 * (anchor on whichever end we could place). Both were silently reverted.
 *
 * Found by `scripts/verify-saathi.mjs`, which failed 11 assertions in its position sections and
 * said exactly what was wrong. Nothing else caught it: typecheck, build and every browser check
 * passed, because a placeless errand is only wrong if you look at where it went.
 *
 * WHAT WAS LOST, precisely:
 *   · post_errand — device-fix-vs-pincode resolution, half-a-coordinate clearing, the refusal of
 *     an errand we cannot place at all, drop-end anchoring, and both *_geo_source columns.
 *   · dispatch_errand_wave — COALESCE(pickup_geo, drop_geo) anchoring, and I reintroduced the
 *     `e.pickup_geo IS NULL OR` null escape that 20260906120000 exists to have killed. That is the
 *     bug where an unplaceable errand is broadcast to EVERY runner regardless of radius.
 *   · open_errands — the same anchor, in both the filter and the distance it displays.
 *
 * AND A GRANT. 20260916120000 regenerated the errands column grant from an exclusion list, and the
 * list did not name `drop_geo`. A raw coordinate column became selectable by `authenticated` —
 * precisely what 20260907120000's own guard forbids. The grant is rebuilt here from a list that
 * names every coordinate column, and the assertions at the bottom now run on every future
 * migration touching this file rather than only when 20260907120000 replays.
 *
 * THE LESSON, restated because I wrote it down mid-session and then re-committed the same error
 * two commits earlier than I realised: restating a function means fetching the CURRENT definition,
 * not the one in the migration you are reading. `grep -l "FUNCTION public.<name>" the migrations directory`
 * before touching any of these, and run verify-saathi.mjs after.
 */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The grant, rebuilt from a list that names every coordinate.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'errands'
     AND column_name NOT IN (
       -- addresses
       'pickup_address','drop_address',
       -- coordinates, in every form they are stored in
       'pickup_lat','pickup_lng','drop_lat','drop_lng','pickup_geo','drop_geo');
  EXECUTE 'REVOKE SELECT ON public.errands FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errands TO authenticated', cols);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) post_errand — 20260907120000's body, with this session's two additions layered on.
DROP FUNCTION IF EXISTS public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision,timestamptz,boolean);

CREATE OR REPLACE FUNCTION public.post_errand(
  p_title text, p_description text, p_errand_fee numeric,
  p_goods_estimate numeric DEFAULT 0,
  p_pickup_address text DEFAULT NULL, p_pickup_pincode text DEFAULT NULL,
  p_pickup_lat double precision DEFAULT NULL, p_pickup_lng double precision DEFAULT NULL,
  p_drop_address text DEFAULT NULL, p_drop_pincode text DEFAULT NULL,
  p_drop_lat double precision DEFAULT NULL, p_drop_lng double precision DEFAULT NULL,
  p_needed_by timestamptz DEFAULT NULL, p_prepaid_goods boolean DEFAULT false
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); v_id uuid; v_expires timestamptz;
  v_pick_pin text := NULLIF(btrim(COALESCE(p_pickup_pincode, '')), '');
  v_drop_pin text := NULLIF(btrim(COALESCE(p_drop_pincode, '')), '');
  v_pick_lat double precision := p_pickup_lat;
  v_pick_lng double precision := p_pickup_lng;
  v_pick_src text;
  v_drop_lat double precision := p_drop_lat;
  v_drop_lng double precision := p_drop_lng;
  v_drop_src text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in to post an errand'; END IF;
  IF btrim(COALESCE(p_title, '')) = '' THEN RAISE EXCEPTION 'an errand needs a title'; END IF;
  IF btrim(COALESCE(p_description, '')) = '' THEN
    RAISE EXCEPTION 'say what you need done — the runner is deciding whether to take it';
  END IF;
  IF p_errand_fee IS NULL OR p_errand_fee <= 0 THEN
    RAISE EXCEPTION 'offer the runner a fee';
  END IF;
  IF COALESCE(p_goods_estimate, 0) < 0 THEN RAISE EXCEPTION 'goods estimate cannot be negative'; END IF;
  IF btrim(COALESCE(p_pickup_address, '')) = '' AND btrim(COALESCE(p_drop_address, '')) = '' THEN
    RAISE EXCEPTION 'an errand needs at least one address';
  END IF;
  IF p_needed_by IS NOT NULL AND p_needed_by <= now() THEN
    RAISE EXCEPTION 'that time has already passed';
  END IF;

  /* Each end resolves the same way and on its own: a complete device pair wins, otherwise the
     pincode is resolved server-side. A SELECT INTO that matches no row sets its targets to NULL,
     which is exactly the "we could not place it" answer we want from an uncovered pincode. */
  IF v_pick_lat IS NOT NULL AND v_pick_lng IS NOT NULL THEN
    v_pick_src := 'device';
  ELSIF v_pick_pin IS NOT NULL THEN
    SELECT r.lat, r.lng, r.granularity INTO v_pick_lat, v_pick_lng, v_pick_src
      FROM public.resolve_pincode(v_pick_pin) r;
  END IF;

  IF v_drop_lat IS NOT NULL AND v_drop_lng IS NOT NULL THEN
    v_drop_src := 'device';
  ELSIF v_drop_pin IS NOT NULL THEN
    SELECT r.lat, r.lng, r.granularity INTO v_drop_lat, v_drop_lng, v_drop_src
      FROM public.resolve_pincode(v_drop_pin) r;
  END IF;

  -- Half a coordinate is not half a position. Clear the survivor rather than storing a lone
  -- latitude that the generated geo would silently ignore anyway.
  IF v_pick_lat IS NULL OR v_pick_lng IS NULL THEN
    v_pick_lat := NULL; v_pick_lng := NULL; v_pick_src := NULL;
  END IF;
  IF v_drop_lat IS NULL OR v_drop_lng IS NULL THEN
    v_drop_lat := NULL; v_drop_lng := NULL; v_drop_src := NULL;
  END IF;

  /* EITHER end is enough. Refusing only when we have neither is what lets the customer standing at
     the drop post at all — the case 20260906120000 shut out. */
  IF v_pick_lat IS NULL AND v_drop_lat IS NULL THEN
    RAISE EXCEPTION 'We could not place this errand on the map. Use "Use my location" at either stop, or enter a pincode.';
  END IF;

  -- Expiry follows the deadline (20260916120000); a week is the ceiling.
  v_expires := CASE
    WHEN p_needed_by IS NULL THEN now() + interval '6 hours'
    ELSE LEAST(p_needed_by, now() + interval '7 days')
  END;

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng, pickup_geo_source,
                       drop_address, drop_pincode, drop_lat, drop_lng, drop_geo_source,
                       needed_by, prepaid_goods, expires_at)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), v_pick_pin,
          v_pick_lat, v_pick_lng, v_pick_src,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), v_drop_pin,
          v_drop_lat, v_drop_lng, v_drop_src,
          p_needed_by, COALESCE(p_prepaid_goods, false), v_expires)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0),
                             'pickup_geo_source', v_pick_src, 'drop_geo_source', v_drop_src,
                             'anchor', CASE WHEN v_pick_lat IS NOT NULL THEN 'pickup' ELSE 'drop' END,
                             'prepaid_goods', COALESCE(p_prepaid_goods, false),
                             'needed_by', p_needed_by));

  -- The cascade, not a single wave (20260909120000): a wave that reaches nobody is followed
  -- immediately by the next, so a cold-start marketplace still gets told.
  PERFORM public.dispatch_errand_cascade(v_id);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision,timestamptz,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision,timestamptz,boolean) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) dispatch_errand_wave — the anchor pair restored, no null escape, this session's additions kept.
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
     ORDER BY COALESCE(sp.reputation_score, 0) DESC,
              ST_Distance(sp.geo, COALESCE(e.pickup_geo, e.drop_geo)) ASC,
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) open_errands — filters AND measures from the same anchor, with this session's columns.
DROP FUNCTION IF EXISTS public.open_errands(double precision, int);

CREATE OR REPLACE FUNCTION public.open_errands(
  p_radius_km double precision DEFAULT 15, p_limit int DEFAULT 30
) RETURNS TABLE (
  id uuid, title text, description text, goods_estimate numeric, errand_fee numeric,
  pickup_pincode text, drop_pincode text, two_stop boolean,
  distance_km double precision, created_at timestamptz, expires_at timestamptz,
  bid_count int, my_bid numeric, within_my_limit boolean,
  needed_by timestamptz, prepaid_goods boolean, custody_value numeric,
  customer_errands_settled int, customer_rating numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_runner uuid := public.my_runner_id(); v_geo extensions.geography; v_limit numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN RETURN; END IF;

  SELECT sp.geo INTO v_geo FROM service_providers sp WHERE sp.id = v_runner;
  SELECT rt.goods_limit INTO v_limit FROM public.runner_tier(v_runner) rt;

  RETURN QUERY
  SELECT e.id, e.title, e.description, e.goods_estimate, e.errand_fee,
         e.pickup_pincode, e.drop_pincode,
         (e.drop_address IS NOT NULL) AS two_stop,
         CASE WHEN v_geo IS NULL OR COALESCE(e.pickup_geo, e.drop_geo) IS NULL THEN NULL
              ELSE round((ST_Distance(COALESCE(e.pickup_geo, e.drop_geo), v_geo) / 1000)::numeric, 1)::double precision
         END AS distance_km,
         e.created_at, e.expires_at,
         (SELECT count(*)::int FROM errand_fee_offers b
           WHERE b.errand_id = e.id AND b.status = 'pending') AS bid_count,
         (SELECT b.amount FROM errand_fee_offers b
           WHERE b.errand_id = e.id AND b.runner_id = v_runner AND b.status = 'pending') AS my_bid,
         (public.errand_custody(e.goods_estimate, e.prepaid_goods) <= 0
          OR v_limit IS NULL
          OR public.errand_custody(e.goods_estimate, e.prepaid_goods) <= v_limit) AS within_my_limit,
         e.needed_by, e.prepaid_goods,
         public.errand_custody(e.goods_estimate, e.prepaid_goods) AS custody_value,
         (SELECT count(*)::int FROM errands x
           WHERE x.customer_id = e.customer_id AND x.status = 'settled') AS customer_errands_settled,
         (SELECT CASE WHEN count(*) >= 3 THEN round(avg(r.rating)::numeric, 1) ELSE NULL END
            FROM reviews r
           WHERE r.customer_id = e.customer_id
             AND r.direction = 'provider_to_customer') AS customer_rating
    FROM errands e
   WHERE e.status = 'posted'
     AND e.expires_at > now()
     AND e.customer_id <> auth.uid()
     AND (v_geo IS NULL OR ST_DWithin(COALESCE(e.pickup_geo, e.drop_geo), v_geo, p_radius_km * 1000))
   ORDER BY e.needed_by ASC NULLS LAST, e.created_at DESC, e.id
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
END; $$;
REVOKE ALL ON FUNCTION public.open_errands(double precision, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_errands(double precision, int) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) The guards from 20260907120000, restated so they run against THIS state too.
--    They would have caught the whole regression; they only fired when that file replayed.
DO $$
DECLARE v_def text; c int;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.column_privileges
              WHERE table_schema='public' AND table_name='errands'
                AND column_name IN ('pickup_geo','drop_geo','pickup_lat','pickup_lng','drop_lat','drop_lng')
                AND privilege_type='SELECT' AND grantee IN ('anon','authenticated')) THEN
    RAISE EXCEPTION 'a coordinate column on errands is selectable by a client';
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='dispatch_errand_wave';
  IF v_def LIKE '%pickup_geo IS NULL%' THEN
    RAISE EXCEPTION 'dispatch_errand_wave has a null-geo escape again — the wave ladder is decorative';
  END IF;
  SELECT count(*) INTO c FROM regexp_matches(v_def, 'COALESCE\(e\.pickup_geo, e\.drop_geo\)', 'g');
  IF c <> 2 THEN
    RAISE EXCEPTION 'dispatch_errand_wave should anchor on COALESCE(pickup, drop) in both filter and ordering (found %)', c;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='open_errands';
  SELECT count(*) INTO c FROM regexp_matches(v_def, 'COALESCE\(e\.pickup_geo, e\.drop_geo\)', 'g');
  IF c <> 3 THEN
    RAISE EXCEPTION 'open_errands must filter AND measure from the same anchor (found %)', c;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='post_errand';
  IF v_def NOT LIKE '%resolve_pincode%' THEN
    RAISE EXCEPTION 'post_errand no longer resolves a pincode to a position';
  END IF;
  IF v_def NOT LIKE '%could not place this errand%' THEN
    RAISE EXCEPTION 'post_errand accepts a placeless errand again';
  END IF;
  IF v_def NOT LIKE '%dispatch_errand_cascade%' THEN
    RAISE EXCEPTION 'post_errand fires a single wave instead of the cascade';
  END IF;
END $$;

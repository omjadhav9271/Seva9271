/* Seva — an A → B errand can be posted from EITHER end.

   ── WHAT 20260906120000 GOT WRONG ────────────────────────────────────────────────────────────
   That migration put the device fix on the pickup and deliberately refused one on the drop, with
   this reasoning: dispatch matches on pickup_geo alone, so a fix on the drop buys nothing, and it
   buys it by stamping the customer's CURRENT position — which is the pickup — onto the drop.

   The premise was wrong. **The customer is not always at the pickup.** "Collect my parcel from the
   Apollo on Link Road and bring it to my office" is posted from the OFFICE, which is the drop.
   Half of two-stop errands are posted from the wrong end for that design, and those customers were
   left with no way to give us a position at all — the one thing 20260906120000 exists to collect.

   So both ends get the button. What survives from the old reasoning is the reason it was wrong:
   a fix is "where I am NOW", and nobody is in two places. The two ends are therefore MUTUALLY
   EXCLUSIVE — pinning one clears the other, in the UI and by construction here.

   ── THE DISPATCH ANCHOR IS COALESCE(pickup, drop), NOT pickup ────────────────────────────────
   A drop-only position is not the ideal anchor: the runner starts at the pickup, so the pickup is
   what "is this near me?" really asks about. But the choice is not between a good anchor and a
   perfect one — it is between the drop and NOTHING, and an errand nobody can be matched to is the
   failure this whole line of work is fixing. A and B in a real errand are typically minutes apart,
   which is well inside the 5 / 15 / 40 km rungs the anchor feeds.

   🔴 The FEED'S DISTANCE uses the same COALESCE, deliberately: the runner's "3.2 km away" and the
   radius chip that let the row through must be measured from the same point, or the feed contains
   a number that contradicts its own filter. It does mean a drop-anchored row states a distance to
   the drop. Telling the runner WHICH end was measured needs a new column on open_errands, which
   changes its return type and therefore the runner's page — provider-side work, deliberately not
   done in a customer-side pass. Noted here so it is a known debt, not a discovered surprise.

   Most errands never touch this path: the pickup carries the first, primary button, and a pincode
   at either end resolves server-side, so drop-only anchoring needs a customer who pinned the drop
   AND gave no pincode for the pickup.

   ── PRIVACY ─────────────────────────────────────────────────────────────────────────────────
   drop_geo gets the same ~250 m snap as pickup_geo (20260829120000) and the same lockdown. It
   needs no REVOKE: the errands table has no table-wide SELECT grant left, only per-column ones,
   so a newly added column is unreadable until someone grants it. drop_geo_source IS granted —
   like its pickup twin it is a precision hint, not a coordinate. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The drop's position, mirroring pickup_geo exactly — same snap, same guard, same index shape.
ALTER TABLE errands ADD COLUMN IF NOT EXISTS drop_geo extensions.geography(Point, 4326)
  GENERATED ALWAYS AS (
    CASE WHEN drop_lat IS NOT NULL AND drop_lng IS NOT NULL
         THEN extensions.ST_SnapToGrid(
                extensions.ST_SetSRID(extensions.ST_MakePoint(drop_lng, drop_lat), 4326),
                0.0025
              )::extensions.geography
         ELSE NULL END
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_errands_drop_geo ON errands USING GIST (drop_geo);

ALTER TABLE errands ADD COLUMN IF NOT EXISTS drop_geo_source text;
ALTER TABLE errands DROP CONSTRAINT IF EXISTS errands_drop_geo_source_shape;
ALTER TABLE errands ADD CONSTRAINT errands_drop_geo_source_shape
  CHECK (drop_geo_source IS NULL OR drop_geo_source IN ('device', 'pincode', 'district'));

GRANT SELECT (drop_geo_source) ON public.errands TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) post_errand — place BOTH ends independently, and require at least one of them.
--    Identical 12-argument signature, for the PostgREST-overload reason in 20260830120000.
CREATE OR REPLACE FUNCTION public.post_errand(
  p_title text, p_description text, p_errand_fee numeric,
  p_goods_estimate numeric DEFAULT 0,
  p_pickup_address text DEFAULT NULL, p_pickup_pincode text DEFAULT NULL,
  p_pickup_lat double precision DEFAULT NULL, p_pickup_lng double precision DEFAULT NULL,
  p_drop_address text DEFAULT NULL, p_drop_pincode text DEFAULT NULL,
  p_drop_lat double precision DEFAULT NULL, p_drop_lng double precision DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); v_id uuid;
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

  /* EITHER end is enough now. Refusing only when we have neither is what lets the customer who is
     standing at the drop post at all — the case 20260906120000 shut out. */
  IF v_pick_lat IS NULL AND v_drop_lat IS NULL THEN
    RAISE EXCEPTION 'We could not place this errand on the map. Use "Use my location" at either stop, or enter a pincode.';
  END IF;

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng, pickup_geo_source,
                       drop_address, drop_pincode, drop_lat, drop_lng, drop_geo_source)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), v_pick_pin,
          v_pick_lat, v_pick_lng, v_pick_src,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), v_drop_pin,
          v_drop_lat, v_drop_lng, v_drop_src)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0),
                             'pickup_geo_source', v_pick_src, 'drop_geo_source', v_drop_src,
                             'anchor', CASE WHEN v_pick_lat IS NOT NULL THEN 'pickup' ELSE 'drop' END));

  -- Preserved from 20260830120000: wave 1 fires at the moment of posting, not at the next tick.
  PERFORM public.dispatch_errand_wave(v_id, 1);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Dispatch anchors on whichever end we could place. Still fail-closed: COALESCE of two NULLs
--    is NULL, ST_DWithin against NULL is NULL, and the row fails the WHERE.
CREATE OR REPLACE FUNCTION public.dispatch_errand_wave(p_errand_id uuid, p_wave int)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE e errands; w errand_dispatch_waves; v_saathi uuid; n int := 0; r RECORD;
BEGIN
  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND OR e.status <> 'posted' OR e.expires_at <= now() THEN RETURN 0; END IF;
  SELECT * INTO w FROM errand_dispatch_waves WHERE wave = p_wave;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_saathi := public.saathi_category_id();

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
       -- The radius is the point of a wave. No null escape: see 20260906120000's header.
       AND ST_DWithin(sp.geo, COALESCE(e.pickup_geo, e.drop_geo), w.radius_km * 1000)
       -- Wave 1 only: proven runners first. EITHER signal qualifies (see 20260830120000).
       AND (NOT w.top_only OR COALESCE(sp.trust_tier, 1) >= 2 OR COALESCE(sp.reputation_score, 0) >= 4.0)
       -- Never tell someone about an errand they are not allowed to accept.
       AND public.errand_within_goods_limit(sp.id, e.goods_estimate)
       AND NOT EXISTS (SELECT 1 FROM errand_dispatch_log d
                        WHERE d.errand_id = e.id AND d.runner_id = sp.id)
     ORDER BY COALESCE(sp.reputation_score, 0) DESC,
              ST_Distance(sp.geo, COALESCE(e.pickup_geo, e.drop_geo)) ASC,
              sp.id                                        -- a total order, so ties are stable
     LIMIT w.max_runners
  LOOP
    INSERT INTO errand_dispatch_log (errand_id, runner_id, wave) VALUES (e.id, r.id, p_wave)
    ON CONFLICT DO NOTHING;
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (r.user_id, 'Errand near you',
            '"' || e.title || '" — ₹' || trim_scale(e.errand_fee) || ' fee' ||
            CASE WHEN COALESCE(e.goods_estimate, 0) > 0
                 THEN ', ₹' || trim_scale(e.goods_estimate) || ' of goods' ELSE '' END || '.',
            'info', '/services/saathi/runner');
    n := n + 1;
  END LOOP;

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
-- 4) The feed filters and measures from the SAME anchor — see the header on why that matters.
CREATE OR REPLACE FUNCTION public.open_errands(p_radius_km double precision DEFAULT 15, p_limit int DEFAULT 30)
RETURNS TABLE (
  id uuid, title text, description text, goods_estimate numeric, errand_fee numeric,
  pickup_pincode text, drop_pincode text, two_stop boolean,
  distance_km double precision, created_at timestamptz, expires_at timestamptz,
  bid_count int, my_bid numeric, within_my_limit boolean
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_runner uuid := public.my_runner_id(); v_geo extensions.geography; v_limit numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN RETURN; END IF;   -- not an approved Saathi runner: nothing to see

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
         (COALESCE(e.goods_estimate, 0) <= 0 OR v_limit IS NULL OR e.goods_estimate <= v_limit)
           AS within_my_limit
    FROM errands e
   WHERE e.status = 'posted'
     AND e.expires_at > now()
     AND e.customer_id <> auth.uid()          -- never offer someone their own errand
     AND (v_geo IS NULL OR ST_DWithin(COALESCE(e.pickup_geo, e.drop_geo), v_geo, p_radius_km * 1000))
   ORDER BY e.created_at DESC, e.id           -- a total order: offset paging must be stable
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
END; $$;
REVOKE ALL ON FUNCTION public.open_errands(double precision, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_errands(double precision, int) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Guards.
DO $$
DECLARE v_def text; v_open int;
BEGIN
  -- (a) drop_geo is a COORDINATE and must be as unreadable as pickup_geo.
  IF EXISTS (SELECT 1 FROM information_schema.column_privileges
              WHERE table_schema = 'public' AND table_name = 'errands'
                AND column_name = 'drop_geo' AND privilege_type = 'SELECT'
                AND grantee IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'drop_geo is selectable by a client — errand address privacy violated';
  END IF;

  -- (b) …while its precision hint follows the lockdown guard's grant-or-withhold rule.
  IF NOT EXISTS (SELECT 1 FROM information_schema.column_privileges
                  WHERE table_schema = 'public' AND table_name = 'errands'
                    AND column_name = 'drop_geo_source' AND privilege_type = 'SELECT'
                    AND grantee = 'authenticated') THEN
    RAISE EXCEPTION 'drop_geo_source is neither withheld nor granted — a latent 42501';
  END IF;

  -- (c) both geo consumers anchor on the pair, and dispatch keeps no null escape.
  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'dispatch_errand_wave';
  IF v_def LIKE '%pickup_geo IS NULL%' THEN
    RAISE EXCEPTION 'dispatch_errand_wave has a null-geo escape again — the wave ladder is decorative';
  END IF;
  IF (SELECT count(*) FROM regexp_matches(v_def, 'COALESCE\(e\.pickup_geo, e\.drop_geo\)', 'g')) <> 2 THEN
    RAISE EXCEPTION 'dispatch_errand_wave should anchor on COALESCE(pickup, drop) in both the filter and the ordering';
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'open_errands';
  IF (SELECT count(*) FROM regexp_matches(v_def, 'COALESCE\(e\.pickup_geo, e\.drop_geo\)', 'g')) <> 3 THEN
    RAISE EXCEPTION 'open_errands must filter AND measure from the same anchor, or the feed contradicts its own chip';
  END IF;

  -- (d) nothing in flight was orphaned.
  SELECT count(*) INTO v_open FROM errands
   WHERE status = 'posted' AND expires_at > now() AND pickup_geo IS NULL AND drop_geo IS NULL;
  IF v_open > 0 THEN
    RAISE WARNING 'ATTENTION: % live posted errand(s) have no position at either end', v_open;
  END IF;
END $$;

/* Seva — an errand gets a REAL position, and the dispatch ladder stops being decoration.

   ── THE BUG ─────────────────────────────────────────────────────────────────────────────────
   Every geo decision in Saathi is made on `errands.pickup_geo`: the wave ladder matches with
   ST_DWithin at 5 / 15 / 40 km (20260830120000), and the runner feed filters by the radius chip
   and prints "2.3 km away" (open_errands). All of it was running on NULL. The posting form
   collected a free-text address and a pincode and never passed p_pickup_lat / p_pickup_lng — the
   parameters have existed since 20260829120000 and no caller had ever filled them. Measured on
   the live database before this migration: 3 errands, 3 with a pincode, ZERO with a geo.

   The failure was silent because every geo clause was written null-permissive:

       AND (e.pickup_geo IS NULL OR ST_DWithin(sp.geo, e.pickup_geo, w.radius_km * 1000))

   With a NULL geo that is not a loose filter, it is NO filter. Wave 1 — the one that gives the
   ten nearest proven runners a 60-second head start inside 5 km — was notifying the top ten
   Saathi runners ANYWHERE IN INDIA, and the `ST_Distance(...)` tiebreak below it was NULL for
   every row, so "nearest first" silently fell through to `sp.id`. The runner feed was worse than
   useless: it told a runner "Nothing open within 15 km" having never evaluated a distance.

   ── THE FIX, AND WHY IT IS NOT "JUST READ THE PINCODE" ───────────────────────────────────────
   A pincode is a 2-5 km locality. A device fix is typically 100-200 m. At the 5 km wave-1 rung
   that difference is not cosmetic — it decides whether the ten people who hear first really are
   the ten nearest. So THE DEVICE FIX IS THE PRIMARY SIGNAL, captured in the form, and the pincode
   becomes what it should always have been: the fallback, plus the coarse public label a runner
   sees before accepting (that reveal rule is unchanged — see errand_location, 20260829120000).

   🔴 BUT THE PREFERENCE IS EARNED, NOT ASSERTED. "Always use GPS" is wrong as an absolute: a
   desktop browser geolocates by WiFi/IP, and behind a VPN or a corporate gateway the same call
   comes back tens of kilometres out — worse than the pincode it replaced. accuracyVerdict() in
   lib/matching.ts already encodes the honest rule for provider search and the form now reuses it,
   so a bad fix is reported to the customer and nudged back to the pincode rather than ranked from.

   ── WHY post_errand RESOLVES THE PINCODE ITSELF ──────────────────────────────────────────────
   Doing it in the browser would put a client in charge of an errand's position, and would leave
   the RPC still willing to accept a location-less errand from any other caller. resolve_pincode()
   (20260826120000) already returns a supply-derived centroid at pincode-or-district granularity,
   so the server can place the errand from the pincode the customer typed. Nothing is invented:
   that centroid comes from provider positions we verified, never from a coordinate anyone stated.

   ── AND IT IS RECORDED, BECAUSE THE TWO ARE NOT THE SAME THING ───────────────────────────────
   pickup_geo_source keeps a ±120 m device fix distinguishable from a ±2-5 km locality centroid.
   Storing both in the same two columns with no marker is how a derived number starts being read
   as a measured one — the exact failure 20260826120000's header refuses for pincode datasets.

   ── FAIL CLOSED ─────────────────────────────────────────────────────────────────────────────
   post_errand now refuses an errand it cannot place, and the two geo clauses drop their
   `IS NULL OR` escape. The alternative — staying fail-open — spends the one thing a dispatch
   system cannot rebuild, which is a runner's belief that "Errand near you" means near them. Safe
   to tighten: the live table holds no `posted` row without a geo (checked; all 3 are terminal),
   so nothing in flight is orphaned by this.

   NOT DONE HERE, deliberately: reverse-geocoding a GPS fix into a pincode for the feed label. It
   needs either an external geocoder (a dependency this project has already rejected once) or a
   nearest-anchor guess, and a WRONG locality label is worse for a runner judging a trip than no
   label — the feed shows them a real distance instead. A GPS-only errand posts fine with no
   pincode; the field stays visible and optional for the customer who wants to add one. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) How we placed this errand. 'device' = the customer's browser fix; 'pincode' / 'district' =
--    a resolve_pincode() centroid at that granularity.
ALTER TABLE errands ADD COLUMN IF NOT EXISTS pickup_geo_source text;

ALTER TABLE errands DROP CONSTRAINT IF EXISTS errands_pickup_geo_source_shape;
ALTER TABLE errands ADD CONSTRAINT errands_pickup_geo_source_shape
  CHECK (pickup_geo_source IS NULL OR pickup_geo_source IN ('device', 'pincode', 'district'));

/* Selectable, and that is deliberate rather than an oversight. It is a precision hint, not a
   coordinate — it says the errand was placed from a locality, never where that locality is. It
   also HAS to be granted: the lockdown guard in 20260829120000 asserts that every errand column
   outside its withheld address list is readable by `authenticated`, so a new column that is
   neither withheld nor granted is a latent 42501 on an unrelated page. */
GRANT SELECT (pickup_geo_source) ON public.errands TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) post_errand — place the errand, or say plainly that we could not.
--
--    CREATE OR REPLACE with the IDENTICAL 12-argument signature. Adding a parameter would make an
--    overload PostgREST cannot resolve against the existing call — the same note 20260830120000
--    left when it added the inline wave-1 fire, which is preserved at the bottom of the body.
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
  v_pin text := NULLIF(btrim(COALESCE(p_pickup_pincode, '')), '');
  v_lat double precision := p_pickup_lat;
  v_lng double precision := p_pickup_lng;
  v_source text;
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

  /* The device fix wins whenever the caller has one. Only a COMPLETE pair counts — one coordinate
     without the other is not half a position, it is no position, and pickup_geo's generated
     expression would discard it anyway. */
  IF v_lat IS NOT NULL AND v_lng IS NOT NULL THEN
    v_source := 'device';
  ELSIF v_pin IS NOT NULL THEN
    SELECT r.lat, r.lng, r.granularity INTO v_lat, v_lng, v_source
      FROM public.resolve_pincode(v_pin) r;
  END IF;

  /* No fix, and no pincode we have supply anywhere near. Refusing is the honest move: this errand
     would have been dispatched to nobody in particular and then listed in every runner's feed
     under a distance heading it could not satisfy. Say so now, while they are still on the form. */
  IF v_lat IS NULL OR v_lng IS NULL THEN
    RAISE EXCEPTION 'We could not place this errand on the map. Use "Use my location", or enter the pickup pincode.';
  END IF;

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng, pickup_geo_source,
                       drop_address, drop_pincode, drop_lat, drop_lng)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), v_pin,
          v_lat, v_lng, v_source,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), NULLIF(btrim(COALESCE(p_drop_pincode, '')), ''),
          p_drop_lat, p_drop_lng)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0),
                             'geo_source', v_source));

  -- Preserved from 20260830120000: wave 1 fires at the moment of posting, not at the next tick.
  PERFORM public.dispatch_errand_wave(v_id, 1);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) The wave ladder, now actually a ladder.
--
--    One clause changes: `e.pickup_geo IS NULL OR` is gone. ST_DWithin against a NULL geography
--    yields NULL, which fails the WHERE — so an unplaceable errand now reaches nobody instead of
--    reaching everybody. Step 2 above is what keeps that from being a way to lose an errand.
--    Everything else is byte-for-byte the live body (trust_tier gate, goods limit, dedupe log).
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
       -- The radius is the point of a wave. No null escape: see the header.
       AND ST_DWithin(sp.geo, e.pickup_geo, w.radius_km * 1000)
       -- Wave 1 only: proven runners first. EITHER signal qualifies (see 20260830120000).
       AND (NOT w.top_only OR COALESCE(sp.trust_tier, 1) >= 2 OR COALESCE(sp.reputation_score, 0) >= 4.0)
       -- Never tell someone about an errand they are not allowed to accept.
       AND public.errand_within_goods_limit(sp.id, e.goods_estimate)
       AND NOT EXISTS (SELECT 1 FROM errand_dispatch_log d
                        WHERE d.errand_id = e.id AND d.runner_id = sp.id)
     ORDER BY COALESCE(sp.reputation_score, 0) DESC,
              ST_Distance(sp.geo, e.pickup_geo) ASC,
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
-- 4) open_errands — the radius chip filters for real now.
--
--    Same one-clause change on the errand side. `v_geo IS NULL` KEEPS its escape, and that is not
--    an inconsistency: v_geo is the RUNNER's own base. When we do not know where the runner is
--    there is no distance to test, and showing them the unfiltered feed is the only honest option
--    left — whereas an errand with no position has no business appearing under "within 15 km".
--    Signature and return type are untouched (CREATE OR REPLACE cannot change them).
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
         CASE WHEN v_geo IS NULL OR e.pickup_geo IS NULL THEN NULL
              ELSE round((ST_Distance(e.pickup_geo, v_geo) / 1000)::numeric, 1)::double precision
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
     AND (v_geo IS NULL OR ST_DWithin(e.pickup_geo, v_geo, p_radius_km * 1000))
   ORDER BY e.created_at DESC, e.id           -- a total order: offset paging must be stable
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
END; $$;
REVOKE ALL ON FUNCTION public.open_errands(double precision, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_errands(double precision, int) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Guards. Each one fails the migration rather than shipping a silent regression.
DO $$
DECLARE v_lat double precision; v_src text; v_open int; v_def text;
BEGIN
  /* (a) the pincode fallback actually resolves. A WARNING, not an exception: resolve_pincode()
         is supply-derived, so on a fresh or unseeded database it legitimately returns nothing and
         a schema migration must not fail on data content. Worth saying out loud all the same —
         where it is silent, a customer who denies location cannot post at all. */
  SELECT r.lat, r.granularity INTO v_lat, v_src FROM public.resolve_pincode('400064') r;
  IF v_lat IS NULL THEN
    RAISE WARNING 'resolve_pincode() placed no known-covered pincode — the no-GPS path has no supply to resolve against';
  END IF;

  -- (b) the null escapes are gone from both geo clauses. Read from the catalog, not from this
  --     file: a later migration replacing either function would otherwise regress it unnoticed.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname = 'dispatch_errand_wave'
                AND pg_get_functiondef(p.oid) LIKE '%e.pickup_geo IS NULL%') THEN
    RAISE EXCEPTION 'dispatch_errand_wave still has its null-geo escape — the wave ladder is decorative again';
  END IF;

  /* open_errands is COUNTED, not pattern-matched. `e.pickup_geo IS NULL` legitimately survives
     once, in the CASE that decides whether a distance can be shown; only the second occurrence —
     the WHERE escape — is the bug. A LIKE '%...IS NULL%OR ST_DWithin%' spans the two on greedy
     wildcards and fires on the CORRECT body, which is a guard that fails exactly when it works. */
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'open_errands';
  IF (SELECT count(*) FROM regexp_matches(v_def, 'e\.pickup_geo IS NULL', 'g')) <> 1 THEN
    RAISE EXCEPTION 'open_errands should reference a null pickup_geo exactly once (the distance CASE); a placeless errand is in the radius feed again';
  END IF;

  -- (c) the lockdown guard's rule, re-checked for the column this migration adds.
  IF NOT EXISTS (SELECT 1 FROM information_schema.column_privileges
                  WHERE table_schema = 'public' AND table_name = 'errands'
                    AND column_name = 'pickup_geo_source'
                    AND privilege_type = 'SELECT' AND grantee = 'authenticated') THEN
    RAISE EXCEPTION 'pickup_geo_source is neither withheld nor granted — a latent 42501';
  END IF;

  -- (d) nothing in flight was orphaned by the tightening.
  SELECT count(*) INTO v_open FROM errands
   WHERE status = 'posted' AND expires_at > now() AND pickup_geo IS NULL;
  IF v_open > 0 THEN
    RAISE WARNING 'ATTENTION: % live posted errand(s) have no geo and are now undispatchable', v_open;
  END IF;
END $$;

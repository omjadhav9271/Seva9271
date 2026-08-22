/* Seva — Saathi Phase 2: dispatch waves, and the sweep that stops an errand sitting unfilled.

   THE RULE THIS FILE IS BUILT AROUND: a wave is a HEAD START, NEVER EXCLUSIVITY. open_errands
   (20260829120000) already shows every open errand to every eligible runner in range from the
   moment it is posted — nothing here narrows that. What a wave does is decide WHO GETS TOLD
   FIRST, and how far the telling reaches. A high-trust runner nearby hears about it immediately;
   sixty seconds later everyone within 15 km hears; five minutes later, 40 km.

   Why that way round. Reserving errands to a trusted few is how a marketplace starves its own
   supply: a new runner never gets the errand that would have made them a known one, so the tier
   they need to be offered work can only be earned by work they are never offered. Restricting the
   MONEY (the goods-value gate) does the safety job on its own; restricting the WORK as well would
   be paying twice for one protection.

   🔴 AND THE SPLIT THIS FILE HAD TO MAKE. runner_tier() carries a `must be signed in` guard, which
   is right for a client-facing function and fatal for a cron job: the dispatcher has no JWT, so
   auth.uid() is NULL and every eligibility check RAISED instead of answering. The tier logic moves
   to runner_tier_internal() — no guard, granted to nobody — and runner_tier() becomes the guarded
   public wrapper over it. The guard did not weaken; it moved to the surface where it belongs, and
   the arithmetic became callable from a context that has no session by definition. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The tier arithmetic, callable without a session. Granted to NOBODY: it is reached only
--    through runner_tier() (guarded) or from definer functions in this schema.
CREATE OR REPLACE FUNCTION public.runner_tier_internal(p_runner_id uuid)
RETURNS TABLE (
  runner_id uuid, code text, label text, rank int,
  errands_done int, trust numeric, goods_limit numeric,
  next_code text, next_label text, next_min_errands int, next_min_trust numeric,
  errands_to_next int, trust_to_next numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_done int; v_trust numeric; cur runner_tier_levels; nxt runner_tier_levels;
BEGIN
  SELECT count(*) INTO v_done FROM errands e
   WHERE e.runner_id = p_runner_id AND e.status = 'settled';
  SELECT COALESCE(sp.reputation_score, 0) INTO v_trust
    FROM service_providers sp WHERE sp.id = p_runner_id;
  IF v_trust IS NULL THEN RETURN; END IF;

  SELECT * INTO cur FROM runner_tier_levels l
   WHERE l.min_errands <= v_done AND l.min_trust <= v_trust
   ORDER BY l.rank DESC LIMIT 1;
  SELECT * INTO nxt FROM runner_tier_levels l WHERE l.rank = cur.rank + 1;

  RETURN QUERY SELECT
    p_runner_id, cur.code, cur.label, cur.rank, v_done, v_trust, cur.goods_limit,
    nxt.code, nxt.label, nxt.min_errands, nxt.min_trust,
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, nxt.min_errands - v_done) END,
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, round(nxt.min_trust - v_trust, 2)) END;
END; $$;
REVOKE ALL ON FUNCTION public.runner_tier_internal(uuid) FROM PUBLIC, anon, authenticated;

-- The public face keeps the guard and adds nothing else.
CREATE OR REPLACE FUNCTION public.runner_tier(p_runner_id uuid)
RETURNS TABLE (
  runner_id uuid, code text, label text, rank int,
  errands_done int, trust numeric, goods_limit numeric,
  next_code text, next_label text, next_min_errands int, next_min_trust numeric,
  errands_to_next int, trust_to_next numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to read a runner tier';
  END IF;
  RETURN QUERY SELECT * FROM public.runner_tier_internal(p_runner_id);
END; $$;
REVOKE ALL ON FUNCTION public.runner_tier(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.runner_tier(uuid) TO authenticated;

-- …and the gate now reads the unguarded one, so it answers the same way for a client and for cron.
CREATE OR REPLACE FUNCTION public.errand_within_goods_limit(p_runner_id uuid, p_goods numeric)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_limit numeric;
BEGIN
  IF COALESCE(p_goods, 0) <= 0 THEN RETURN true; END IF;   -- no goods money, no gate
  SELECT rt.goods_limit INTO v_limit FROM public.runner_tier_internal(p_runner_id) rt;
  IF NOT FOUND THEN RETURN false; END IF;                  -- unknown runner: fail CLOSED
  RETURN v_limit IS NULL OR p_goods <= v_limit;            -- NULL limit = uncapped (Platinum)
END; $$;
REVOKE ALL ON FUNCTION public.errand_within_goods_limit(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_within_goods_limit(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) The wave ladder. Three rungs, hardcoded for the same reason as the search radius ladder in
--    lib/matching.ts: the numbers need to be right, not adjustable.
--
--    Wave 1 is the only one with a quality condition, and it is deliberately generous — a runner
--    qualifies on EITHER a verified credential (trust_tier ≥ 2) OR a good score. Requiring both
--    would empty wave 1 in a new city and turn the head start into a delay for everybody.
CREATE TABLE IF NOT EXISTS errand_dispatch_waves (
  wave        INT PRIMARY KEY,
  radius_km   NUMERIC NOT NULL,
  after_secs  INT NOT NULL,      -- how long the previous wave gets before this one fires
  top_only    BOOLEAN NOT NULL DEFAULT false,
  max_runners INT NOT NULL DEFAULT 25
);
ALTER TABLE errand_dispatch_waves ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "read_waves" ON errand_dispatch_waves;
CREATE POLICY "read_waves" ON errand_dispatch_waves FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON errand_dispatch_waves FROM authenticated, anon;

INSERT INTO errand_dispatch_waves (wave, radius_km, after_secs, top_only, max_runners) VALUES
  (1,  5, 0,   true,  10),
  (2, 15, 60,  false, 25),
  (3, 40, 300, false, 40)
ON CONFLICT (wave) DO UPDATE SET
  radius_km = EXCLUDED.radius_km, after_secs = EXCLUDED.after_secs,
  top_only = EXCLUDED.top_only, max_runners = EXCLUDED.max_runners;

-- Who has already been told, so a later wave does not notify the same runner twice.
CREATE TABLE IF NOT EXISTS errand_dispatch_log (
  errand_id  UUID REFERENCES errands(id) ON DELETE CASCADE NOT NULL,
  runner_id  UUID REFERENCES service_providers(id) ON DELETE CASCADE NOT NULL,
  wave       INT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (errand_id, runner_id)
);
ALTER TABLE errand_dispatch_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "read_own_dispatch" ON errand_dispatch_log;
CREATE POLICY "read_own_dispatch" ON errand_dispatch_log FOR SELECT TO authenticated
USING (auth.uid() IN (SELECT user_id FROM service_providers WHERE id = errand_dispatch_log.runner_id)
       OR public.is_admin());
REVOKE INSERT, UPDATE, DELETE ON errand_dispatch_log FROM authenticated, anon;
REVOKE ALL ON errand_dispatch_log FROM anon;
REVOKE ALL ON errand_dispatch_waves FROM anon;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) One wave. Returns how many runners it told.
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
       AND (e.pickup_geo IS NULL
            OR ST_DWithin(sp.geo, e.pickup_geo, w.radius_km * 1000))
       -- Wave 1 only: proven runners first. EITHER signal qualifies (see the header).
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
-- 4) post_errand fires wave 1 inline, so the head start begins at the moment of posting rather
--    than at the next cron tick. CREATE OR REPLACE with an IDENTICAL signature — adding a
--    parameter would make an overload PostgREST could not resolve against the existing call.
CREATE OR REPLACE FUNCTION public.post_errand(
  p_title text, p_description text, p_errand_fee numeric,
  p_goods_estimate numeric DEFAULT 0,
  p_pickup_address text DEFAULT NULL, p_pickup_pincode text DEFAULT NULL,
  p_pickup_lat double precision DEFAULT NULL, p_pickup_lng double precision DEFAULT NULL,
  p_drop_address text DEFAULT NULL, p_drop_pincode text DEFAULT NULL,
  p_drop_lat double precision DEFAULT NULL, p_drop_lng double precision DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_id uuid;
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

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng,
                       drop_address, drop_pincode, drop_lat, drop_lng)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), NULLIF(btrim(COALESCE(p_pickup_pincode, '')), ''),
          p_pickup_lat, p_pickup_lng,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), NULLIF(btrim(COALESCE(p_drop_pincode, '')), ''),
          p_drop_lat, p_drop_lng)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0)));

  PERFORM public.dispatch_errand_wave(v_id, 1);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) The sweep. Widens, nudges, and expires — so an errand never sits in silence.
--    Scheduled every minute; each branch is idempotent, driven by what is already in the log.
CREATE OR REPLACE FUNCTION public.sweep_errand_dispatch()
RETURNS TABLE (widened int, nudged int, expired int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r RECORD; v_wide int := 0; v_nudge int := 0; v_exp int := 0; v_last int;
BEGIN
  -- (a) widen: the next wave whose delay has elapsed and which has not run yet
  FOR r IN SELECT e.id, e.created_at FROM errands e
            WHERE e.status = 'posted' AND e.expires_at > now()
  LOOP
    SELECT COALESCE(max(d.wave), 0) INTO v_last FROM errand_dispatch_log d WHERE d.errand_id = r.id;
    IF EXISTS (SELECT 1 FROM errand_dispatch_waves w
                WHERE w.wave = v_last + 1
                  AND r.created_at + make_interval(secs => w.after_secs) <= now()) THEN
      PERFORM public.dispatch_errand_wave(r.id, v_last + 1);
      v_wide := v_wide + 1;
    END IF;
  END LOOP;

  /* (b) the customer's escape valve. Once the last wave has run and nobody has taken it, the
     honest thing is to say so and hand back control — the fee is usually the reason. This is a
     message, not an automatic change: raising someone's price without asking is not a fix. */
  FOR r IN SELECT e.id, e.customer_id, e.title FROM errands e
            WHERE e.status = 'posted' AND e.expires_at > now()
              AND e.created_at < now() - interval '20 minutes'
              AND EXISTS (SELECT 1 FROM errand_dispatch_log d
                           WHERE d.errand_id = e.id AND d.wave = (SELECT max(wave) FROM errand_dispatch_waves))
              AND NOT EXISTS (SELECT 1 FROM errand_events ev
                               WHERE ev.errand_id = e.id AND ev.meta->>'event' = 'unfilled_nudge')
  LOOP
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (r.customer_id, 'Nobody has taken your errand yet',
            'We have told every runner in range for "' || r.title ||
            '". Raising the fee is usually what gets it picked up.', 'warning',
            '/services/saathi/' || r.id);
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_role, meta)
    VALUES (r.id, 'posted', 'posted', 'system', jsonb_build_object('event', 'unfilled_nudge'));
    v_nudge := v_nudge + 1;
  END LOOP;

  -- (c) expire. An errand for this afternoon is worthless tomorrow, and a stale feed is worse
  --     than a thin one.
  FOR r IN UPDATE errands SET status = 'expired'
            WHERE status = 'posted' AND expires_at <= now()
        RETURNING id, customer_id, title
  LOOP
    UPDATE errand_fee_offers SET status = 'expired', responded_at = now()
     WHERE errand_id = r.id AND status = 'pending';
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_role, meta)
    VALUES (r.id, 'posted', 'expired', 'system', jsonb_build_object('event', 'expired'));
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (r.customer_id, 'Your errand expired',
            '"' || r.title || '" went unclaimed. Post it again when you need it.', 'info',
            '/services/saathi');
    v_exp := v_exp + 1;
  END LOOP;

  RETURN QUERY SELECT v_wide, v_nudge, v_exp;
END; $$;
REVOKE ALL ON FUNCTION public.sweep_errand_dispatch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_errand_dispatch() TO service_role;

-- Every minute. The waves are measured in seconds, so an hourly job would make "head start"
-- meaningless and a whole errand could expire between ticks.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('errand-dispatch-sweep')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'errand-dispatch-sweep');
    PERFORM cron.schedule('errand-dispatch-sweep', '* * * * *',
                          $job$SELECT public.sweep_errand_dispatch();$job$);
  ELSE
    RAISE WARNING 'pg_cron is not installed — errand waves will not widen and errands will not expire';
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) Realtime, so a runner's feed and a customer's errand page update without a refresh —
--    the same mechanism as bookings (20260725120000) and chat.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'errands') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.errands;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'errand_fee_offers') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.errand_fee_offers;
  END IF;
EXCEPTION WHEN undefined_object THEN
  RAISE WARNING 'supabase_realtime publication not found — errand pages will need a manual refresh';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) Assertions.
DO $$
DECLARE v_state text; v_ok boolean;
BEGIN
  -- the guard moved, it did not disappear
  IF has_function_privilege('anon', 'public.runner_tier(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.dispatch_errand_wave(uuid,int)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.dispatch_errand_wave(uuid,int)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.runner_tier_internal(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.sweep_errand_dispatch()', 'EXECUTE') THEN
    RAISE EXCEPTION 'a dispatch function is executable by a client';
  END IF;

  -- and the gate now answers WITHOUT a session, which is the whole point of the split
  SELECT public.errand_within_goods_limit('00000000-0000-0000-0000-000000000000'::uuid, 500) INTO v_ok;
  IF v_ok IS NOT FALSE THEN
    RAISE EXCEPTION 'the gate does not answer (or fails open) without a session: %', COALESCE(v_ok::text, 'NULL');
  END IF;
  SELECT public.errand_within_goods_limit('00000000-0000-0000-0000-000000000000'::uuid, 0) INTO v_ok;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'the goods-free exemption stopped holding';
  END IF;

  IF (SELECT count(*) FROM errand_dispatch_waves) < 3 THEN
    RAISE EXCEPTION 'the wave ladder is incomplete';
  END IF;
  IF (SELECT bool_or(top_only) FROM errand_dispatch_waves WHERE wave > 1) THEN
    RAISE EXCEPTION 'a later wave is top_only — that turns a head start into exclusivity';
  END IF;
END $$;

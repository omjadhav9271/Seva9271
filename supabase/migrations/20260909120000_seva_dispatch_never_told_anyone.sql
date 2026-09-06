/* Seva — Saathi: dispatch has never notified anybody, and here is why.

   THE EVIDENCE. Before this migration: `errand_dispatch_log` held ZERO rows across the entire life
   of the database, with zero 'dispatch' events and zero 'unfilled_nudge' events. Every errand ever
   accepted was accepted because a runner happened to be looking at the feed. The cron sweep was
   installed, scheduled and running successfully every minute the whole time — it simply never had
   an effect. Meanwhile the customer was told, unconditionally, "Runners nearby have been notified."

   TWO CAUSES, AND THEY COMPOUND.

   (a) Wave 1 is `top_only`: trust_tier >= 2 OR reputation_score >= 4.0. On a marketplace where
       nobody has finished enough work to earn either, wave 1 matches nobody BY CONSTRUCTION —
       exactly when you most need it to fire. That was survivable on its own, because widening
       existed to rescue it. It did not.

   (b) The widening could never advance past a silent wave. sweep_errand_dispatch computed
       `v_last := max(wave) FROM errand_dispatch_log`, and that table only gains rows for runners
       ACTUALLY NOTIFIED. A wave that tells nobody writes nothing, so v_last stayed 0 and the sweep
       re-ran wave 1 every minute until the errand expired. Waves 2 and 3 were unreachable in
       precisely the case auto-widening exists to solve. The escape-valve nudge was gated on the
       same table, so the customer was never told either.

   THE FIX, IN THREE PARTS.

   1. RECORD ATTEMPTS, NOT ONLY HITS. A new `errand_dispatch_attempts` row is written every time a
      wave runs, including when it reaches nobody, and the sweep reads its position from that. This
      is the actual bug: the system was keeping score in a table that only records success, and
      then asking it how far it had got.

   2. CASCADE WHEN A WAVE REACHES NOBODY. The spec calls wave 1 "a head start, not exclusivity".
      A head start nobody received is not worth waiting sixty seconds to protect, so when a wave
      tells zero runners the next one runs IMMEDIATELY, in the same tick — while a wave that did
      reach people still gets its full delay. The head start survives where it means something and
      collapses to "everyone, now" where it does not. This fixes (a) without touching the tier
      predicate: on a cold-start marketplace wave 1 finds nobody and wave 2 fires in the same
      breath, and once real runners exist the ladder behaves as designed.

   3. STOP CLAIMING WE TOLD SOMEONE. errand_dispatch_summary() lets the errand page say what
      actually happened — "4 runners nearby have been told" or "nobody is in range yet, we're
      widening" — instead of one sentence that is true only by luck. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Where a wave records that it ran, whether or not it found anyone.
--
-- Separate from errand_dispatch_log, which stays exactly as it was: that table answers "has this
-- runner already been told about this errand", which is a per-runner question and rightly has no
-- row when nobody was told. This one answers "how far has this errand got through the ladder",
-- which is a per-errand question and needs an answer even when the answer is 'nowhere'.
CREATE TABLE IF NOT EXISTS errand_dispatch_attempts (
  errand_id    UUID REFERENCES errands(id) ON DELETE CASCADE NOT NULL,
  wave         INT NOT NULL,
  runners_told INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (errand_id, wave)
);
COMMENT ON TABLE errand_dispatch_attempts IS
  'One row per wave RUN, including waves that reached nobody. The sweep reads its ladder position from here — reading it from errand_dispatch_log is the bug this table exists to prevent.';

ALTER TABLE errand_dispatch_attempts ENABLE ROW LEVEL SECURITY;
-- The customer may see how hard we looked for their errand. Nobody else needs the raw rows;
-- runners learn about errands from their feed, not from someone else's dispatch history.
DROP POLICY IF EXISTS "read_own_errand_attempts" ON errand_dispatch_attempts;
CREATE POLICY "read_own_errand_attempts" ON errand_dispatch_attempts FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM errands e
                WHERE e.id = errand_dispatch_attempts.errand_id AND e.customer_id = auth.uid())
       OR public.is_admin());
REVOKE INSERT, UPDATE, DELETE ON errand_dispatch_attempts FROM authenticated, anon;
REVOKE ALL ON errand_dispatch_attempts FROM anon;

-- Backfill, so errands already in flight are not stranded at "wave 0 attempted, none" forever and
-- immediately re-run wave 1 on the next tick. What was logged, was attempted.
INSERT INTO errand_dispatch_attempts (errand_id, wave, runners_told)
SELECT d.errand_id, d.wave, count(*)::int
  FROM errand_dispatch_log d GROUP BY d.errand_id, d.wave
ON CONFLICT DO NOTHING;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) dispatch_errand_wave now records that it ran.
--
-- Identical to 20260830120000 except for the attempt row and the early-return paths, which must
-- NOT record an attempt: an errand that is no longer 'posted', or a wave number that does not
-- exist, was never a wave that ran. Only a real selection pass counts, including one that
-- legitimately matched nobody — that is the whole point.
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
       -- 🔴 NEW: nor one they could not be paid for. accept_errand refuses a runner with no UPI
       --    address (20260908120000), so notifying them is an invitation to a dead end.
       AND sp.upi_vpa IS NOT NULL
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

  -- 🔴 THE FIX. Recorded whether or not n > 0 — a wave that reached nobody still RAN, and the
  -- sweep needs to know that to move on. Upsert because a wave may legitimately be re-run.
  INSERT INTO errand_dispatch_attempts (errand_id, wave, runners_told)
  VALUES (e.id, p_wave, n)
  ON CONFLICT (errand_id, wave) DO UPDATE
    SET runners_told = errand_dispatch_attempts.runners_told + EXCLUDED.runners_told;

  -- The customer-visible timeline still only records waves that reached someone: "told 0 runners"
  -- is operational detail, and errand_dispatch_summary() is where it belongs.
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
-- 3) The cascade. Run waves until one reaches somebody, or until a delay must be respected.
--
-- Shared by post_errand (so the first attempt is immediate and complete) and by the sweep (so a
-- later widening behaves identically). Having one implementation is the point: the previous split
-- — post_errand fires wave 1 inline, the sweep does everything else — is what let the two disagree
-- about how far an errand had got.
--
-- THE DELAY RULE, STATED ONCE: a wave's `after_secs` protects the head start given to the wave
-- before it. If that wave reached nobody, there is no head start to protect and the delay is
-- skipped. If it reached somebody, they get their full window before the net widens.
CREATE OR REPLACE FUNCTION public.dispatch_errand_cascade(p_errand_id uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands; w errand_dispatch_waves;
  v_last int; v_prev_told int; v_told int; v_total int := 0; v_guard int := 0;
BEGIN
  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND OR e.status <> 'posted' OR e.expires_at <= now() THEN RETURN 0; END IF;

  LOOP
    -- A hard stop, so a future waves table that somehow loops cannot spin a cron job forever.
    v_guard := v_guard + 1;
    EXIT WHEN v_guard > 10;

    SELECT COALESCE(max(a.wave), 0) INTO v_last
      FROM errand_dispatch_attempts a WHERE a.errand_id = e.id;

    SELECT * INTO w FROM errand_dispatch_waves WHERE wave = v_last + 1;
    EXIT WHEN NOT FOUND;                       -- ladder exhausted; the nudge takes over

    SELECT a.runners_told INTO v_prev_told
      FROM errand_dispatch_attempts a WHERE a.errand_id = e.id AND a.wave = v_last;

    -- Respect the delay unless the wave before this one reached nobody.
    IF COALESCE(v_prev_told, 0) > 0
       AND e.created_at + make_interval(secs => w.after_secs) > now() THEN
      EXIT;
    END IF;

    v_told  := public.dispatch_errand_wave(e.id, w.wave);
    v_total := v_total + v_told;

    EXIT WHEN v_told > 0;                      -- somebody was told: let them have their head start
  END LOOP;

  RETURN v_total;
END; $$;
REVOKE ALL ON FUNCTION public.dispatch_errand_cascade(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_errand_cascade(uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) post_errand cascades instead of firing one wave and hoping.
--
-- CREATE OR REPLACE with an IDENTICAL signature — adding a parameter would make an overload
-- PostgREST could not resolve against the existing call. Only the dispatch line differs from
-- 20260830120000.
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

  -- 🔴 was: dispatch_errand_wave(v_id, 1). If no proven runner was within 5 km, that told nobody
  -- and the errand then sat for six hours while the sweep re-attempted the same wave every minute.
  PERFORM public.dispatch_errand_cascade(v_id);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) The sweep, reading its position from attempts and delegating the ladder to the cascade.
CREATE OR REPLACE FUNCTION public.sweep_errand_dispatch()
RETURNS TABLE (widened int, nudged int, expired int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r RECORD; v_wide int := 0; v_nudge int := 0; v_exp int := 0;
BEGIN
  -- (a) widen. The cascade decides how far to go and whether any delay still applies.
  FOR r IN SELECT e.id FROM errands e
            WHERE e.status = 'posted' AND e.expires_at > now()
  LOOP
    IF public.dispatch_errand_cascade(r.id) > 0 THEN v_wide := v_wide + 1; END IF;
  END LOOP;

  /* (b) the customer's escape valve. Once the last wave has RUN — not "reached someone", which is
     the same mistake as (b) in the header — and nobody has taken it, say so and hand back control.
     This is a message, not an automatic change: raising someone's price without asking is not a fix. */
  FOR r IN SELECT e.id, e.customer_id, e.title FROM errands e
            WHERE e.status = 'posted' AND e.expires_at > now()
              AND e.created_at < now() - interval '20 minutes'
              AND EXISTS (SELECT 1 FROM errand_dispatch_attempts a
                           WHERE a.errand_id = e.id
                             AND a.wave = (SELECT max(wave) FROM errand_dispatch_waves))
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) What the customer is allowed to be told about their own errand's dispatch.
--
-- Counts and a radius, never WHO. The page used to say "Runners nearby have been notified"
-- unconditionally, which was false on every errand ever posted; this is what makes an honest
-- sentence possible.
CREATE OR REPLACE FUNCTION public.errand_dispatch_summary(p_errand_id uuid)
RETURNS TABLE (runners_told int, waves_run int, widest_radius_km double precision, exhausted boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_owner uuid;
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  SELECT e.customer_id INTO v_owner FROM errands e WHERE e.id = p_errand_id;
  IF v_owner IS NULL THEN RETURN; END IF;
  IF v_owner <> uid AND NOT public.is_admin() THEN RETURN; END IF;

  RETURN QUERY
    SELECT COALESCE(sum(a.runners_told), 0)::int,
           count(*)::int,
           COALESCE(max(w.radius_km), 0)::double precision,
           -- the ladder has been run to its end and still nobody has been reached
           (COALESCE(max(a.wave), 0) >= (SELECT max(wave) FROM errand_dispatch_waves))
      FROM errand_dispatch_attempts a
      LEFT JOIN errand_dispatch_waves w ON w.wave = a.wave
     WHERE a.errand_id = p_errand_id;
END; $$;
REVOKE ALL ON FUNCTION public.errand_dispatch_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_dispatch_summary(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) Assertions. The bug this migration fixes was invisible for weeks precisely because nothing
--    checked it, so the check ships with the fix.
DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.dispatch_errand_cascade(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.dispatch_errand_cascade(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'dispatch_errand_cascade is executable by a client';
  END IF;

  IF has_table_privilege('anon', 'public.errand_dispatch_attempts', 'SELECT') THEN
    RAISE EXCEPTION 'anon can read dispatch attempts';
  END IF;

  -- The sweep must no longer read its ladder position from the hit-only table.
  IF EXISTS (SELECT 1 FROM pg_proc
              WHERE proname = 'sweep_errand_dispatch'
                AND prosrc LIKE '%max(d.wave)%FROM errand_dispatch_log%') THEN
    RAISE EXCEPTION 'sweep_errand_dispatch still reads its position from errand_dispatch_log';
  END IF;
END $$;

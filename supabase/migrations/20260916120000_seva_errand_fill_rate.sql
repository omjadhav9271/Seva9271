/* Seva — Saathi: the three things that decide whether an errand gets done.
 *
 * The live numbers said where to look: ONE eligible runner, a 22% fill rate, and two of nine
 * errands STRUCTURALLY unservable — above the goods gate, shown to the only runner as a locked
 * card with no action on it. Dispatch now reaches people (20260909120000) and they can be paid
 * (20260908120000), so what is left is whether an errand can be taken at all, whether anyone wants
 * it, and whether either side can judge it before committing.
 *
 * 1. CAN THEY TAKE IT — `prepaid_goods`. The goods gate exists because the runner holds the
 *    customer's cash. If the customer pays the shop themselves, the runner holds nothing and the
 *    gate has nothing to protect. That single flag turns the entire high-value segment from
 *    "needs Silver" into "anyone can do this" at zero trust cost, which on a one-runner
 *    marketplace is the largest available lever on fill rate.
 *
 *    THE CUSTOMER DECLARES IT AT POST TIME, rather than a runner requesting it mid-flow. It is
 *    their money and their call, it needs no round trip, and — now that both sides have each
 *    other's phone number — "I'm at the counter, send them ₹4,800" is a call, not a feature.
 *
 * 2. DO THEY WANT IT — `needed_by`. Urgency is the main axis of an errand and it was nowhere: a
 *    customer could not say "within the hour" and a runner could not tell that from "sometime
 *    today". Every errand looked equally urgent, which means none did. It also drives expiry,
 *    which was a flat six hours whatever the job.
 *
 * 3. CAN THEY JUDGE IT — the customer, on the runner's feed. The asymmetry was pointed the wrong
 *    way: the customer saw the runner's tier, score and history, and the person taking the
 *    physical risk of going to a stranger's address saw nothing at all.
 *
 *    🔴 A COARSE SIGNAL, NOT THE PRIVATE NUMBER. reputation_snapshots policy says a customer's own
 *    reputation is private to them, and open_errands is SECURITY DEFINER so it could return
 *    anything. It deliberately does not: the runner gets how many errands the customer has settled
 *    and, only once at least three runners have rated them, their average. Below that it says
 *    "new" rather than showing a number one bad night could have set. Evidence, not a dossier.
 */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The two new facts about an errand.
ALTER TABLE errands ADD COLUMN IF NOT EXISTS needed_by     TIMESTAMPTZ;
ALTER TABLE errands ADD COLUMN IF NOT EXISTS prepaid_goods BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN errands.prepaid_goods IS
  'The customer pays the merchant directly, so the runner never holds their money and the goods-value gate does not apply. See errand_custody().';
COMMENT ON COLUMN errands.needed_by IS
  'When the customer needs it done. Drives feed order and expiry; NULL means no stated deadline.';

/* One definition of "how much of the customer's money is in this runner's hands", used by every
   place that asks. Three call sites computed it inline before, which is two chances for them to
   disagree the next time the rule changes. */
CREATE OR REPLACE FUNCTION public.errand_custody(p_goods numeric, p_prepaid boolean)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN COALESCE(p_prepaid, false) THEN 0 ELSE COALESCE(p_goods, 0) END;
$$;
REVOKE ALL ON FUNCTION public.errand_custody(numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_custody(numeric, boolean) TO authenticated, service_role;

-- The readable columns grow by two. errands is on column-level grants, so a new column is
-- invisible until named — and pickup/drop addresses stay withheld, as ever.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'errands'
     AND column_name NOT IN ('pickup_address','drop_address','pickup_lat','pickup_lng',
                             'drop_lat','drop_lng','pickup_geo');
  EXECUTE 'REVOKE SELECT ON public.errands FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errands TO authenticated', cols);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) post_errand learns both. DROP first: CREATE OR REPLACE cannot add a parameter without
--    leaving an overload PostgREST resolves by guessing, which the 20260830120000 header warns
--    about. Every caller (the client, and repost_errand below) is updated in the same change.
DROP FUNCTION IF EXISTS public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision);

CREATE OR REPLACE FUNCTION public.post_errand(
  p_title text, p_description text, p_errand_fee numeric,
  p_goods_estimate numeric DEFAULT 0,
  p_pickup_address text DEFAULT NULL, p_pickup_pincode text DEFAULT NULL,
  p_pickup_lat double precision DEFAULT NULL, p_pickup_lng double precision DEFAULT NULL,
  p_drop_address text DEFAULT NULL, p_drop_pincode text DEFAULT NULL,
  p_drop_lat double precision DEFAULT NULL, p_drop_lng double precision DEFAULT NULL,
  p_needed_by timestamptz DEFAULT NULL, p_prepaid_goods boolean DEFAULT false
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_id uuid; v_expires timestamptz;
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

  /* Expiry follows the deadline. A flat six hours outlived an errand needed within the hour and
     cut short one needed tomorrow morning; a week is the ceiling because a runner's feed full of
     next-month errands is a dead feed. */
  v_expires := CASE
    WHEN p_needed_by IS NULL THEN now() + interval '6 hours'
    ELSE LEAST(p_needed_by, now() + interval '7 days')
  END;

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng,
                       drop_address, drop_pincode, drop_lat, drop_lng,
                       needed_by, prepaid_goods, expires_at)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), NULLIF(btrim(COALESCE(p_pickup_pincode, '')), ''),
          p_pickup_lat, p_pickup_lng,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), NULLIF(btrim(COALESCE(p_drop_pincode, '')), ''),
          p_drop_lat, p_drop_lng,
          p_needed_by, COALESCE(p_prepaid_goods, false), v_expires)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0),
                             'prepaid_goods', COALESCE(p_prepaid_goods, false),
                             'needed_by', p_needed_by));

  PERFORM public.dispatch_errand_cascade(v_id);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision,timestamptz,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision,timestamptz,boolean) TO authenticated;

-- repost_errand calls it, so it moves with it. The deadline is deliberately NOT copied: a deadline
-- is a fact about the day the errand was first posted, and reposting it tomorrow with yesterday's
-- deadline would be rejected by the validation above anyway.
CREATE OR REPLACE FUNCTION public.repost_errand(p_errand_id uuid, p_errand_fee numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_new uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  IF e.customer_id <> auth.uid() THEN RAISE EXCEPTION 'only the customer can post it again'; END IF;
  IF e.status NOT IN ('cancelled','expired') THEN
    RAISE EXCEPTION 'that errand is not finished with — only a cancelled or expired one can be posted again';
  END IF;

  v_new := public.post_errand(
    e.title, e.description, COALESCE(p_errand_fee, e.errand_fee), e.goods_estimate,
    e.pickup_address, e.pickup_pincode, e.pickup_lat, e.pickup_lng,
    e.drop_address, e.drop_pincode, e.drop_lat, e.drop_lng,
    NULL, e.prepaid_goods);

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_new, NULL, 'posted', auth.uid(), 'customer',
          jsonb_build_object('event', 'reposted_from', 'errand_id', e.id));
  RETURN v_new;
END; $$;
REVOKE ALL ON FUNCTION public.repost_errand(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repost_errand(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) The gate reads custody, not the sticker price.
CREATE OR REPLACE FUNCTION public.accept_errand(p_errand_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); t record; v_upi text; v_custody numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN
    RAISE EXCEPTION 'Only an approved Saathi runner can accept an errand';
  END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  IF e.customer_id = auth.uid() THEN RAISE EXCEPTION 'you cannot run your own errand'; END IF;
  IF e.status <> 'posted' THEN RAISE EXCEPTION 'this errand is no longer open'; END IF;
  IF e.expires_at <= now() THEN RAISE EXCEPTION 'this errand has expired'; END IF;

  IF EXISTS (SELECT 1 FROM errand_events ev
              WHERE ev.errand_id = e.id
                AND ev.meta->>'event' = 'runner_abandoned'
                AND ev.meta->>'runner_id' = v_runner::text) THEN
    RAISE EXCEPTION 'You dropped this errand earlier, so it has gone to other runners.';
  END IF;

  SELECT sp.upi_vpa INTO v_upi FROM service_providers sp WHERE sp.id = v_runner;
  IF v_upi IS NULL THEN
    RAISE EXCEPTION 'Add your UPI ID before taking errands — your customer pays you directly, so we need somewhere to send them.';
  END IF;

  -- 🔴 THE GOODS-VALUE GATE, now measured on CUSTODY. A prepaid errand puts none of the
  -- customer's money in the runner's hands, so there is nothing for the tier to protect.
  v_custody := public.errand_custody(e.goods_estimate, e.prepaid_goods);
  IF NOT public.errand_within_goods_limit(v_runner, v_custody) THEN
    SELECT * INTO t FROM public.runner_tier(v_runner) rt;
    RAISE EXCEPTION 'This errand handles ₹% of the customer''s money, above your % limit of ₹%. Errands with no goods money have no limit.',
      trim_scale(v_custody), t.label, trim_scale(t.goods_limit);
  END IF;

  UPDATE errands SET runner_id = v_runner, status = 'accepted', accepted_at = now()
   WHERE id = e.id;
  UPDATE errand_fee_offers SET status = 'expired', responded_at = now()
   WHERE errand_id = e.id AND status = 'pending';

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, 'posted', 'accepted', auth.uid(), 'runner',
          jsonb_build_object('fee', e.errand_fee));
  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (e.customer_id, 'A runner accepted your errand',
          'Your errand "' || e.title || '" was accepted for ₹' || trim_scale(e.errand_fee) ||
          '. They can now see the address, and you can see how to pay them.', 'success',
          '/services/saathi/' || e.id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.accept_errand(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_errand(uuid) TO authenticated;

-- Dispatch stops filtering out runners who could take a prepaid errand perfectly well.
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
       AND sp.user_id <> e.customer_id
       AND (sp.category_id = v_saathi
            OR EXISTS (SELECT 1 FROM provider_services ps
                        WHERE ps.provider_id = sp.id AND ps.category_id = v_saathi))
       AND (e.pickup_geo IS NULL
            OR ST_DWithin(sp.geo, e.pickup_geo, w.radius_km * 1000))
       AND (NOT w.top_only OR COALESCE(sp.trust_tier, 1) >= 2 OR COALESCE(sp.reputation_score, 0) >= 4.0)
       AND public.errand_within_goods_limit(sp.id, v_custody)
       AND sp.upi_vpa IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM errand_dispatch_log d
                        WHERE d.errand_id = e.id AND d.runner_id = sp.id)
     ORDER BY COALESCE(sp.reputation_score, 0) DESC,
              ST_Distance(sp.geo, e.pickup_geo) ASC,
              sp.id
     LIMIT w.max_runners
  LOOP
    INSERT INTO errand_dispatch_log (errand_id, runner_id, wave) VALUES (e.id, r.id, p_wave)
    ON CONFLICT DO NOTHING;
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (r.user_id, 'Errand near you',
            '"' || e.title || '" — ₹' || trim_scale(e.errand_fee) || ' fee' ||
            CASE WHEN v_custody > 0
                 THEN ', ₹' || trim_scale(v_custody) || ' of goods'
                 WHEN e.prepaid_goods THEN ', nothing to pay for'
                 ELSE '' END || '.',
            'info', '/services/saathi/runner');
    n := n + 1;
  END LOOP;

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
-- 4) The feed: urgency, custody, and who posted it.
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
         CASE WHEN v_geo IS NULL OR e.pickup_geo IS NULL THEN NULL
              ELSE round((ST_Distance(e.pickup_geo, v_geo) / 1000)::numeric, 1)::double precision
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
         /* Who they would be dealing with. Counts and, once it means something, an average —
            never the private composite score. See the header.

            Every provider_to_customer review counts, not just errand ones: /trust promises "it is
            the same reputation everywhere", and a customer who is reliably awful to plumbers is
            information a runner is entitled to. The errands-settled count beside it stays
            errand-specific, because that one is about experience with THIS flow. */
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
     AND (v_geo IS NULL OR e.pickup_geo IS NULL
          OR ST_DWithin(e.pickup_geo, v_geo, p_radius_km * 1000))
   /* Soonest deadline first — an errand needed within the hour outranks one posted earlier with
      no deadline at all. NULLS LAST so "whenever" sinks below "by 6pm" rather than floating on
      created_at alone. e.id keeps the order total, so offset paging stays stable. */
   ORDER BY e.needed_by ASC NULLS LAST, e.created_at DESC, e.id
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
END; $$;
REVOKE ALL ON FUNCTION public.open_errands(double precision, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_errands(double precision, int) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Assertions.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.open_errands(double precision,int)', 'EXECUTE') THEN
    RAISE EXCEPTION 'open_errands is executable by anon';
  END IF;
  -- A prepaid errand must be gate-exempt, whatever the sticker price.
  IF public.errand_custody(50000, true) <> 0 THEN
    RAISE EXCEPTION 'errand_custody does not exempt a prepaid errand';
  END IF;
  IF public.errand_custody(50000, false) <> 50000 THEN
    RAISE EXCEPTION 'errand_custody lost the goods value';
  END IF;
  -- The feed must not have picked up an address on the way through.
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'open_errands'
              AND prosrc LIKE '%e.pickup_address%') THEN
    RAISE EXCEPTION 'open_errands exposes an address';
  END IF;
END $$;

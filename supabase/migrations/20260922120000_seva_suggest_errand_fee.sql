/* Seva — Saathi: an under-priced errand dies silently, and the customer blames the marketplace.
 *
 * THE PROBLEM. The fee is a bare number with a ₹60 default and no guidance. A first-time customer
 * has no idea what a local errand is worth, so they guess — and the data has a ₹5 fee against ₹200
 * of shopping, which no runner will ever take. Nothing happens, the errand expires, and the
 * conclusion drawn is "there are no runners here" rather than "my price was wrong". That
 * misattribution is expensive: the customer does not come back, and nothing in the product ever
 * told them.
 *
 * WHAT WE CAN AND CANNOT PRICE FROM. There is no destination on a Saathi errand — one anchor is
 * all dispatch needs (20260907120000) — so there is no trip distance to price on, and inventing
 * one would be worse than admitting it. What we do have is urgency, how much of the customer's
 * money the runner carries, and, increasingly, what fees have actually been ACCEPTED near them.
 *
 * 🔴 IT SAYS WHICH ONE IT IS USING. With enough local history the range comes from fees that real
 * runners really took, and the copy says so. Below that threshold it is a starting guide and the
 * copy says THAT — because a made-up number presented as evidence is how a marketplace teaches
 * people to distrust its numbers, and this one is easy to get wrong early when the sample is three
 * errands from one runner. The guide is deliberately boring; the observed figure is the product.
 *
 * The whole thing is advisory. post_errand does not enforce it: a customer who wants to offer ₹20
 * may, and will be told what usually happens at ₹20.
 */

CREATE OR REPLACE FUNCTION public.suggest_errand_fee(
  p_pincode text DEFAULT NULL,
  p_needed_by timestamptz DEFAULT NULL,
  p_goods numeric DEFAULT 0,
  p_prepaid boolean DEFAULT false
) RETURNS TABLE (
  suggested_min numeric, suggested_max numeric,
  basis text,             -- 'observed' when it comes from fees runners actually took
  sample_n int,
  typical_accepted numeric,
  unfilled_below numeric  -- the middle of the fees that went unclaimed; NULL if too few to say
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c_min_sample constant int := 5;   -- below this, local history is anecdote, not evidence
  v_district text := NULLIF(left(btrim(COALESCE(p_pincode, '')), 3), '');
  v_custody numeric := public.errand_custody(p_goods, p_prepaid);
  v_mins numeric;
  v_base numeric := 50;             -- a short local errand, nothing carried, no rush
  v_n int := 0; v_p40 numeric; v_p70 numeric; v_med numeric; v_dead numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  /* ── the guide ────────────────────────────────────────────────────────────
     Three inputs, each with a reason a person would recognise: how fast they need it, how much of
     their money is riding on it, and nothing else — because nothing else is known. */
  v_mins := CASE WHEN p_needed_by IS NULL THEN NULL
                 ELSE EXTRACT(EPOCH FROM (p_needed_by - now())) / 60 END;
  v_base := v_base + CASE
    WHEN v_mins IS NULL      THEN -10   -- no deadline: someone can fit it around another job
    WHEN v_mins <= 90        THEN  40   -- drop what you are doing
    WHEN v_mins <= 240       THEN  20
    ELSE                            0
  END;
  -- Carrying someone's cash is responsibility, and responsibility is part of the fee. Capped,
  -- because a ₹20,000 shop is not a ₹400 errand — it is the same walk with more at stake.
  v_base := v_base + LEAST(100, round(v_custody * 0.02, 0));
  v_base := GREATEST(40, v_base);

  /* ── what actually gets taken around here ─────────────────────────────────
     Errands that reached a runner, in the same postal district, in the last 90 days. The FINAL
     fee, so a counter-offer or a raise counts as what it really took to get it done. */
  IF v_district IS NOT NULL THEN
    SELECT count(*)::int,
           percentile_cont(0.40) WITHIN GROUP (ORDER BY e.errand_fee),
           percentile_cont(0.70) WITHIN GROUP (ORDER BY e.errand_fee),
           percentile_cont(0.50) WITHIN GROUP (ORDER BY e.errand_fee)
      INTO v_n, v_p40, v_p70, v_med
      FROM errands e
     WHERE left(COALESCE(e.pickup_pincode, ''), 3) = v_district
       AND e.accepted_at IS NOT NULL
       AND e.created_at > now() - interval '90 days';

    -- And where they die. Only worth saying with enough of them to be a pattern.
    SELECT percentile_cont(0.50) WITHIN GROUP (ORDER BY e.errand_fee)
      INTO v_dead
      FROM errands e
     WHERE left(COALESCE(e.pickup_pincode, ''), 3) = v_district
       AND e.status = 'expired'
       AND e.created_at > now() - interval '90 days'
    HAVING count(*) >= c_min_sample;
  END IF;

  IF v_n >= c_min_sample THEN
    RETURN QUERY SELECT
      round(v_p40 / 10) * 10, round(v_p70 / 10) * 10,
      'observed'::text, v_n, round(v_med, 0), round(v_dead, 0);
  ELSE
    RETURN QUERY SELECT
      round(v_base / 10) * 10, round(v_base * 1.4 / 10) * 10,
      'guide'::text, v_n, NULL::numeric, round(v_dead, 0);
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public.suggest_errand_fee(text, timestamptz, numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_errand_fee(text, timestamptz, numeric, boolean) TO authenticated;

DO $$
DECLARE r record;
BEGIN
  IF has_function_privilege('anon', 'public.suggest_errand_fee(text,timestamptz,numeric,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'suggest_errand_fee is executable by anon';
  END IF;
END $$;

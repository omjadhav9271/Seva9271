/* Two flaws in 20260922120000, caught by reading its own output rather than by trusting it.
 *
 * 1. WITH LOCAL HISTORY IT STOPPED LISTENING. When enough nearby errands had been accepted, the
 *    range came straight from their percentiles — so "no rush, nothing carried" and "within the
 *    hour, carrying ₹2,000" both returned ₹140–200. The observed figure told you what errands
 *    around here cost on average, which is not the question; the question is what THIS errand
 *    costs. Local history should set the BASE and the inputs should still move it.
 *
 * 2. IT REPORTED A PRICE SIGNAL THAT WAS A SUPPLY SIGNAL. `unfilled_below` was the median fee of
 *    expired errands, and it came back at ₹235 — ABOVE the suggested range, which reads as
 *    nonsense to anyone doing the arithmetic. The reason is that most errands here expired because
 *    dispatch reached nobody, not because the money was poor. /admin/errands says exactly that in
 *    its own copy — "this is a supply or a matching problem, never a fee problem" — so reporting
 *    the same rows as a pricing hint contradicts it. It now counts only errands that WERE told to
 *    at least one runner and still went unclaimed. That is a real price signal; the rest is noise
 *    wearing its clothes.
 */
CREATE OR REPLACE FUNCTION public.suggest_errand_fee(
  p_pincode text DEFAULT NULL,
  p_needed_by timestamptz DEFAULT NULL,
  p_goods numeric DEFAULT 0,
  p_prepaid boolean DEFAULT false
) RETURNS TABLE (
  suggested_min numeric, suggested_max numeric,
  basis text, sample_n int,
  typical_accepted numeric,
  unfilled_below numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c_min_sample constant int := 5;
  v_district text := NULLIF(left(btrim(COALESCE(p_pincode, '')), 3), '');
  v_custody numeric := public.errand_custody(p_goods, p_prepaid);
  v_mins numeric;
  v_base numeric;
  v_n int := 0; v_med numeric; v_dead numeric; v_basis text := 'guide';
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  /* What a plain local errand goes for. With enough nearby history that is the observed median;
     without it, a deliberately boring ₹50 starting point. Either way it is only the BASE. */
  IF v_district IS NOT NULL THEN
    SELECT count(*)::int, percentile_cont(0.50) WITHIN GROUP (ORDER BY e.errand_fee)
      INTO v_n, v_med
      FROM errands e
     WHERE left(COALESCE(e.pickup_pincode, ''), 3) = v_district
       AND e.accepted_at IS NOT NULL
       AND e.created_at > now() - interval '90 days';
  END IF;

  IF v_n >= c_min_sample THEN
    v_base := v_med; v_basis := 'observed';
  ELSE
    v_base := 50;    v_basis := 'guide';
  END IF;

  /* The inputs move it, whichever base we started from. This is the half that was missing:
     urgency and responsibility are properties of THIS errand and do not average away. */
  v_mins := CASE WHEN p_needed_by IS NULL THEN NULL
                 ELSE EXTRACT(EPOCH FROM (p_needed_by - now())) / 60 END;
  v_base := v_base * CASE
    WHEN v_mins IS NULL THEN 0.85   -- no deadline: it can be fitted around another job
    WHEN v_mins <= 90   THEN 1.40   -- drop what you are doing
    WHEN v_mins <= 240  THEN 1.15
    ELSE                     1.00
  END;
  -- Carrying someone's cash is responsibility. Capped, because a ₹20,000 shop is the same walk
  -- with more at stake, not a ₹400 errand.
  v_base := v_base + LEAST(100, round(v_custody * 0.02, 0));
  v_base := GREATEST(40, v_base);

  /* Where errands actually die for want of money: told to at least one runner, and still nobody
     took it. An errand nobody heard about says nothing about its price. */
  IF v_district IS NOT NULL THEN
    SELECT percentile_cont(0.50) WITHIN GROUP (ORDER BY e.errand_fee)
      INTO v_dead
      FROM errands e
     WHERE left(COALESCE(e.pickup_pincode, ''), 3) = v_district
       AND e.status = 'expired'
       AND e.created_at > now() - interval '90 days'
       AND EXISTS (SELECT 1 FROM errand_dispatch_attempts a
                    WHERE a.errand_id = e.id AND a.runners_told > 0)
    HAVING count(*) >= c_min_sample;
  END IF;

  RETURN QUERY SELECT
    round(v_base / 10) * 10,
    round(v_base * 1.35 / 10) * 10,
    v_basis, v_n,
    CASE WHEN v_basis = 'observed' THEN round(v_med, 0) ELSE NULL END,
    round(v_dead, 0);
END; $$;
REVOKE ALL ON FUNCTION public.suggest_errand_fee(text, timestamptz, numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_errand_fee(text, timestamptz, numeric, boolean) TO authenticated;

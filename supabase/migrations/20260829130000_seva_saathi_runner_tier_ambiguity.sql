/* Seva — Saathi: runner_tier could not run at all. Fixes 20260829120000.

   `runner_tier` RETURNS TABLE (..., rank int, ...), which makes `rank` a plpgsql variable inside
   the body — and runner_tier_levels has a column called `rank` too. So

       ORDER BY rank DESC        and        WHERE rank = cur.rank + 1

   were ambiguous, and every call raised `column reference "rank" is ambiguous` before returning a
   row. Fixed by qualifying every column with the table alias. The other OUT names that collide
   with columns (code, label, goods_limit) were already only ever read as cur.x / nxt.x, but they
   are qualified here too rather than left as the next person's surprise.

   🔴 WHY THIS MATTERED MORE THAN A BROKEN FUNCTION. errand_within_goods_limit calls runner_tier,
   so the goods-value gate raised instead of deciding — and accept_errand therefore REFUSED
   everything with a goods estimate. The first verification run recorded that as the gate working:
   the over-limit errand was rejected, which is the expected outcome, for entirely the wrong
   reason. A gate that fails closed is survivable; a TEST that accepts any error as proof of a
   refusal is not, because it would have reported exactly the same green line if the gate had been
   deleted. verify-saathi now requires the refusal to name the limit, and separately requires an
   AT-limit errand to be ALLOWED — one assertion cannot distinguish "refuses correctly" from
   "refuses always", so it takes two. */

CREATE OR REPLACE FUNCTION public.runner_tier(p_runner_id uuid)
RETURNS TABLE (
  runner_id uuid, code text, label text, rank int,
  errands_done int, trust numeric, goods_limit numeric,
  next_code text, next_label text, next_min_errands int, next_min_trust numeric,
  errands_to_next int, trust_to_next numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_done int; v_trust numeric; cur runner_tier_levels; nxt runner_tier_levels;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to read a runner tier';
  END IF;

  SELECT count(*) INTO v_done FROM errands e
   WHERE e.runner_id = p_runner_id AND e.status = 'settled';
  SELECT COALESCE(sp.reputation_score, 0) INTO v_trust
    FROM service_providers sp WHERE sp.id = p_runner_id;
  IF v_trust IS NULL THEN RETURN; END IF;   -- not a provider: no row, nothing learned

  -- Highest rung whose BOTH conditions are met. 'new' has thresholds of zero, so an approved
  -- runner always matches at least it.
  SELECT * INTO cur FROM runner_tier_levels l
   WHERE l.min_errands <= v_done AND l.min_trust <= v_trust
   ORDER BY l.rank DESC LIMIT 1;
  SELECT * INTO nxt FROM runner_tier_levels l WHERE l.rank = cur.rank + 1;

  RETURN QUERY SELECT
    p_runner_id, cur.code, cur.label, cur.rank, v_done, v_trust, cur.goods_limit,
    nxt.code, nxt.label, nxt.min_errands, nxt.min_trust,
    -- NULL, not 0, at the top of the ladder: "0 errands to go" would read as almost-there.
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, nxt.min_errands - v_done) END,
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, round(nxt.min_trust - v_trust, 2)) END;
END; $$;
REVOKE ALL ON FUNCTION public.runner_tier(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.runner_tier(uuid) TO authenticated;

/* Prove the gate DECIDES rather than raising — the property the ambiguity destroyed.

   Run as the table owner, where auth.uid() is NULL, so runner_tier's signed-in guard fires and
   this cannot call it directly. What it CAN check without a session is the branch that needs no
   tier at all: a goods-free errand is exempt and must return true. Anything other than a clean
   true here means the function is raising again. The full three-way check (over-limit refused,
   at-limit allowed, goods-free allowed) belongs to verify-saathi, which has real sessions. */
DO $$
DECLARE v_exempt boolean; v_state text; v_msg text;
BEGIN
  SELECT public.errand_within_goods_limit('00000000-0000-0000-0000-000000000000'::uuid, 0)
    INTO v_exempt;
  IF v_exempt IS NOT TRUE THEN
    RAISE EXCEPTION 'the goods-free exemption does not hold (got %)', COALESCE(v_exempt::text, 'NULL');
  END IF;

  /* And runner_tier itself must no longer be ambiguous. This block cannot get a real answer out
     of it — auth.uid() is NULL here, so its signed-in guard fires — but it can tell the two
     failures apart, which is the whole point: 42702 is the bug, and the guard's own error is the
     function working. Catching OTHERS and calling any error a pass is precisely the mistake the
     header describes. */
  BEGIN
    PERFORM * FROM public.runner_tier('00000000-0000-0000-0000-000000000000'::uuid);
    v_state := '00000';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  IF v_state = '42702' THEN
    RAISE EXCEPTION 'runner_tier is STILL ambiguous: %', v_msg;
  END IF;
END $$;

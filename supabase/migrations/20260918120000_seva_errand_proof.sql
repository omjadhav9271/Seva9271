/* Seva — Saathi: the majority of errands finished on nobody's word but the runner's.
 *
 * THE HOLE THIS CLOSES. Completion asked for one thing — "a photo of the bill" — and when there
 * were no goods it said plainly that none was needed and none was expected. That is correct about
 * a BILL and wrong about the job: queue for me, drop these keys, collect this parcel, pay this
 * bill are the majority of errands and the whole goods-free segment deliberately opened to new
 * runners, and every one of them ended with the customer having only the runner's word for it.
 *
 * It became urgent the moment errands could be disputed (20260913120000). An admin adjudicating
 * `goods_not_delivered` or `work_not_done` on a goods-free errand has two people's text and
 * nothing else — and the dispute evidence panel cannot take files for an errand, because evidence
 * storage is keyed on a booking. The proof attached at completion is therefore the ONLY artefact
 * a case can turn on, which makes "none is expected of you" the wrong default.
 *
 * WHAT CHANGES: the ask widens from a bill to proof-of-whatever-this-was, on every errand.
 * `receipt_url` keeps its name — renaming it would touch complete_errand, the reputation engine,
 * the storage paths and the client for no gain — but its MEANING is now "the evidence this was
 * done", and the comment below says so.
 *
 * HOW THE FUNCTION BELOW WAS PRODUCED, because it matters. compute_reputation is 128 lines of
 * calibrated arithmetic and CREATE OR REPLACE cannot patch a body, so it has to be restated in
 * full. Restating it FROM MEMORY produced eight silent differences on the first attempt — decay
 * 0.0035 against the real 0.0077, a 0.6/0.4 review/ops blend against the engine's 0.7/0.3, the
 * rater weight read from profiles instead of reputation_snapshots, booking completion counted on
 * 'completed' instead of ('paid','reviewed') — any one of which would have silently re-tuned the
 * reputation of all 1,094 providers under cover of a receipt change. So the body here was
 * produced by fetching the LIVE pg_proc source and patching three hunks in it programmatically,
 * and the diff was read before it was applied: one constant added, one comment rewritten, one
 * line of logic changed. Do the same next time.
 *
 * 🔴 NOT RETROACTIVE, DELIBERATELY. receipt_compliance previously counted only errands that
 * handled goods money, so every goods-free errand ever settled has no proof — correctly, because
 * none was asked for. Widening the denominator over all history would mark every one of those
 * non-compliant and drop every runner's score overnight for failing a rule that did not exist when
 * they worked. The measure therefore starts at a cutoff and only counts errands settled after it.
 * A scoring change that silently rewrites the past is indistinguishable from a bug to the person
 * whose score moved.
 */

COMMENT ON COLUMN errands.receipt_url IS
  'Proof the errand was done — the bill when goods were bought, otherwise the handover, the token, the parcel at the door. Storage key in errand-receipts, never a URL. Scored by receipt_compliance for errands settled after the 2026-09-07 cutoff.';

-- ─────────────────────────────────────────────────────────────────────────────
-- compute_reputation: the same term, measured over the right set.
--
-- Restated in full because CREATE OR REPLACE cannot patch a body; the ONLY change from
-- 20260831120000 is the v_receipt SELECT below. Everything else — the review weighting, the
-- Bayesian shrink, the time decay, the blend — is untouched, and a reader comparing the two
-- should find exactly one difference.
CREATE OR REPLACE FUNCTION public.compute_reputation(p_subject_type text, p_subject_id uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c_lambda     constant numeric := 0.0077;  -- time decay: ~90-day half-life (ln2/90)
  c_prior_mean constant numeric := 4.0;      -- Bayesian prior mean
  c_confidence constant numeric := 5;        -- Bayesian strength (virtual reviews)
  c_w_reviews  constant numeric := 0.7;      -- blend weight: reviews
  c_w_ops      constant numeric := 0.3;      -- blend weight: operational metrics
  c_rater_min  constant numeric := 0.5;      -- rater-weight floor
  c_rater_max  constant numeric := 2.0;      -- rater-weight ceiling
  /* When proof started being asked for on EVERY errand, not only shopping ones. Errands settled
     before this are measured under the rule that applied when they were run: widening this over
     all history would mark every goods-free errand ever settled non-compliant and drop every
     runner's score for failing a rule that did not exist when they worked. */
  c_proof_from constant timestamptz := '2026-09-07 00:00:00+00';
  v_direction text;
  v_sum_w numeric := 0; v_sum_wr numeric := 0; v_n int := 0;
  v_review_score numeric; v_ops_score numeric := 4.0; v_score numeric;
  v_completion numeric; v_cancel numeric; v_dispute numeric; v_receipt numeric := 1;
  v_nb int := 0; v_db int := 0; v_cb int := 0;      -- bookings: total / done / cancelled
  v_ne int := 0; v_de int := 0; v_ce int := 0;      -- errands:  total / done / cancelled
  v_total int;
  v_rater_rep numeric; v_time_w numeric; v_rater_w numeric;
  rec RECORD; v_breakdown jsonb;
BEGIN
  v_direction := CASE WHEN p_subject_type='provider' THEN 'customer_to_provider' ELSE 'provider_to_customer' END;

  -- ---- REVIEW component: UNCHANGED. Errand reviews are rows in `reviews`, so they arrive here
  -- ---- through the existing query with no special case — which is the entire reason they were
  -- ---- put in that table.
  FOR rec IN
    SELECT r.rating, r.reviewer_id, r.created_at FROM reviews r
    WHERE r.direction = v_direction
      AND ((p_subject_type='provider' AND r.provider_id = p_subject_id)
        OR (p_subject_type='customer' AND r.customer_id = p_subject_id))
  LOOP
    v_n := v_n + 1;
    v_time_w := exp(-c_lambda * GREATEST(0, EXTRACT(EPOCH FROM (now()-rec.created_at))/86400));
    IF p_subject_type='provider' THEN
      SELECT score INTO v_rater_rep FROM reputation_snapshots
        WHERE subject_type='customer' AND subject_id = rec.reviewer_id ORDER BY computed_at DESC LIMIT 1;
    ELSE
      SELECT rs.score INTO v_rater_rep FROM reputation_snapshots rs
        JOIN service_providers sp ON sp.id = rs.subject_id
        WHERE rs.subject_type='provider' AND sp.user_id = rec.reviewer_id ORDER BY rs.computed_at DESC LIMIT 1;
    END IF;
    v_rater_w := LEAST(c_rater_max, GREATEST(c_rater_min, COALESCE(v_rater_rep, 4.0) / 4.0));
    v_sum_w  := v_sum_w  + v_time_w * v_rater_w;
    v_sum_wr := v_sum_wr + v_time_w * v_rater_w * rec.rating;
  END LOOP;
  v_review_score := (c_confidence * c_prior_mean + v_sum_wr) / (c_confidence + v_sum_w);

  /* ---- OPERATIONAL component: POOLED over bookings AND errands ----

     count(*) FILTER (…)::numeric / count(*) is exactly the division avg() performs, so with zero
     errands every value below is identical to the previous implementation's — that neutrality is
     what §8 proves against real snapshots before this migration is allowed to commit.

     Errand statuses mirror the booking exclusions: 'posted' is a job that has not started (like
     'requested') and 'expired' is one nobody took (like a dead negotiation — not a failure by
     anybody). 'settled' is the errand's 'paid'. */
  v_dispute := public.dispute_fault_rate(p_subject_type, p_subject_id);

  IF p_subject_type='provider' THEN
    SELECT count(*), count(*) FILTER (WHERE status IN ('paid','reviewed')),
           count(*) FILTER (WHERE status='cancelled')
      INTO v_nb, v_db, v_cb
      FROM bookings WHERE provider_id = p_subject_id
        AND status NOT IN ('requested','negotiating','expired');
    SELECT count(*), count(*) FILTER (WHERE status='settled'),
           count(*) FILTER (WHERE status='cancelled')
      INTO v_ne, v_de, v_ce
      FROM errands WHERE runner_id = p_subject_id
        AND status NOT IN ('posted','expired');

    v_total := v_nb + v_ne;
    v_completion := CASE WHEN v_total = 0 THEN 1 ELSE (v_db + v_de)::numeric / v_total END;
    v_cancel     := CASE WHEN v_total = 0 THEN 0 ELSE (v_cb + v_ce)::numeric / v_total END;

    /* RECEIPT COMPLIANCE — errand-only, and neutral by construction.

       The runner's single most abusable power is spending someone else's money, and the receipt is
       the only evidence of what it actually cost. So settling a goods-handling errand without one
       costs something. It is worth at most 2 points of the operational score.

       WIDENED 2026-09-07 from goods-handling errands to ALL of them. The old reasoning, that a
       runner who only ever queues and collects has nothing to prove, is true of a BILL and false
       of the JOB. Queue for me, drop these keys, collect this parcel are the majority of errands
       and the whole goods-free segment deliberately opened to new runners, and every one of them
       ended on nobody's word but the runner's. Once errands became disputable (20260913120000)
       that left an admin nothing to weigh. Bounded by c_proof_from, so it is not retroactive. */
    SELECT COALESCE(count(*) FILTER (WHERE receipt_url IS NOT NULL)::numeric / NULLIF(count(*), 0), 1)
      INTO v_receipt
      FROM errands WHERE runner_id = p_subject_id AND status = 'settled'
        AND settled_at >= c_proof_from;

    v_ops_score := 5*v_completion - 2*v_cancel - 3*COALESCE(v_dispute,0) - 2*(1 - v_receipt);
  ELSE
    SELECT count(*), count(*) FILTER (WHERE status='cancelled')
      INTO v_nb, v_cb
      FROM bookings WHERE customer_id = p_subject_id
        AND status NOT IN ('requested','negotiating','expired');
    SELECT count(*), count(*) FILTER (WHERE status='cancelled')
      INTO v_ne, v_ce
      FROM errands WHERE customer_id = p_subject_id
        AND status NOT IN ('posted','expired');

    v_total := v_nb + v_ne;
    v_cancel := CASE WHEN v_total = 0 THEN 0 ELSE (v_cb + v_ce)::numeric / v_total END;
    v_ops_score := 5 - 2*v_cancel - 3*COALESCE(v_dispute,0);
  END IF;
  v_ops_score := LEAST(5, GREATEST(0, v_ops_score));

  -- ---- BLEND: unchanged. 0.7/0.3 are the ENGINE's constants and they govern every category.
  -- The Saathi spec proposed 0.6/0.4; adopting it here would silently re-weight all 1,094
  -- providers, which is a marketplace-wide re-tune (Step 12), not a per-category wiring decision.
  v_score := round((c_w_reviews * v_review_score + c_w_ops * v_ops_score)::numeric, 2);

  v_breakdown := jsonb_build_object(
    'review_score', round(v_review_score,2), 'review_count', v_n,
    'ops_score', round(v_ops_score,2),
    'completion', round(COALESCE(v_completion,1),3),
    'cancellation', round(COALESCE(v_cancel,0),3),
    'dispute_fault_rate', round(COALESCE(v_dispute,0),3),
    -- additive keys: existing checks assert PRESENCE of the old ones, never an exact key set
    'bookings_counted', v_nb, 'errands_counted', v_ne,
    'receipt_compliance', round(v_receipt,3),
    'params', jsonb_build_object('lambda',c_lambda,'prior',c_prior_mean,'confidence',c_confidence,
                                 'w_reviews',c_w_reviews,'w_ops',c_w_ops));

  INSERT INTO reputation_snapshots(subject_type, subject_id, score, breakdown)
  VALUES (p_subject_type, p_subject_id, v_score, v_breakdown);
  IF p_subject_type='provider' THEN
    UPDATE service_providers SET reputation_score = v_score WHERE id = p_subject_id;
  ELSE
    UPDATE profiles SET reputation_score = v_score WHERE id = p_subject_id;
  END IF;
  RETURN v_score;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- What an admin needs to see when a dispute turns on "was it actually done".
--
-- The dispute case page reads a booking bundle that an errand does not have. This is the errand's
-- equivalent: the facts of the job, whether proof was attached, and its storage key so the page
-- can mint a signed URL (the errand-receipts read policy already admits an admin).
--
-- No address and no phone. Those exist behind errand_location() and errand_contact(), which an
-- admin can call deliberately; a case view should not hand them over as a side effect of opening
-- the page.
CREATE OR REPLACE FUNCTION public.admin_errand_case(p_errand_id uuid)
RETURNS TABLE (
  id uuid, title text, description text, status text,
  errand_fee numeric, goods_estimate numeric, final_goods_cost numeric,
  prepaid_goods boolean, platform_fee numeric,
  receipt_url text, has_proof boolean,
  customer_name text, runner_name text,
  needed_by timestamptz, created_at timestamptz, accepted_at timestamptz,
  completed_at timestamptz, settled_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  RETURN QUERY
    SELECT e.id, e.title, e.description, e.status,
           e.errand_fee, e.goods_estimate, e.final_goods_cost,
           e.prepaid_goods, e.platform_fee,
           e.receipt_url, (e.receipt_url IS NOT NULL),
           p.full_name, sp.business_name,
           e.needed_by, e.created_at, e.accepted_at, e.completed_at, e.settled_at
      FROM errands e
      LEFT JOIN profiles p ON p.id = e.customer_id
      LEFT JOIN service_providers sp ON sp.id = e.runner_id
     WHERE e.id = p_errand_id;
END; $$;
REVOKE ALL ON FUNCTION public.admin_errand_case(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_errand_case(uuid) TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.admin_errand_case(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_errand_case is executable by anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'admin_errand_case'
              AND (prosrc LIKE '%pickup_address%' OR prosrc LIKE '%phone%')) THEN
    RAISE EXCEPTION 'admin_errand_case leaks an address or a phone number';
  END IF;
  -- The proof measure must be bounded by the cutoff, or it rewrites history.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'compute_reputation'
                  AND prosrc LIKE '%c_proof_from%') THEN
    RAISE EXCEPTION 'receipt_compliance is no longer bounded by the proof cutoff';
  END IF;
END $$;

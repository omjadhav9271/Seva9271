/* Seva — Saathi Phase 3: errand trust feeds the EXISTING engine. No second reputation system.

   THE WHOLE POINT, AND THE WHOLE RISK. Phase 1 gave runners a tier ladder but their reputation
   still came from bookings alone — and compute_reputation's operational term reads `bookings` and
   nothing else, so a runner with fifty settled errands and zero bookings scored a CONSTANT ops 5.
   That is the same disease this project already paid for with seeded reputation scores: a constant
   term makes the blend collapse, and ranking stops discriminating. So the engine has to learn to
   read errands.

   Which means editing a function that verify-step7 and verify-step8 assert against on a 2-decimal
   knife edge, and that every one of 1,094 providers is scored by. So the change is built to be
   PROVABLY NEUTRAL for any subject with no errands, and §8 proves it inside this migration
   against real snapshots — if a single zero-errand provider's operational score moves, the whole
   migration rolls back rather than shipping a silent re-scoring of the entire marketplace.

   Neutrality is structural, not hopeful:
     · completion and cancellation become POOLED counts (bookings + errands) instead of an avg over
       bookings. count(*) FILTER (…)::numeric / count(*) is the same exact numeric division that
       avg() performs, so with zero errands the numerator and denominator are unchanged and the
       value is identical — not close, identical.
     · receipt compliance enters as −2 × (1 − compliance) with compliance COALESCEd to 1, so a
       subject with no goods-handling errands contributes exactly zero.
     · the review term is untouched.

   ⚠️ KNOWN, AND DELIBERATELY NOT FIXED HERE. dispute_fault_rate still reads `disputes`, whose
   booking_id is NOT NULL — errands cannot be disputed through it yet, so an errand dispute is
   invisible to the fault term. Wiring disputes to errands is its own piece of work (evidence,
   admin console, settlement — and settlement for a `lead` category means something different,
   because there is no escrow to split). The errand `disputed` status exists and is counted in the
   completion denominator; nothing more. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) An errand review is an ORDINARY ROW IN `reviews`.
--
-- This is what "connect the trust" costs and buys. It costs one nullable column and a XOR check;
-- it buys every downstream thing for free — compute_reputation's review term, update_provider_rating's
-- star average, the reciprocity reveal, the rater-weighting, the nightly recompute. A separate
-- errand_reviews table would have needed all of that written again, and would have been the second
-- reputation system the build spec forbids.
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS errand_id UUID REFERENCES errands(id) ON DELETE CASCADE;

/* Exactly one subject. Verified against the live table first: all 22,699 existing rows carry a
   booking_id and no errand_id, so this validates rather than fails. */
ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_one_subject;
ALTER TABLE reviews ADD CONSTRAINT reviews_one_subject
  CHECK (num_nonnulls(booking_id, errand_id) = 1);

/* One review per side per errand. A PARTIAL index, because the table's existing
   UNIQUE (booking_id, direction) treats NULLs as distinct — so without this an errand could be
   reviewed by the same party any number of times and nothing would object. */
CREATE UNIQUE INDEX IF NOT EXISTS uniq_review_per_errand_direction
  ON reviews (errand_id, direction) WHERE errand_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reviews_errand ON reviews(errand_id) WHERE errand_id IS NOT NULL;

/* Per-dimension scores, as jsonb rather than eight more columns.

   The four booking dimensions (quality / punctuality / communication / price_fairness) get their
   own columns and keep them. Errands rate different things in each direction — honesty, care,
   speed for the runner; availability, clarity, fairness, respect for the customer — and the next
   category will rate different things again. Eight more mostly-NULL columns per category is not a
   schema, it is a spreadsheet. What the engine reads is `rating`; the dimensions are evidence
   behind it, and evidence that varies by category belongs in a self-describing shape.

   🔴 Reusing the existing rating_* columns with a per-direction MEANING was the alternative and is
   the worse one: a column whose semantics depend on another column's value is unreadable by anyone
   who does not already know the rule. */
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS dimensions JSONB;

/* The reciprocity reveal, extended. The original clause compares r2.booking_id to
   reviews.booking_id — both NULL for an errand review, and NULL = NULL is not true, so without
   this an errand review would stay hidden from the other party for the full fourteen days even
   after they had written their own. */
DROP POLICY IF EXISTS "read_revealed_reviews" ON reviews;
CREATE POLICY "read_revealed_reviews" ON reviews FOR SELECT USING (
  reviewer_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM reviews r2
     WHERE r2.direction <> reviews.direction
       AND ((r2.booking_id IS NOT NULL AND r2.booking_id = reviews.booking_id)
         OR (r2.errand_id  IS NOT NULL AND r2.errand_id  = reviews.errand_id))
  )
  OR reviews.created_at < now() - interval '14 days'
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) What each side is asked, in words — and what it is worth, in secret.
--
-- 🔴 THE LABELS AND HELP TEXT ARE PUBLIC; THE WEIGHTS ARE NOT. "Explain the dimensions at the
-- point of rating" and "never expose the raw formula weights" are both requirements, and they pull
-- in opposite directions unless the split is enforced by the DATABASE rather than by whichever
-- component happens to render the form. So `weight` loses its SELECT grant — the same mechanism
-- that hides floor_price and provider coordinates — and only the scoring function, which is
-- SECURITY DEFINER, can read it.
--
-- Why weights must stay hidden: a runner who knows honesty is worth 0.40 and speed 0.20 optimises
-- for the number instead of the job, and a customer who knows it can aim a complaint. The
-- dimensions are common knowledge because people should know what they are judged ON; the
-- arithmetic is not, because knowing it turns a measurement into a target.
CREATE TABLE IF NOT EXISTS errand_review_dimensions (
  code       TEXT NOT NULL,
  direction  TEXT NOT NULL CHECK (direction IN ('customer_to_provider','provider_to_customer')),
  label      TEXT NOT NULL,
  help       TEXT NOT NULL,
  weight     NUMERIC NOT NULL CHECK (weight > 0),
  sort_order INT NOT NULL,
  PRIMARY KEY (direction, code)
);
ALTER TABLE errand_review_dimensions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "read_errand_dimensions" ON errand_review_dimensions;
CREATE POLICY "read_errand_dimensions" ON errand_review_dimensions
  FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON errand_review_dimensions FROM authenticated, anon;
REVOKE ALL ON errand_review_dimensions FROM anon;

INSERT INTO errand_review_dimensions (code, direction, label, help, weight, sort_order) VALUES
  -- rating the RUNNER. Honesty leads because this is the one job where a stranger holds your cash.
  ('honesty',       'customer_to_provider', 'Honesty with money',
   'Did they charge you what the bill said, and show it to you?', 0.40, 1),
  ('care',          'customer_to_provider', 'Care',
   'Did what they brought back arrive in one piece, and was it what you asked for?', 0.25, 2),
  ('speed',         'customer_to_provider', 'Speed',
   'Did it take about as long as it should have?', 0.20, 3),
  ('communication', 'customer_to_provider', 'Communication',
   'Did they tell you when something changed — a shop shut, a price different from the estimate?', 0.15, 4),
  -- rating the CUSTOMER. A runner's time is the thing a bad customer wastes.
  ('availability',  'provider_to_customer', 'Reachable',
   'Could you reach them when you needed to check something?', 0.30, 1),
  ('clarity',       'provider_to_customer', 'Clear instructions',
   'Did you know what to do, where to go, and what to buy?', 0.30, 2),
  ('fairness',      'provider_to_customer', 'Paid fairly and promptly',
   'Did they reimburse what you spent and pay the fee without an argument?', 0.25, 3),
  ('respect',       'provider_to_customer', 'Respect',
   'Were you treated like a person doing a job?', 0.15, 4)
ON CONFLICT (direction, code) DO UPDATE SET
  label = EXCLUDED.label, help = EXCLUDED.help,
  weight = EXCLUDED.weight, sort_order = EXCLUDED.sort_order;

-- Column-level: everything but the weight.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'errand_review_dimensions'
    AND column_name <> 'weight';
  EXECUTE 'REVOKE SELECT ON public.errand_review_dimensions FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errand_review_dimensions TO authenticated', cols);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) submit_errand_review — the only writer of an errand review.
--
-- A NEW function, not a parameter on submit_review: adding one there would create an OVERLOAD, not
-- a replacement, and PostgREST could no longer resolve the existing 7-argument call. That trap has
-- now been paid for three times in this codebase (set_provider_service_base, search_providers, and
-- nearly again here).
--
-- Scores arrive as jsonb keyed by dimension code rather than as four positional integers, because
-- the two directions ask different questions and a positional signature would silently accept a
-- customer's "honesty" score into a runner's "availability" slot.
CREATE OR REPLACE FUNCTION public.submit_errand_review(
  p_errand_id uuid, p_scores jsonb, p_comment text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands; uid uuid := auth.uid(); v_runner_user uuid; v_direction text;
  v_sum numeric := 0; v_wsum numeric := 0; v_rating int; v_id uuid;
  v_clean jsonb := '{}'::jsonb; d RECORD; v_score int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in to leave a review'; END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  -- Settled, not merely completed: `completed` means the runner says they are done, and the money
  -- has not been confirmed. Reviewing before the money is settled invites the review to be used as
  -- leverage over the payment.
  IF e.status <> 'settled' THEN
    RAISE EXCEPTION 'you can review once the errand is settled';
  END IF;

  SELECT user_id INTO v_runner_user FROM service_providers WHERE id = e.runner_id;
  IF    uid = e.customer_id  THEN v_direction := 'customer_to_provider';
  ELSIF uid = v_runner_user  THEN v_direction := 'provider_to_customer';
  ELSE  RAISE EXCEPTION 'not a party to this errand'; END IF;

  -- Every dimension for this direction must be answered, and each 1–5. A partial review would be
  -- scored against the full weight total and silently read as a bad one.
  FOR d IN SELECT code, weight FROM errand_review_dimensions WHERE direction = v_direction LOOP
    IF p_scores IS NULL OR NOT (p_scores ? d.code) THEN
      RAISE EXCEPTION 'missing rating: %', d.code;
    END IF;
    v_score := (p_scores ->> d.code)::int;
    IF v_score < 1 OR v_score > 5 THEN RAISE EXCEPTION '% must be 1-5', d.code; END IF;
    v_sum  := v_sum + (v_score * d.weight);
    v_wsum := v_wsum + d.weight;
    v_clean := v_clean || jsonb_build_object(d.code, v_score);
  END LOOP;
  IF v_wsum = 0 THEN RAISE EXCEPTION 'no review dimensions are configured'; END IF;

  /* The overall star is COMPUTED from the dimensions, server-side. Nobody types it.
     `reviews.rating` is an integer, so the weighted composite rounds — the exact value is kept in
     dimensions->'_composite' so nothing is lost, and the engine reads `rating` exactly as it does
     for every booking review. Rounding rather than widening the column: `rating` is a Step-1
     column that update_provider_rating averages and every reputation path reads, and changing its
     type for one category's precision is not a trade worth making. */
  v_rating := LEAST(5, GREATEST(1, round(v_sum / v_wsum)::int));
  v_clean := v_clean || jsonb_build_object('_composite', round(v_sum / v_wsum, 2));

  INSERT INTO reviews (errand_id, customer_id, provider_id, reviewer_id, direction,
                       rating, comment, dimensions)
  VALUES (p_errand_id, e.customer_id, e.runner_id, uid, v_direction,
          v_rating, NULLIF(btrim(COALESCE(p_comment, '')), ''), v_clean)
  RETURNING id INTO v_id;   -- the partial unique index rejects a second review from the same side

  /* 🔴 NO REVIEW REWARD HERE, and its absence is deliberate. submit_review credits the wallet for
     a prompt booking review; the wallet is the escrow payout ledger, and paying Seva money into a
     category built so that no Seva money moves would undo the whole posture for a ₹10 incentive. */

  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (CASE WHEN v_direction = 'customer_to_provider' THEN v_runner_user ELSE e.customer_id END,
          'You were rated', 'Your rating for "' || e.title ||
          '" is in. It shows once you rate them too.', 'info', '/services/saathi/' || e.id);
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.submit_errand_review(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_errand_review(uuid, jsonb, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) 🔴 THE ENGINE LEARNS TO READ ERRANDS.
--
-- Byte-for-byte identical to the 20260804120000 version except the operational block. The review
-- component, the constants, the rater weighting, the snapshot write and the denormalisation are
-- copied verbatim rather than re-derived — this file's job is one term, not a re-tune.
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
       costs something. It is worth at most 2 points of the operational score and only over errands
       that HANDLED GOODS MONEY — a runner who only ever queues and collects has nothing to prove
       and is not asked to. No such errands ⇒ compliance 1 ⇒ the term is exactly zero. */
    SELECT COALESCE(count(*) FILTER (WHERE receipt_url IS NOT NULL)::numeric / NULLIF(count(*), 0), 1)
      INTO v_receipt
      FROM errands WHERE runner_id = p_subject_id AND status = 'settled'
        AND COALESCE(final_goods_cost, goods_estimate, 0) > 0;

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
END; $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) The nightly sweep must SEE an errand-only customer.
--    It iterated DISTINCT customer_id FROM bookings, so somebody who has only ever posted errands
--    was never recomputed — their score would sit at whatever the last errand settle left, never
--    decaying, which is precisely the drift the nightly job exists to prevent.
CREATE OR REPLACE FUNCTION public.recompute_all_reputation()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id FROM service_providers LOOP PERFORM compute_reputation('provider', r.id); END LOOP;
  FOR r IN SELECT customer_id AS id FROM bookings
           UNION
           SELECT customer_id AS id FROM errands
  LOOP PERFORM compute_reputation('customer', r.id); END LOOP;
END; $$;
REVOKE EXECUTE ON FUNCTION public.recompute_all_reputation() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_all_reputation() TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) A cancelled errand changes the operational term, so it must recompute — settle already did.
CREATE OR REPLACE FUNCTION public.cancel_errand(p_errand_id uuid, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); v_role text; v_runner_user uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;

  IF    e.customer_id = auth.uid()                       THEN v_role := 'customer';
  ELSIF v_runner IS NOT NULL AND e.runner_id = v_runner  THEN v_role := 'runner';
  ELSE  RAISE EXCEPTION 'not a party to this errand'; END IF;

  IF e.status NOT IN ('posted','accepted','in_progress') THEN
    RAISE EXCEPTION 'this errand can no longer be cancelled';
  END IF;

  UPDATE errands SET status = 'cancelled' WHERE id = e.id;
  UPDATE errand_fee_offers SET status = 'expired', responded_at = now()
   WHERE errand_id = e.id AND status = 'pending';

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, e.status, 'cancelled', auth.uid(), v_role,
          jsonb_build_object('reason', NULLIF(btrim(COALESCE(p_reason, '')), '')));

  SELECT user_id INTO v_runner_user FROM service_providers WHERE id = e.runner_id;
  IF v_role = 'customer' AND v_runner_user IS NOT NULL THEN
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (v_runner_user, 'Errand cancelled',
            '"' || e.title || '" was cancelled by the customer.', 'warning', '/services/saathi');
  ELSIF v_role = 'runner' THEN
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (e.customer_id, 'Your runner cancelled',
            '"' || e.title || '" is open again — post it or edit the fee.', 'warning',
            '/services/saathi/' || e.id);
  END IF;

  -- Only once a runner was actually assigned: cancelling something nobody had taken is not a
  -- failed job by anyone, and scoring it as one would punish a customer for changing their mind
  -- before it cost a runner anything.
  IF e.runner_id IS NOT NULL THEN
    PERFORM public.compute_reputation('provider', e.runner_id);
  END IF;
  PERFORM public.compute_reputation('customer', e.customer_id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.cancel_errand(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_errand(uuid, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) The visible half. Common knowledge, minus the arithmetic.

/* What a CUSTOMER sees about a runner. Named scalars, never the service_providers composite — a
   definer function bypasses column grants, so returning the row would hand back the coordinates
   that 20260727120000 spent a whole migration withholding. */
CREATE OR REPLACE FUNCTION public.runner_public_profile(p_runner_id uuid)
RETURNS TABLE (
  runner_id uuid, business_name text, city text,
  trust_score numeric, rating numeric, total_reviews int, trust_tier int, is_verified boolean,
  tier_code text, tier_label text, errands_done int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO t FROM public.runner_tier_internal(p_runner_id) rt;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY
    SELECT sp.id, sp.business_name, sp.city,
           COALESCE(sp.reputation_score, 0), COALESCE(sp.rating, 0), COALESCE(sp.total_reviews, 0),
           COALESCE(sp.trust_tier, 1), COALESCE(sp.is_verified, false),
           t.code, t.label, t.errands_done
      FROM service_providers sp WHERE sp.id = p_runner_id;
END; $$;
REVOKE ALL ON FUNCTION public.runner_public_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.runner_public_profile(uuid) TO authenticated;

/* A runner's own dimension breakdown — how they actually score on each thing they are judged on.
   Their own only: `WHERE provider_id = my_runner_id()`, so it cannot be used to inspect a rival.
   Returns the average and the count per dimension, and NO weights: what you are judged on is
   common knowledge, how much each is worth is not. */
CREATE OR REPLACE FUNCTION public.my_errand_dimensions()
RETURNS TABLE (code text, label text, help text, avg_score numeric, n int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_runner uuid := public.my_runner_id();
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT d.code, d.label, d.help,
           round(avg((r.dimensions ->> d.code)::numeric), 2),
           count(*)::int
      FROM errand_review_dimensions d
      JOIN reviews r ON r.direction = 'customer_to_provider'
                    AND r.errand_id IS NOT NULL
                    AND r.provider_id = v_runner
                    AND r.dimensions ? d.code
     WHERE d.direction = 'customer_to_provider'
     GROUP BY d.code, d.label, d.help, d.sort_order
     ORDER BY d.sort_order;
END; $$;
REVOKE ALL ON FUNCTION public.my_errand_dimensions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_errand_dimensions() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8) 🔴 THE NO-OP PROOF. This is the reason the migration can be trusted at all.
--
-- Every provider with no errands must come out of the NEW function with the SAME operational
-- score, completion and cancellation as their last snapshot from the old one. Those three are
-- pure ratios over bookings and do NOT time-decay, so they are exactly comparable across the
-- change — unlike the review term and the final score, which drift with the clock by design.
--
-- If a single one moves, this RAISEs and the whole migration rolls back. A silent re-scoring of
-- 1,094 providers is not something to discover in a browser next week.
DO $$
DECLARE r RECORD; v_bd jsonb; n int := 0; bad int := 0;
BEGIN
  CREATE TEMP TABLE _saathi_sample ON COMMIT DROP AS
    SELECT sp.id FROM service_providers sp
     WHERE NOT EXISTS (SELECT 1 FROM errands e WHERE e.runner_id = sp.id)
     ORDER BY sp.id LIMIT 120;

  CREATE TEMP TABLE _saathi_baseline ON COMMIT DROP AS
    SELECT DISTINCT ON (s.subject_id) s.subject_id,
           (s.breakdown->>'ops_score')::numeric    AS ops,
           (s.breakdown->>'completion')::numeric   AS completion,
           (s.breakdown->>'cancellation')::numeric AS cancellation
      FROM reputation_snapshots s
     WHERE s.subject_type = 'provider'
       AND s.subject_id IN (SELECT id FROM _saathi_sample)
     ORDER BY s.subject_id, s.computed_at DESC;

  FOR r IN SELECT * FROM _saathi_baseline WHERE ops IS NOT NULL LOOP
    PERFORM public.compute_reputation('provider', r.subject_id);
    SELECT breakdown INTO v_bd FROM reputation_snapshots
     WHERE subject_type = 'provider' AND subject_id = r.subject_id
     ORDER BY computed_at DESC LIMIT 1;
    n := n + 1;
    IF (v_bd->>'ops_score')::numeric    IS DISTINCT FROM r.ops
    OR (v_bd->>'completion')::numeric   IS DISTINCT FROM r.completion
    OR (v_bd->>'cancellation')::numeric IS DISTINCT FROM r.cancellation THEN
      bad := bad + 1;
      RAISE WARNING 'ops drift on %: was (ops %, completion %, cancel %), now (ops %, completion %, cancel %)',
        r.subject_id, r.ops, r.completion, r.cancellation,
        v_bd->>'ops_score', v_bd->>'completion', v_bd->>'cancellation';
    END IF;
  END LOOP;

  IF n < 20 THEN
    RAISE EXCEPTION 'the no-op proof only sampled % providers — too few to mean anything', n;
  END IF;
  IF bad > 0 THEN
    RAISE EXCEPTION '% of % zero-errand providers changed operational score — this migration would silently re-score the marketplace', bad, n;
  END IF;
  RAISE NOTICE 'no-op proof: % zero-errand providers, operational score unchanged for all', n;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9) The rest of the properties, asserted rather than assumed.
DO $$
DECLARE leaked text;
BEGIN
  -- the weights are not readable by a client
  IF has_column_privilege('authenticated', 'public.errand_review_dimensions', 'weight', 'SELECT')
     OR has_column_privilege('anon', 'public.errand_review_dimensions', 'weight', 'SELECT') THEN
    RAISE EXCEPTION 'the review weights are readable by a client — the formula is exposed';
  END IF;
  -- …but the labels are, or the form cannot explain itself
  IF NOT has_column_privilege('authenticated', 'public.errand_review_dimensions', 'label', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.errand_review_dimensions', 'help', 'SELECT') THEN
    RAISE EXCEPTION 'the review dimension labels are NOT readable — the ratings cannot be explained';
  END IF;

  SELECT string_agg(sig, ', ') INTO leaked FROM (
    SELECT sig FROM unnest(ARRAY[
      'public.submit_errand_review(uuid,jsonb,text)',
      'public.runner_public_profile(uuid)',
      'public.my_errand_dimensions()'
    ]) AS sig WHERE has_function_privilege('anon', sig, 'EXECUTE')
  ) x;
  IF leaked IS NOT NULL THEN RAISE EXCEPTION 'anon can execute: %', leaked; END IF;

  IF has_function_privilege('authenticated', 'public.compute_reputation(text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'compute_reputation is client-callable — reputation would be self-servable';
  END IF;

  -- a review still cannot belong to both, or to neither
  IF EXISTS (SELECT 1 FROM reviews WHERE num_nonnulls(booking_id, errand_id) <> 1) THEN
    RAISE EXCEPTION 'a review exists with no subject, or with two';
  END IF;

  IF (SELECT count(*) FROM errand_review_dimensions WHERE direction='customer_to_provider') <> 4
  OR (SELECT count(*) FROM errand_review_dimensions WHERE direction='provider_to_customer') <> 4 THEN
    RAISE EXCEPTION 'the errand review dimensions are incomplete';
  END IF;
END $$;

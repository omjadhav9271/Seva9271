/* Seva — the reciprocity-reveal policy recursed again. Fixes 20260831120000, restores 20260723120000.

   🔴 THIS BROKE EVERY REVIEW READ ON THE SITE, NOT JUST ERRANDS. `read_revealed_reviews` is the
   only SELECT policy on `reviews`, so while it was recursive EVERY client read of that table
   failed with 42P17 — the provider profile's reviews, the booking-review component, the "waiting
   for them to review you" state, all of it. The errand work merely happened to be what noticed.

   WHAT HAPPENED. 20260722120000 wrote the policy with an inline `EXISTS (SELECT 1 FROM reviews …)`
   in its USING clause. A reference to a table inside a policy ON that table re-applies the policy
   to the subquery, so the read recurses and Postgres aborts it. 20260723120000 fixed that by
   moving the counterpart test into a SECURITY DEFINER function — not inlined, runs as the definer,
   never re-enters the policy.

   20260831120000 needed the test to cover errands as well as bookings, and rewrote the policy
   INLINE to do it — reintroducing, character for character, the shape whose removal is the entire
   subject of 20260723120000. The rewrite was right about the semantics: NULL = NULL is not true,
   so comparing booking_id to booking_id hides an errand review from a party who has reciprocated.
   It was wrong about where to put them.

   THE LESSON, WHICH IS NOT "BE MORE CAREFUL". The fix from 20260723 lived in a file nobody had
   reason to open, and the policy it replaced still read as the obvious way to express the rule.
   What would have caught it is a test that READS the table as a client — and none of the three
   migrations had one, because each asserted grants and constraints instead. So this file ends by
   reading `reviews` through the policy, as an ordinary role, and failing if that read raises. */

/* The same helper as 20260723120000, taught about the second kind of subject. A third parameter
   rather than an overload: two functions of the same name is the trap this codebase has paid for
   three times (set_provider_service_base, search_providers, submit_errand_review), and the old
   two-argument version is dropped below once nothing points at it. */
CREATE OR REPLACE FUNCTION public.review_reciprocated(
  p_booking_id uuid, p_errand_id uuid, p_direction text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM reviews r2
     WHERE r2.direction <> p_direction
       AND ((p_booking_id IS NOT NULL AND r2.booking_id = p_booking_id)
         OR (p_errand_id  IS NOT NULL AND r2.errand_id  = p_errand_id))
  );
$$;
REVOKE EXECUTE ON FUNCTION public.review_reciprocated(uuid,uuid,text) FROM public;
GRANT  EXECUTE ON FUNCTION public.review_reciprocated(uuid,uuid,text) TO anon, authenticated;

DROP POLICY IF EXISTS "read_revealed_reviews" ON reviews;
CREATE POLICY "read_revealed_reviews" ON reviews FOR SELECT USING (
  reviewer_id = auth.uid()
  OR public.review_reciprocated(reviews.booking_id, reviews.errand_id, reviews.direction)
  OR reviews.created_at < now() - interval '14 days'
);

-- Nothing references the two-argument version now, and leaving it is how the next person picks the
-- wrong one.
DROP FUNCTION IF EXISTS public.review_reciprocated(uuid, text);

/* And the semantics the recursion was hiding: reciprocation must work for an ERRAND, where both
   booking_ids are NULL and NULL = NULL is not true. Built, asserted, unwound. */
DO $$
DECLARE
  v_customer uuid; v_runner uuid; v_errand uuid; v_booking_side boolean; v_errand_side boolean;
BEGIN
  SELECT id INTO v_customer FROM auth.users LIMIT 1;
  SELECT id INTO v_runner   FROM service_providers LIMIT 1;
  IF v_customer IS NULL OR v_runner IS NULL THEN
    RAISE EXCEPTION 'cannot probe: no users or providers to build a fixture from';
  END IF;

  BEGIN
    INSERT INTO errands (customer_id, runner_id, title, description, errand_fee, goods_estimate, status)
    VALUES (v_customer, v_runner, 'reveal probe', 'built and unwound by 20260903120000', 1, 0, 'settled')
    RETURNING id INTO v_errand;

    INSERT INTO reviews (errand_id, customer_id, provider_id, reviewer_id, direction, rating)
    VALUES (v_errand, v_customer, v_runner, v_customer, 'customer_to_provider', 5);

    -- One side has written. The OTHER direction is now reciprocated; this direction is not.
    v_errand_side := public.review_reciprocated(NULL, v_errand, 'provider_to_customer');
    v_booking_side := public.review_reciprocated(NULL, v_errand, 'customer_to_provider');

    IF NOT v_errand_side THEN
      RAISE EXCEPTION 'an errand review does not count as reciprocation — the NULL booking_id bug is back';
    END IF;
    IF v_booking_side THEN
      RAISE EXCEPTION 'a review reciprocates ITSELF — the direction test is wrong';
    END IF;

    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seva-probe-unwind';
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN NULL;   -- proved, and rolled back
  END;

  IF EXISTS (SELECT 1 FROM errands WHERE title = 'reveal probe') THEN
    RAISE EXCEPTION 'the probe errand was left behind';
  END IF;
END $$;

/* A review must not become readable just because SOMEBODY ELSE's unrelated errand was reviewed —
   the join is on the subject, and a bug there would leak every review to everyone. */
DO $$
DECLARE v_customer uuid; v_runner uuid; v_a uuid; v_b uuid;
BEGIN
  SELECT id INTO v_customer FROM auth.users LIMIT 1;
  SELECT id INTO v_runner   FROM service_providers LIMIT 1;
  BEGIN
    INSERT INTO errands (customer_id, runner_id, title, description, errand_fee, goods_estimate, status)
    VALUES (v_customer, v_runner, 'reveal probe', 'A', 1, 0, 'settled') RETURNING id INTO v_a;
    INSERT INTO errands (customer_id, runner_id, title, description, errand_fee, goods_estimate, status)
    VALUES (v_customer, v_runner, 'reveal probe', 'B', 1, 0, 'settled') RETURNING id INTO v_b;

    INSERT INTO reviews (errand_id, customer_id, provider_id, reviewer_id, direction, rating)
    VALUES (v_a, v_customer, v_runner, v_customer, 'customer_to_provider', 5);

    IF public.review_reciprocated(NULL, v_b, 'provider_to_customer') THEN
      RAISE EXCEPTION 'a review on one errand reveals reviews on another — the subject join is broken';
    END IF;

    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seva-probe-unwind';
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN NULL;
  END;
END $$;

/* 🔴 THE TEST THAT WAS MISSING ALL THREE TIMES: read the table the way a client does.

   `SET LOCAL ROLE authenticated` makes this a genuine policy-bearing read — the migration role
   bypasses RLS, so a plain SELECT here would have passed happily throughout the outage. auth.uid()
   is NULL under a bare role, which is fine: the recursion fires on the policy being EVALUATED, not
   on it matching anything, so a zero-row answer is a pass and 42P17 is the failure.

   ⚠️ The role is restored BY NAME, not with RESET ROLE. The CLI connects as one role and elevates
   to another for the push, so RESET drops to the weaker one underneath and everything after this
   block loses its rights — which is exactly what happened on the first attempt here, surfacing as
   "permission denied for schema auth" from a block that had nothing to do with roles. This is also
   why it is the LAST thing in the file. */
DO $$
DECLARE v_n int; v_role text := current_user;
BEGIN
  BEGIN
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v_n FROM reviews;
    EXECUTE format('SET LOCAL ROLE %I', v_role);
  EXCEPTION
    WHEN SQLSTATE '42P17' THEN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      RAISE EXCEPTION 'the reveal policy still recurses — every review read on the site is broken';
  END;
  IF current_user <> v_role THEN
    RAISE EXCEPTION 'the probe did not restore the role (%, expected %)', current_user, v_role;
  END IF;
  RAISE NOTICE 'a client-role read of reviews returned % row(s) without recursing', v_n;
END $$;

/* Seva — Saathi: no errand review could ever be written. Fixes 20260831120000.

   That migration taught `reviews` to point at an errand: it added `errand_id`, replaced the
   subject constraint with a XOR over (booking_id, errand_id), extended the reciprocity policy, and
   taught compute_reputation to read the result. Every one of those was correct. It left
   `booking_id` NOT NULL — a Step-1 constraint from when a review could only ever be about a
   booking — so `submit_errand_review` raised 23502 on its INSERT, every time, for every user.

   🔴 WHY THE MIGRATION PASSED ANYWAY, WHICH IS THE PART WORTH REMEMBERING. Its own assertion was:

       IF EXISTS (SELECT 1 FROM reviews WHERE num_nonnulls(booking_id, errand_id) <> 1)
         THEN RAISE EXCEPTION 'a review exists with no subject, or with two';

   That is a check over EXISTING ROWS, and it is green precisely because the feature is broken:
   there were no errand reviews to violate it, and there could not be. A test that passes because
   nothing happened is not a test of the thing that was supposed to happen. The same shape of
   mistake cost this codebase the runner_tier ambiguity (20260829130000), where "the over-limit
   errand was refused" read as the gate working while the gate was in fact raising at every call.

   So this file does not assert a property of the rows that happen to be there. It BUILDS ITS OWN
   ROWS, writes the review, and fails the migration if the write does not go through.

   🔴 AND THE FIXTURE IS SYNTHETIC ON PURPOSE — the second lesson from the same hour. The first
   draft probed "any errand with a runner", which is a row that exists only between a verify run
   and its cleanup. When there were none, the INSERT…SELECT matched nothing, inserted nothing,
   raised nothing, and the assertion that followed reported a constraint failure that had not
   happened. A probe whose result depends on whether some other script has tidied up yet is not a
   probe. This one creates what it needs, proves the property, and unwinds the lot. */

-- The rule is `reviews_one_subject` — exactly one of the two is non-null — and it has been in
-- place since 20260831120000. A NOT NULL on one of the two alternatives contradicts it: together
-- they say "always a booking", which is the pre-errand world.
ALTER TABLE reviews ALTER COLUMN booking_id DROP NOT NULL;

/* 🔴 THE PROBE. Build an errand, review it, prove the row lands, then unwind everything.

   The work happens inside a BEGIN…EXCEPTION block, which in plpgsql is a subtransaction, so the
   RAISE at the end of the happy path rolls back the review AND the errand and leaves nothing
   behind. The handlers are deliberately narrow: the two failures this file exists to prevent are
   re-raised as the migration failing. Catching OTHERS and calling it a pass is the bug, not the
   safety net. */
DO $$
DECLARE
  v_customer uuid; v_runner uuid; v_errand uuid; v_review uuid;
BEGIN
  SELECT id INTO v_customer FROM auth.users LIMIT 1;
  SELECT id INTO v_runner   FROM service_providers LIMIT 1;
  IF v_customer IS NULL OR v_runner IS NULL THEN
    RAISE EXCEPTION 'cannot probe: the database has no users or no providers to build a fixture from';
  END IF;

  BEGIN
    INSERT INTO errands (customer_id, runner_id, title, description, errand_fee, goods_estimate, status)
    VALUES (v_customer, v_runner, 'migration probe', 'built and unwound by 20260902120000', 1, 0, 'settled')
    RETURNING id INTO v_errand;

    INSERT INTO reviews (errand_id, customer_id, provider_id, reviewer_id, direction, rating, dimensions)
    VALUES (v_errand, v_customer, v_runner, v_customer, 'customer_to_provider', 5,
            jsonb_build_object('honesty', 5, '_composite', 5))
    RETURNING id INTO v_review;

    IF v_review IS NULL THEN
      RAISE EXCEPTION 'the errand review INSERT returned no row';
    END IF;

    -- A review with NO subject must still be impossible: dropping the NOT NULL is only safe
    -- because the XOR is doing the work. Same subtransaction, so this unwinds with the rest.
    BEGIN
      INSERT INTO reviews (customer_id, provider_id, reviewer_id, direction, rating)
      VALUES (v_customer, v_runner, v_customer, 'provider_to_customer', 5);
      RAISE EXCEPTION 'a review with NO subject was accepted — the XOR constraint is not enforcing';
    EXCEPTION
      WHEN check_violation THEN NULL;   -- refused, as it must be
    END;

    -- Undo all of it.
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seva-probe-unwind';

  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      NULL;   -- the writes succeeded and have been rolled back: this is the pass
    WHEN not_null_violation THEN
      RAISE EXCEPTION 'an errand review still cannot be written: %', SQLERRM;
    WHEN check_violation THEN
      RAISE EXCEPTION 'the subject constraint rejects a legitimate errand review: %', SQLERRM;
  END;
END $$;

/* The schema properties, stated plainly, so a later migration that reinstates the NOT NULL or
   drops the XOR fails here rather than in somebody's browser. */
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'reviews'
       AND column_name = 'booking_id' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'reviews.booking_id is still NOT NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.reviews'::regclass AND conname = 'reviews_one_subject'
       AND convalidated
  ) THEN
    RAISE EXCEPTION 'the subject XOR constraint is missing or unvalidated';
  END IF;

  -- Nothing the probe wrote may survive it.
  IF EXISTS (SELECT 1 FROM errands WHERE title = 'migration probe') THEN
    RAISE EXCEPTION 'the probe errand was left behind';
  END IF;
  IF EXISTS (SELECT 1 FROM reviews WHERE booking_id IS NULL AND errand_id IS NULL) THEN
    RAISE EXCEPTION 'a subjectless review exists';
  END IF;
END $$;

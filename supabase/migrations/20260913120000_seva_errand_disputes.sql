/* Seva — Saathi: an errand could not be disputed at all.

   THE GAP. `disputes.booking_id` is NOT NULL and references bookings; Saathi deliberately creates
   no booking, and there was no errand_id column and no dispute control anywhere in the Saathi UI.
   So the category with the LEAST protection and the MOST cash exposure — the runner lays out their
   own money, the customer pays outside the platform, nothing is held in escrow — was the one
   category with no recourse whatsoever. A customer whose runner vanished with ₹5,000 of shopping
   money, or a runner never reimbursed, could do precisely nothing except abandon the errand in
   'completed' forever. Meanwhile the reputation engine scored `dispute_fault_rate` on errands, a
   signal that could never be produced, and signup promised "Raise a dispute on any booking".

   THE SHAPE. One disputes table, two possible subjects, exactly one set per row. Same pattern
   already used when errand_review.booking_id was made nullable (20260902120000) — a second
   disputes table would fork the admin console, the fault-rate maths and the reputation engine.

   🔴 WHAT AN ERRAND DISPUTE CANNOT DO: move money. resolve_dispute's whole money map — release
   escrow, refund through the gateway, split partial — exists because Seva HOLDS booking money. It
   holds none of an errand's. An errand dispute assigns fault, records what happened, and feeds
   reputation; it cannot refund, because there is nothing to refund from. Saying so in the product
   is the honest thing: the protection here is that a runner who takes people's money and runs
   stops being able to take errands, not that Seva will make you whole. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Two possible subjects, exactly one of them.
ALTER TABLE disputes ALTER COLUMN booking_id DROP NOT NULL;
ALTER TABLE disputes ADD COLUMN IF NOT EXISTS errand_id UUID REFERENCES errands(id) ON DELETE CASCADE;

DO $$ BEGIN
  ALTER TABLE disputes ADD CONSTRAINT disputes_one_subject
    CHECK ((booking_id IS NOT NULL) <> (errand_id IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_disputes_errand ON disputes(errand_id);
-- One open dispute per errand, mirroring the booking rule.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_open_dispute_per_errand
  ON disputes(errand_id) WHERE status <> 'resolved' AND errand_id IS NOT NULL;

/* Reasons an errand can go wrong, which are not the reasons a booking can. `overcharged` exists
   already but means something different here — the bill said one thing and they asked for another
   — so the errand-specific ones are named for what actually happens on an errand. */
DO $$
DECLARE v_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'disputes'::regclass AND conname = 'disputes_reason_check';
  IF v_def IS NOT NULL AND v_def NOT LIKE '%goods_not_delivered%' THEN
    ALTER TABLE disputes DROP CONSTRAINT disputes_reason_check;
  END IF;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE disputes ADD CONSTRAINT disputes_reason_check CHECK (reason IN
    ('work_not_done','poor_quality','overcharged','no_show','damage',
     'payment_not_received','customer_behaviour','other',
     -- errand-specific
     'goods_not_delivered','not_reimbursed','overcharged_vs_bill','wrong_items'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Who may read one. is_booking_party() returns false for a NULL booking_id, so the errand half
--    has to be spelled out or a party would be unable to read their own dispute.
CREATE OR REPLACE FUNCTION public.is_errand_party(p_errand_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM errands e
     WHERE e.id = p_errand_id
       AND (e.customer_id = auth.uid()
            OR EXISTS (SELECT 1 FROM service_providers sp
                        WHERE sp.id = e.runner_id AND sp.user_id = auth.uid()))
  );
$$;
REVOKE ALL ON FUNCTION public.is_errand_party(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_errand_party(uuid) TO authenticated;

DROP POLICY IF EXISTS "read_own_or_admin_disputes" ON disputes;
CREATE POLICY "read_own_or_admin_disputes" ON disputes FOR SELECT TO authenticated
USING (
  (booking_id IS NOT NULL AND public.is_booking_party(booking_id))
  OR (errand_id IS NOT NULL AND public.is_errand_party(errand_id))
  OR public.is_admin()
);

-- The admin evidence bundle needs to read the errand behind a dispute, the way it already reads
-- the booking behind one. Additive SELECT policy; `errands` keeps its column-level lockdown, so
-- this grants rows, never the withheld address columns.
DROP POLICY IF EXISTS "admin_read_errands" ON errands;
CREATE POLICY "admin_read_errands" ON errands FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "admin_read_errand_events" ON errand_events;
CREATE POLICY "admin_read_errand_events" ON errand_events FOR SELECT TO authenticated
USING (public.is_admin());

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Raising one.
--
-- The window opens at 'accepted' and stays open through 'settled'. Unlike a booking, SETTLED IS
-- NOT SAFE HERE: settlement is the customer's word that they sent money by UPI, not a payment Seva
-- observed, so "they marked it settled and never paid me" is a real dispute a runner must be able
-- to raise after the fact. Bounded to 14 days so it cannot be used to reopen ancient history.
CREATE OR REPLACE FUNCTION public.raise_errand_dispute(
  p_errand_id uuid, p_reason text, p_description text DEFAULT NULL
) RETURNS disputes LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands; v_runner_user uuid; v_role text; d disputes; v_other uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;

  SELECT sp.user_id INTO v_runner_user FROM service_providers sp WHERE sp.id = e.runner_id;
  IF    auth.uid() = e.customer_id  THEN v_role := 'customer';
  ELSIF auth.uid() = v_runner_user  THEN v_role := 'provider';   -- 'provider' is the schema's word
  ELSE  RAISE EXCEPTION 'not a party to this errand'; END IF;

  IF e.status NOT IN ('accepted','in_progress','completed','settled') THEN
    RAISE EXCEPTION 'an errand can only be disputed once a runner has taken it';
  END IF;
  IF e.status = 'settled' AND e.settled_at < now() - interval '14 days' THEN
    RAISE EXCEPTION 'this errand was settled more than fourteen days ago';
  END IF;
  IF btrim(COALESCE(p_description, '')) = '' THEN
    RAISE EXCEPTION 'say what happened — somebody has to read this and decide';
  END IF;

  INSERT INTO disputes (errand_id, raised_by, raiser_role, reason, description)
  VALUES (p_errand_id, auth.uid(), v_role, p_reason, btrim(p_description))
  RETURNING * INTO d;   -- partial unique index blocks a second open dispute

  /* A SETTLED errand keeps its status. Rewinding it to 'disputed' would strip the reviews both
     sides already wrote and re-open a fee that has been accrued; the dispute row is the record,
     and the admin console reads disputes, not statuses. An in-flight errand does move, because
     there is still a job in progress that should stop. */
  IF e.status <> 'settled' THEN
    UPDATE errands SET status = 'disputed' WHERE id = e.id;
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
    VALUES (e.id, e.status, 'disputed', auth.uid(), v_role,
            jsonb_build_object('event', 'dispute_raised', 'dispute_id', d.id, 'reason', p_reason));
  ELSE
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
    VALUES (e.id, e.status, e.status, auth.uid(), v_role,
            jsonb_build_object('event', 'dispute_raised', 'dispute_id', d.id, 'reason', p_reason));
  END IF;

  v_other := CASE WHEN v_role = 'customer' THEN v_runner_user ELSE e.customer_id END;
  IF v_other IS NOT NULL THEN
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (v_other, 'A dispute was opened',
            'Something went wrong on "' || e.title || '". Our team will look at it and get in touch.',
            'warning', '/services/saathi/' || e.id);
  END IF;
  RETURN d;
END; $$;
REVOKE ALL ON FUNCTION public.raise_errand_dispute(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.raise_errand_dispute(uuid, text, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Resolving one. Fault and a record — never money.
--
-- Deliberately a SEPARATE function from resolve_dispute rather than a branch inside it. That one
-- is a money machine: release escrow, refund through the gateway, split a partial. Threading "and
-- sometimes do none of that" through it would put an errand one bad conditional away from touching
-- a booking's escrow. Two functions, two jobs, no shared money path.
CREATE OR REPLACE FUNCTION public.resolve_errand_dispute(
  p_dispute_id uuid, p_outcome text, p_fault_party text, p_notes text DEFAULT NULL
) RETURNS disputes LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d disputes; e errands; v_runner_user uuid;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  SELECT * INTO d FROM disputes WHERE id = p_dispute_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'dispute not found'; END IF;
  IF d.errand_id IS NULL THEN
    RAISE EXCEPTION 'this is a booking dispute — resolve_dispute handles the money path';
  END IF;
  IF d.status = 'resolved' THEN RAISE EXCEPTION 'this dispute is already resolved'; END IF;
  IF p_outcome NOT IN ('favor_customer','favor_provider','partial','no_fault') THEN
    RAISE EXCEPTION 'unknown outcome %', p_outcome;
  END IF;
  IF p_fault_party NOT IN ('customer','provider','none') THEN
    RAISE EXCEPTION 'unknown fault party %', p_fault_party;
  END IF;

  SELECT * INTO e FROM errands WHERE id = d.errand_id;

  UPDATE disputes
     SET status = 'resolved', outcome = p_outcome, fault_party = p_fault_party,
         resolution_notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
         resolved_by = auth.uid(), resolved_at = now(),
         refund_amount = NULL          -- there is no money here to refund. Stated, not implied.
   WHERE id = d.id
  RETURNING * INTO d;

  /* Back to where it was. An errand parked in 'disputed' was mid-job when the dispute opened, and
     the two of them still have to finish or walk away — the outcome decides who was at fault, not
     whether the parcel got delivered. */
  IF e.status = 'disputed' THEN
    UPDATE errands SET status = 'cancelled' WHERE id = e.id;
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_role, actor_id, meta)
    VALUES (e.id, 'disputed', 'cancelled', 'admin', auth.uid(),
            jsonb_build_object('event', 'dispute_resolved', 'dispute_id', d.id,
                               'outcome', p_outcome, 'fault', p_fault_party));
  END IF;

  SELECT sp.user_id INTO v_runner_user FROM service_providers sp WHERE sp.id = e.runner_id;
  INSERT INTO notifications (user_id, title, message, type, link)
  SELECT u, 'Your dispute was decided',
         'We have finished looking at "' || e.title || '".', 'info',
         '/services/saathi/' || e.id
    FROM unnest(ARRAY[e.customer_id, v_runner_user]) AS u
   WHERE u IS NOT NULL;

  /* Reputation is recomputed on the nightly pass, which now sees this row through the widened
     dispute_fault_rate below. Nothing is hand-set here — see the invariant in CLAUDE.md. */
  RETURN d;
END; $$;
REVOKE ALL ON FUNCTION public.resolve_errand_dispute(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_errand_dispute(uuid, text, text, text) TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) The reputation engine already scored dispute_fault_rate for errands. Now it can find one.
--
-- Was: bookings LEFT JOIN disputes, so an errand dispute was invisible and every runner's errand
-- fault rate was structurally 0. Now both subjects count, over both kinds of work.
CREATE OR REPLACE FUNCTION public.dispute_fault_rate(p_subject_type text, p_subject_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH jobs AS (
    SELECT b.id AS job_id, d.status AS d_status, d.fault_party
      FROM bookings b LEFT JOIN disputes d ON d.booking_id = b.id
     WHERE ((p_subject_type = 'provider' AND b.provider_id = p_subject_id)
         OR (p_subject_type = 'customer' AND b.customer_id = p_subject_id))
       AND b.status <> 'requested'
    UNION ALL
    SELECT e.id, d.status, d.fault_party
      FROM errands e LEFT JOIN disputes d ON d.errand_id = e.id
     WHERE ((p_subject_type = 'provider' AND e.runner_id = p_subject_id)
         OR (p_subject_type = 'customer' AND e.customer_id = p_subject_id))
       AND e.status NOT IN ('posted', 'expired')
  )
  SELECT COALESCE(
    COUNT(*) FILTER (WHERE d_status = 'resolved' AND fault_party = p_subject_type)::numeric
    / NULLIF(COUNT(DISTINCT job_id), 0), 0)
  FROM jobs;
$$;
GRANT EXECUTE ON FUNCTION public.dispute_fault_rate(text,uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) Assertions.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.raise_errand_dispute(uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'raise_errand_dispute is executable by anon';
  END IF;

  -- Exactly one subject, always.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'disputes'::regclass AND conname = 'disputes_one_subject') THEN
    RAISE EXCEPTION 'disputes may now carry both a booking and an errand, or neither';
  END IF;

  -- An errand dispute must never reach the escrow money map.
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'resolve_errand_dispute'
              AND (prosrc LIKE '%payment_transactions%' OR prosrc LIKE '%wallet%'
                   OR prosrc LIKE '%razorpay%')) THEN
    RAISE EXCEPTION 'resolve_errand_dispute touches a money path';
  END IF;
END $$;

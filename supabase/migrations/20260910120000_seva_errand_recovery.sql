/* Seva — Saathi: the two ways an errand became unrecoverable.

   THE BUG THAT NAMED ITSELF. cancel_errand set status='cancelled' — terminal — and then notified
   the customer: '"X" is open again — post it or edit the fee.' Neither was possible. The errand
   did not return to the pool, there was no repost control, and there was no fee-edit control
   anywhere in the product. The message was not merely wrong; it was a description of the feature
   that should have existed, sitting in the code where the feature was supposed to be.

   Runner flake is the commonest failure mode in errand marketplaces, and here it was fatal: the
   customer waited, lost the runner, was told to do something the product did not let them do, and
   had to retype the errand from scratch.

   WHAT CHANGES.

   1. A RUNNER cancelling returns the errand to 'posted' and re-opens dispatch. A CUSTOMER
      cancelling is still terminal, because that is what they meant.
   2. The runner who walked away cannot re-take it. Enforced off the abandonment event we already
      write — no new table for a fact already recorded.
   3. edit_errand_fee(), because "raising the fee is usually what does it" was advice the product
      did not let anyone follow. Raising it re-opens the ladder from wave 1 so the runners already
      told hear the new number; that is the whole point of raising it.
   4. repost_errand(), for the errand that expired or was called off — copies the fields into a
      fresh row rather than resurrecting a terminal one, so the history of what happened stays
      truthful.

   A REASON IS NOW RECORDED. cancel_errand always accepted p_reason and the UI never passed one, so
   every cancellation in the database is reasonless — which leaves the ops half of the reputation
   score with nothing to weigh and an admin with nothing to read. The parameter is unchanged; the
   client starts using it. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Cancelling, told apart by who is doing it.
CREATE OR REPLACE FUNCTION public.cancel_errand(p_errand_id uuid, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands; v_runner uuid := public.my_runner_id(); v_role text; v_runner_user uuid;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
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

  SELECT user_id INTO v_runner_user FROM service_providers WHERE id = e.runner_id;

  /* 🔴 THE FIX. A runner walking away is not the end of the customer's errand — it is the end of
     that runner's involvement. The job still needs doing and the customer still wants it done, so
     it goes back on the board and the ladder runs again.

     Only from 'accepted'/'in_progress'. A runner cannot be the canceller of a 'posted' errand
     (they are not on it yet), so that case belongs to the customer branch below. */
  IF v_role = 'runner' THEN
    UPDATE errands
       SET status = 'posted', runner_id = NULL, accepted_at = NULL
     WHERE id = e.id;

    -- The record that bars them from re-taking it. Written as an event because that is where this
    -- fact already lives; a dedicated table would be a second place to keep the same truth.
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
    VALUES (e.id, e.status, 'posted', auth.uid(), 'runner',
            jsonb_build_object('event', 'runner_abandoned', 'reason', v_reason,
                               'runner_id', v_runner));

    /* Re-open the ladder. Their dispatch-log row is cleared too, so the NEXT wave may tell them —
       harmless, because accept_errand now refuses them by name, and clearing it keeps the log
       meaning "has been told" rather than quietly doubling as a block list. */
    DELETE FROM errand_dispatch_log      WHERE errand_id = e.id;
    DELETE FROM errand_dispatch_attempts WHERE errand_id = e.id;
    PERFORM public.dispatch_errand_cascade(e.id);

    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (e.customer_id, 'Your runner dropped out',
            '"' || e.title || '" is back with other runners now' ||
            CASE WHEN v_reason IS NULL THEN '' ELSE ' — they said: ' || v_reason END ||
            '. You can raise the fee to get it picked up faster.', 'warning',
            '/services/saathi/' || e.id);
    RETURN e.id;
  END IF;

  -- The customer meant it. Terminal, as before.
  UPDATE errands SET status = 'cancelled' WHERE id = e.id;
  UPDATE errand_fee_offers SET status = 'expired', responded_at = now()
   WHERE errand_id = e.id AND status = 'pending';

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, e.status, 'cancelled', auth.uid(), 'customer',
          jsonb_build_object('reason', v_reason));

  IF v_runner_user IS NOT NULL THEN
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (v_runner_user, 'Errand cancelled',
            '"' || e.title || '" was cancelled by the customer' ||
            CASE WHEN v_reason IS NULL THEN '.' ELSE ': ' || v_reason END, 'warning',
            '/services/saathi');
  END IF;
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.cancel_errand(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_errand(uuid, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) accept_errand refuses the runner who already walked away from this errand.
--
-- Restated in full (CREATE OR REPLACE cannot patch a body); the only change from 20260908120000 is
-- the abandonment check. Without it, returning an errand to the pool would hand it straight back
-- to the person who just dropped it — the feed is theirs to see and they are the closest match.
CREATE OR REPLACE FUNCTION public.accept_errand(p_errand_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); t record; v_upi text;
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

  -- 🔴 NEW: you dropped this one already.
  IF EXISTS (SELECT 1 FROM errand_events ev
              WHERE ev.errand_id = e.id
                AND ev.meta->>'event' = 'runner_abandoned'
                AND ev.meta->>'runner_id' = v_runner::text) THEN
    RAISE EXCEPTION 'You dropped this errand earlier, so it has gone to other runners.';
  END IF;

  -- The payout gate. Saathi's money never touches Seva, so the runner's UPI address is not a
  -- profile nicety — it is the entire settlement rail.
  SELECT sp.upi_vpa INTO v_upi FROM service_providers sp WHERE sp.id = v_runner;
  IF v_upi IS NULL THEN
    RAISE EXCEPTION 'Add your UPI ID before taking errands — your customer pays you directly, so we need somewhere to send them.';
  END IF;

  -- 🔴 THE GOODS-VALUE GATE. Named tiers in the message, because "not allowed" teaches nothing.
  IF NOT public.errand_within_goods_limit(v_runner, e.goods_estimate) THEN
    SELECT * INTO t FROM public.runner_tier(v_runner) rt;
    RAISE EXCEPTION 'This errand handles ₹% of the customer''s money, above your % limit of ₹%. Errands with no goods money have no limit.',
      trim_scale(e.goods_estimate), t.label, trim_scale(t.goods_limit);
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Raising the fee — the advice the product gives, made possible.
--
-- UP ONLY. A fee is an offer a runner may already have decided against on its merits; quietly
-- lowering it after they were told would make the number on their feed a thing that cannot be
-- trusted. Lowering is what cancel-and-repost is for, where the runner sees a new errand.
--
-- Raising RESETS the ladder, so everyone already told hears the new number. That is not spam, it
-- is the entire mechanism: the fee went up because nobody came at the old one.
CREATE OR REPLACE FUNCTION public.edit_errand_fee(p_errand_id uuid, p_amount numeric)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_edits int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  IF e.customer_id <> auth.uid() THEN RAISE EXCEPTION 'only the customer can change the fee'; END IF;
  IF e.status <> 'posted' THEN
    RAISE EXCEPTION 'the fee can only be changed while the errand is still looking for a runner';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'offer the runner a fee'; END IF;
  IF p_amount <= e.errand_fee THEN
    RAISE EXCEPTION 'The fee can only go up from ₹%. To offer less, cancel this one and post it again.',
      trim_scale(e.errand_fee);
  END IF;
  IF p_amount > e.errand_fee * 20 THEN
    RAISE EXCEPTION 'That is more than twenty times the current fee — check the amount.';
  END IF;

  -- A quiet ceiling. Each raise re-notifies every runner in range, so an unbounded number of them
  -- is a way to page the whole city about one errand.
  SELECT count(*) INTO v_edits FROM errand_events ev
   WHERE ev.errand_id = e.id AND ev.meta->>'event' = 'fee_raised';
  IF v_edits >= 5 THEN
    RAISE EXCEPTION 'The fee has already been raised five times on this errand.';
  END IF;

  UPDATE errands SET errand_fee = p_amount WHERE id = e.id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, 'posted', 'posted', auth.uid(), 'customer',
          jsonb_build_object('event', 'fee_raised', 'from', e.errand_fee, 'to', p_amount));

  -- Tell the runners who already passed on it, then re-run the ladder for everyone else.
  INSERT INTO notifications (user_id, title, message, type, link)
  SELECT sp.user_id, 'A nearby errand pays more now',
         '"' || e.title || '" went from ₹' || trim_scale(e.errand_fee) ||
         ' to ₹' || trim_scale(p_amount) || '.', 'info', '/services/saathi/runner'
    FROM errand_dispatch_log d
    JOIN service_providers sp ON sp.id = d.runner_id
   WHERE d.errand_id = e.id;

  DELETE FROM errand_dispatch_log      WHERE errand_id = e.id;
  DELETE FROM errand_dispatch_attempts WHERE errand_id = e.id;
  PERFORM public.dispatch_errand_cascade(e.id);

  RETURN p_amount;
END; $$;
REVOKE ALL ON FUNCTION public.edit_errand_fee(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_errand_fee(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Posting it again, without retyping it.
--
-- A NEW row, not a resurrected one. An expired errand is a fact about a Tuesday afternoon and
-- should stay expired in the history; what the customer wants is the same words on a new day.
-- Reuses post_errand so validation, geocoding and the dispatch cascade cannot drift apart.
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
    e.drop_address, e.drop_pincode, e.drop_lat, e.drop_lng);

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_new, NULL, 'posted', auth.uid(), 'customer',
          jsonb_build_object('event', 'reposted_from', 'errand_id', e.id));
  RETURN v_new;
END; $$;
REVOKE ALL ON FUNCTION public.repost_errand(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repost_errand(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Assertions.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.edit_errand_fee(uuid,numeric)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.repost_errand(uuid,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a recovery function is executable by anon';
  END IF;

  -- The sentence that started all this must be gone.
  IF EXISTS (SELECT 1 FROM pg_proc
              WHERE proname = 'cancel_errand' AND prosrc LIKE '%is open again — post it%') THEN
    RAISE EXCEPTION 'cancel_errand still promises the customer something it does not do';
  END IF;
END $$;

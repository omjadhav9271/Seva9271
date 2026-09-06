/* Two vocabularies for the same person, and I used the wrong one.
 *
 * `disputes.raiser_role` says 'provider' — that table was written for bookings and its constraint
 * has never heard of a runner. `errand_events.actor_role` says 'runner' — that table only ever
 * describes errands. raise_errand_dispute wrote the disputes word into the events table and every
 * attempt died on errand_events_actor_role_check, so no errand dispute could be raised at all.
 *
 * Kept as two words rather than unified, because they genuinely mean different things: 'provider'
 * is who this person is to the platform, 'runner' is what they are doing on this errand. The fix
 * is to translate at the boundary, which is what v_event_role is. */
CREATE OR REPLACE FUNCTION public.raise_errand_dispute(
  p_errand_id uuid, p_reason text, p_description text DEFAULT NULL
) RETURNS disputes LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands; v_runner_user uuid; v_role text; v_event_role text; d disputes; v_other uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;

  SELECT sp.user_id INTO v_runner_user FROM service_providers sp WHERE sp.id = e.runner_id;
  IF    auth.uid() = e.customer_id  THEN v_role := 'customer'; v_event_role := 'customer';
  ELSIF auth.uid() = v_runner_user  THEN v_role := 'provider'; v_event_role := 'runner';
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
  RETURNING * INTO d;

  IF e.status <> 'settled' THEN
    UPDATE errands SET status = 'disputed' WHERE id = e.id;
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
    VALUES (e.id, e.status, 'disputed', auth.uid(), v_event_role,
            jsonb_build_object('event', 'dispute_raised', 'dispute_id', d.id, 'reason', p_reason));
  ELSE
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
    VALUES (e.id, e.status, e.status, auth.uid(), v_event_role,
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

-- Same slip, same fix, in the resolver.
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
         refund_amount = NULL
   WHERE id = d.id
  RETURNING * INTO d;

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

  RETURN d;
END; $$;
REVOKE ALL ON FUNCTION public.resolve_errand_dispute(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_errand_dispute(uuid, text, text, text) TO authenticated;

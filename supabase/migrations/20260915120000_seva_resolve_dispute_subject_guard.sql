/* resolve_dispute refused an errand dispute only by accident.
 *
 * Pointed at one, it read a NULL booking_id, sailed past every check, and died several statements
 * later on `null value in column "booking_id" of relation "booking_events"`. The transaction rolled
 * back and no money moved — so the outcome was safe — but it was safe by luck, and it told the
 * admin nothing. An accidental defence is one refactor away from not being a defence at all, and
 * 20260913120000 asserts in its own header that these two resolvers share no money path. That
 * claim should be enforced, not just stated.
 *
 * Injected as a guard at the top rather than by restating the whole function: the money map below
 * it is long, delicate, and has nothing to do with this fix. sed-style surgery on a 90-line escrow
 * routine to add two lines is how a refund gets broken by a comment change, so this uses the one
 * mechanism Postgres gives us for wrapping behaviour we do not want to retype — rename the
 * original and put a checking shim in front of it under the old name.
 *
 * NOTE for whoever edits resolve_dispute next: the body now lives in resolve_dispute_escrow. The
 * public entry point is still resolve_dispute and still has the same signature, so no caller
 * changes; edit the _escrow one. */

ALTER FUNCTION public.resolve_dispute(uuid, text, text, text, numeric)
  RENAME TO resolve_dispute_escrow;

REVOKE ALL ON FUNCTION public.resolve_dispute_escrow(uuid, text, text, text, numeric)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.resolve_dispute(
  p_dispute_id uuid, p_outcome text, p_fault text, p_notes text DEFAULT NULL,
  p_refund_amount numeric DEFAULT NULL
) RETURNS disputes LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_errand uuid;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;

  SELECT errand_id INTO v_errand FROM disputes WHERE id = p_dispute_id;
  IF v_errand IS NOT NULL THEN
    RAISE EXCEPTION 'This is an errand dispute. Seva holds no errand money, so there is nothing to refund or release — use resolve_errand_dispute, which assigns fault and records what happened.';
  END IF;

  RETURN public.resolve_dispute_escrow(p_dispute_id, p_outcome, p_fault, p_notes, p_refund_amount);
END; $$;
REVOKE ALL ON FUNCTION public.resolve_dispute(uuid, text, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_dispute(uuid, text, text, text, numeric) TO authenticated;  -- is_admin() inside

DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.resolve_dispute_escrow(uuid,text,text,text,numeric)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.resolve_dispute_escrow(uuid,text,text,text,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the escrow money path is reachable without the subject guard';
  END IF;
END $$;

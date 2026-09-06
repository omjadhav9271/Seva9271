/* Seva — Saathi: the settlement handshake.

   TWO BLOCKERS, ONE SHAPE. An errand could not be paid for (nowhere in the schema held a payment
   address) and the two people could not speak (`messages` is keyed on booking_id and Saathi
   deliberately creates no booking). Both are the same question — *what does the counterparty
   need to know about me, and from when until when* — so both are answered the same way: a field
   on the person, revealed through an RPC on the errand, for exactly as long as the errand is live.

   NO CHAT TABLES AND NO MASKING VENDOR. This mirrors errand_location() exactly — same party check,
   same `revealed` flag the UI renders against, same "cancelled closes it again" boundary. A second
   messaging system would be a second thing to secure, and the honest observation is that an errand
   runner's real channel is a phone call, not an inbox they would have to keep open.

   THE REVEAL WINDOW IS NARROWER THAN THE ADDRESS'S, ON PURPOSE. errand_location keeps the address
   readable at 'settled' because the runner may need it while finishing. A phone number and a UPI
   ID are worth more to an attacker and are needed for less time, so they close the moment the
   money is confirmed: accepted → in_progress → completed → disputed, and nothing after. Statuses
   are listed rather than negated so a status added later is withheld by default.

   🔴 upi_vpa IS NEVER GRANTED TO authenticated. service_providers is on column-level grants (see
   the pincode/phone/latitude precedent), so a column added here is private unless it is granted,
   and it is not. It leaves the database only through errand_contact(), only to the customer of a
   live errand. Same for phone, which was already withheld. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Where the runner gets paid.
--
-- The CHECK is deliberately loose on the handle and strict on the shape: NPCI handles vary widely
-- (name@okhdfcbank, 9876543210@ybl, merchant IDs), so validating the bank half against a list
-- would reject working VPAs as the list ages. What we can insist on is that it is one @, no
-- spaces, and plausible lengths — enough to catch a typed phone number or an email-shaped mistake.
ALTER TABLE service_providers ADD COLUMN IF NOT EXISTS upi_vpa TEXT;

DO $$ BEGIN
  ALTER TABLE service_providers ADD CONSTRAINT service_providers_upi_vpa_shape
    CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,62})@[a-zA-Z][a-zA-Z0-9.]{1,31}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN service_providers.upi_vpa IS
  'The runner''s UPI address. Never granted to authenticated; readable only through errand_contact() by the customer of a live errand.';

-- Belt and braces. The table is on column grants so a new column arrives ungranted, but saying so
-- out loud means the next person adding a column here sees the rule rather than inferring it.
REVOKE ALL (upi_vpa) ON service_providers FROM anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Setting your own payout details.
--
-- A definer RPC rather than an UPDATE column grant, for the same reason phone has never had one:
-- the validation belongs next to the write, and a granted column can be written by anything
-- holding a session. Phone lands on `profiles` for everyone (a customer needs one too, so their
-- runner can call about a locked gate) and is mirrored onto the provider row when there is one.
CREATE OR REPLACE FUNCTION public.set_my_payout_details(
  p_upi_vpa text DEFAULT NULL, p_phone text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_upi text; v_phone text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  v_upi   := NULLIF(btrim(COALESCE(p_upi_vpa, '')), '');
  -- Keep digits only, then insist on a real Indian mobile: 10 digits starting 6-9, with an
  -- optional 91 or 0 in front that we strip. Stored bare, so a tel: link can be built anywhere.
  v_phone := NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g'), '');
  IF v_phone IS NOT NULL THEN
    v_phone := regexp_replace(v_phone, '^(?:91|0)(?=[6-9][0-9]{9}$)', '');
    IF v_phone !~ '^[6-9][0-9]{9}$' THEN
      RAISE EXCEPTION 'That does not look like an Indian mobile number — 10 digits starting 6, 7, 8 or 9.';
    END IF;
  END IF;

  IF v_upi IS NOT NULL AND v_upi !~ '^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,62})@[a-zA-Z][a-zA-Z0-9.]{1,31}$' THEN
    RAISE EXCEPTION 'That does not look like a UPI ID — it should read like name@bank.';
  END IF;

  IF v_phone IS NOT NULL THEN
    UPDATE profiles SET phone = v_phone, updated_at = now() WHERE id = uid;
  END IF;

  -- COALESCE so a call that sets only one field does not wipe the other.
  UPDATE service_providers
     SET upi_vpa = COALESCE(v_upi, upi_vpa),
         phone   = COALESCE(v_phone, phone),
         updated_at = now()
   WHERE user_id = uid;
END; $$;
REVOKE ALL ON FUNCTION public.set_my_payout_details(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_payout_details(text, text) TO authenticated;

-- What I have on file, so the UI can ask for what is missing without reading the column.
CREATE OR REPLACE FUNCTION public.my_payout_details()
RETURNS TABLE (upi_vpa text, phone text, is_runner boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT sp.upi_vpa, COALESCE(sp.phone, p.phone), (sp.id IS NOT NULL)
      FROM profiles p
      LEFT JOIN service_providers sp ON sp.user_id = p.id
     WHERE p.id = uid
     ORDER BY (sp.upi_vpa IS NOT NULL) DESC   -- a person may own more than one provider row
     LIMIT 1;
END; $$;
REVOKE ALL ON FUNCTION public.my_payout_details() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_payout_details() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) The reveal. Who the other person is, and how to reach and pay them.
--
-- Returns THE COUNTERPARTY's details, never your own — the customer gets the runner's phone and
-- UPI, the runner gets the customer's phone. `revealed` is the honest flag: false means nothing
-- was sent, not that the browser blanked it. A stranger gets no row at all, so they cannot even
-- learn the errand exists.
--
-- The admin sees the same as a party. That is a deliberate call, not an oversight: the whole
-- reason a human resolves a dispute here is that Seva holds none of the money and so has nothing
-- but the two accounts to reason about.
CREATE OR REPLACE FUNCTION public.errand_contact(p_errand_id uuid)
RETURNS TABLE (
  errand_id uuid, viewer_role text, revealed boolean,
  counterparty_name text, counterparty_phone text, runner_upi_vpa text,
  amount_due numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands%ROWTYPE;
  uid uuid := auth.uid();
  is_customer boolean; is_runner boolean; admin boolean; can_see boolean;
  v_runner_user uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND THEN RETURN; END IF;

  is_customer := (e.customer_id = uid);
  is_runner   := EXISTS (SELECT 1 FROM service_providers sp
                          WHERE sp.id = e.runner_id AND sp.user_id = uid);
  admin       := public.is_admin();
  IF NOT (is_customer OR is_runner OR admin) THEN RETURN; END IF;

  -- Narrower than the address window: closes at 'settled'. See the header.
  can_see := e.runner_id IS NOT NULL
             AND e.status IN ('accepted','in_progress','completed','disputed');

  SELECT sp.user_id INTO v_runner_user FROM service_providers sp WHERE sp.id = e.runner_id;

  RETURN QUERY SELECT
    e.id,
    CASE WHEN is_customer THEN 'customer' WHEN is_runner THEN 'runner' ELSE 'admin' END,
    can_see,
    CASE WHEN NOT can_see THEN NULL
         WHEN is_runner THEN (SELECT p.full_name FROM profiles p WHERE p.id = e.customer_id)
         ELSE (SELECT sp.business_name FROM service_providers sp WHERE sp.id = e.runner_id)
    END,
    CASE WHEN NOT can_see THEN NULL
         WHEN is_runner THEN (SELECT p.phone FROM profiles p WHERE p.id = e.customer_id)
         ELSE (SELECT COALESCE(sp.phone, p.phone) FROM service_providers sp
                 LEFT JOIN profiles p ON p.id = sp.user_id WHERE sp.id = e.runner_id)
    END,
    -- Only the customer is ever handed a payment address, and only they need one.
    CASE WHEN can_see AND NOT is_runner
         THEN (SELECT sp.upi_vpa FROM service_providers sp WHERE sp.id = e.runner_id)
         ELSE NULL END,
    -- The exact figure to send: the bill if it is in, the estimate until then, plus the fee.
    CASE WHEN can_see
         THEN COALESCE(e.final_goods_cost, e.goods_estimate, 0) + COALESCE(e.errand_fee, 0)
         ELSE NULL END;
END; $$;
REVOKE ALL ON FUNCTION public.errand_contact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_contact(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) You cannot take an errand you could not be paid for.
--
-- The guard belongs HERE rather than at approval. Approval is about identity — is this a real
-- person with a real ID — and holding an application hostage to a payment field would stall the
-- supply funnel on the one category that is live. Acceptance is about a specific job, and a runner
-- who cannot be paid for it should not start it. It is also the only place a server-side promise
-- can be made: the client can be asked nicely, the RPC is what makes it true.
--
-- Identical signature and body to 20260829120000 apart from the block below — restated in full
-- because CREATE OR REPLACE cannot patch a function, and a reader comparing the two should see
-- exactly one difference.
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

  -- 🔴 NEW: the payout gate. Saathi's money never touches Seva, so the runner's UPI address is
  -- not a profile nicety — it is the entire settlement rail. Without it the errand ends with an
  -- unpaid runner and a customer who cannot pay even if they want to.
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

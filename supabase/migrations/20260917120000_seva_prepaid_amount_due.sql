/* A prepaid errand was about to be paid for twice.
 *
 * errand_contact.amount_due computed `goods + fee` unconditionally, and the errand page's UPI
 * button is built from it. On a prepaid errand the customer has ALREADY paid the shop — the whole
 * point of the flag — so the pay link would have asked them for the shopping a second time. On the
 * ₹6,000 grocery run that verified the feature, that is ₹6,000 of double payment behind a button
 * whose label reads "Pay ₹6,300 by UPI".
 *
 * Caught before the flag ever reached a real customer, because the fix and the arithmetic shipped
 * in the same session. The client computes the same figure and the two must stay in step. */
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
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND THEN RETURN; END IF;

  is_customer := (e.customer_id = uid);
  is_runner   := EXISTS (SELECT 1 FROM service_providers sp
                          WHERE sp.id = e.runner_id AND sp.user_id = uid);
  admin       := public.is_admin();
  IF NOT (is_customer OR is_runner OR admin) THEN RETURN; END IF;

  can_see := e.runner_id IS NOT NULL
             AND e.status IN ('accepted','in_progress','completed','disputed');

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
    CASE WHEN can_see AND NOT is_runner
         THEN (SELECT sp.upi_vpa FROM service_providers sp WHERE sp.id = e.runner_id)
         ELSE NULL END,
    /* 🔴 The fee ALONE when the customer paid the shop. Goods only join the total when the runner
       laid the money out and is being reimbursed. */
    CASE WHEN NOT can_see THEN NULL
         WHEN e.prepaid_goods THEN COALESCE(e.errand_fee, 0)
         ELSE COALESCE(e.final_goods_cost, e.goods_estimate, 0) + COALESCE(e.errand_fee, 0)
    END;
END; $$;
REVOKE ALL ON FUNCTION public.errand_contact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_contact(uuid) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'errand_contact'
              AND prosrc NOT LIKE '%prepaid_goods%') THEN
    RAISE EXCEPTION 'errand_contact still bills prepaid goods to the customer twice';
  END IF;
END $$;

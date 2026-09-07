/* Seva — Saathi: the revenue existed only as a column.
 *
 * settle_errand has been accruing `errands.platform_fee` since the category launched — 5% of the
 * errand fee, charged to the runner, on completion only. It is read in exactly one place: a line
 * of fine print at the bottom of the errand page. There is no runner balance, no invoice, no
 * reminder, no admin total and no way to record that anything was ever collected. The runner is
 * never told they owe anything, and Seva has no idea what it is owed.
 *
 * That is the whole business model for the only live category, sitting in a column nobody reads.
 *
 * ACCRUE-AND-SETTLE, AS THE SPEC ASKS. Seva never holds errand money, so it cannot deduct its fee
 * at source — the customer pays the runner directly and the fee is a debt from the runner
 * afterwards. Collection is therefore periodic and out-of-band: show the runner what they owe,
 * send them a UPI link, and record what came back. The migration builds the ledger; it does not
 * pretend to automate the collection, because the collection is a UPI transfer between two people
 * and Seva is not in that path either.
 *
 * A SETTLEMENT COVERS EVERYTHING OUTSTANDING, not a chosen subset. Partial settlement invites the
 * question "which errands did this ₹40 cover?", which nobody can answer later and which turns a
 * ledger into an argument. One row = one payment = every errand outstanding at that moment.
 *
 * WAIVING IS A RECORDED DECISION, not a missing row. Early fees may well be worth waiving to get
 * a marketplace moving, but a silent unbilled balance that surfaces months later is worse than
 * free — so a waiver is a settlement of kind 'waived', with a reason, and the runner sees it.
 */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The ledger.
CREATE TABLE IF NOT EXISTS platform_fee_settlements (
  id           UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  runner_id    UUID REFERENCES service_providers(id) ON DELETE CASCADE NOT NULL,
  amount       NUMERIC NOT NULL CHECK (amount >= 0),
  errand_count INT NOT NULL CHECK (errand_count > 0),
  kind         TEXT NOT NULL DEFAULT 'collected' CHECK (kind IN ('collected','waived')),
  reference    TEXT,                    -- the UPI reference, or why it was waived
  settled_by   UUID REFERENCES auth.users(id) NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fee_settlements_runner
  ON platform_fee_settlements(runner_id, created_at DESC);

/* Which settlement paid for this errand's fee. NULL = still outstanding, which is the whole query
   this feature runs on. Kept on the errand rather than as a join table because a fee belongs to
   exactly one errand and is paid exactly once. */
ALTER TABLE errands ADD COLUMN IF NOT EXISTS fee_settlement_id
  UUID REFERENCES platform_fee_settlements(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_errands_fee_outstanding
  ON errands(runner_id) WHERE status = 'settled' AND fee_settlement_id IS NULL;

ALTER TABLE platform_fee_settlements ENABLE ROW LEVEL SECURITY;
-- A runner reads their own; an admin reads all. Nobody writes except through the RPC.
DROP POLICY IF EXISTS "read_own_fee_settlements" ON platform_fee_settlements;
CREATE POLICY "read_own_fee_settlements" ON platform_fee_settlements FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM service_providers sp
           WHERE sp.id = platform_fee_settlements.runner_id AND sp.user_id = auth.uid())
  OR public.is_admin()
);
REVOKE INSERT, UPDATE, DELETE ON platform_fee_settlements FROM authenticated, anon;
REVOKE ALL ON platform_fee_settlements FROM anon;

-- The errands grant gains the new column. Rebuilt from the list that names every coordinate, per
-- 20260919120000 — the exclusion list is the thing that must never be allowed to go stale.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'errands'
     AND column_name NOT IN (
       'pickup_address','drop_address',
       'pickup_lat','pickup_lng','drop_lat','drop_lng','pickup_geo','drop_geo');
  EXECUTE 'REVOKE SELECT ON public.errands FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errands TO authenticated', cols);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) What a runner owes, and what they have already paid.
--
-- Their own only — the runner_id is derived from auth.uid(), never taken as a parameter, so this
-- cannot be pointed at anybody else.
CREATE OR REPLACE FUNCTION public.my_fee_balance()
RETURNS TABLE (
  outstanding numeric, errand_count int, oldest_settled_at timestamptz,
  lifetime_charged numeric, lifetime_settled numeric, lifetime_waived numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_runner uuid := public.my_runner_id();
BEGIN
  IF v_runner IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT
      COALESCE((SELECT sum(e.platform_fee) FROM errands e
                 WHERE e.runner_id = v_runner AND e.status = 'settled'
                   AND e.fee_settlement_id IS NULL AND e.platform_fee > 0), 0),
      COALESCE((SELECT count(*)::int FROM errands e
                 WHERE e.runner_id = v_runner AND e.status = 'settled'
                   AND e.fee_settlement_id IS NULL AND e.platform_fee > 0), 0),
      (SELECT min(e.settled_at) FROM errands e
        WHERE e.runner_id = v_runner AND e.status = 'settled'
          AND e.fee_settlement_id IS NULL AND e.platform_fee > 0),
      COALESCE((SELECT sum(e.platform_fee) FROM errands e
                 WHERE e.runner_id = v_runner AND e.status = 'settled'), 0),
      COALESCE((SELECT sum(s.amount) FROM platform_fee_settlements s
                 WHERE s.runner_id = v_runner AND s.kind = 'collected'), 0),
      COALESCE((SELECT sum(s.amount) FROM platform_fee_settlements s
                 WHERE s.runner_id = v_runner AND s.kind = 'waived'), 0);
END; $$;
REVOKE ALL ON FUNCTION public.my_fee_balance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_fee_balance() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) What Seva is owed, by whom. The operator's side of the same question.
CREATE OR REPLACE FUNCTION public.admin_fee_ledger()
RETURNS TABLE (
  runner_id uuid, business_name text, upi_vpa text,
  outstanding numeric, errand_count int, oldest_settled_at timestamptz,
  lifetime_charged numeric, lifetime_settled numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  RETURN QUERY
    SELECT sp.id, sp.business_name,
           /* The one place a runner's UPI address is shown to an admin, and it earns it: this is
              the screen you are on when you send them a request for what they owe. */
           sp.upi_vpa,
           COALESCE(sum(e.platform_fee) FILTER (WHERE e.fee_settlement_id IS NULL), 0),
           COALESCE(count(*) FILTER (WHERE e.fee_settlement_id IS NULL), 0)::int,
           min(e.settled_at) FILTER (WHERE e.fee_settlement_id IS NULL),
           COALESCE(sum(e.platform_fee), 0),
           COALESCE((SELECT sum(s.amount) FROM platform_fee_settlements s
                      WHERE s.runner_id = sp.id AND s.kind = 'collected'), 0)
      FROM service_providers sp
      JOIN errands e ON e.runner_id = sp.id AND e.status = 'settled' AND e.platform_fee > 0
     GROUP BY sp.id, sp.business_name, sp.upi_vpa
    HAVING COALESCE(sum(e.platform_fee), 0) > 0
     ORDER BY COALESCE(sum(e.platform_fee) FILTER (WHERE e.fee_settlement_id IS NULL), 0) DESC,
              sp.business_name;
END; $$;
REVOKE ALL ON FUNCTION public.admin_fee_ledger() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_fee_ledger() TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Recording that it was paid — or deliberately not charged.
--
-- Everything outstanding for that runner, at that moment, in one row. The amount is computed here
-- and NOT taken from the caller: an admin typing the figure is an admin who can mistype it, and
-- the ledger would then disagree with the errands it claims to have covered.
CREATE OR REPLACE FUNCTION public.settle_runner_fees(
  p_runner_id uuid, p_kind text DEFAULT 'collected', p_reference text DEFAULT NULL
) RETURNS platform_fee_settlements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_amount numeric; v_count int; s platform_fee_settlements; v_user uuid;
  v_ref text := NULLIF(btrim(COALESCE(p_reference, '')), '');
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  IF p_kind NOT IN ('collected','waived') THEN
    RAISE EXCEPTION 'a settlement is either collected or waived, not %', p_kind;
  END IF;
  IF p_kind = 'waived' AND v_ref IS NULL THEN
    RAISE EXCEPTION 'say why it is being waived — a waiver with no reason is an unexplained hole in the ledger';
  END IF;

  SELECT COALESCE(sum(platform_fee), 0), count(*)::int INTO v_amount, v_count
    FROM errands
   WHERE runner_id = p_runner_id AND status = 'settled'
     AND fee_settlement_id IS NULL AND platform_fee > 0;

  IF v_count = 0 THEN RAISE EXCEPTION 'this runner has nothing outstanding'; END IF;

  INSERT INTO platform_fee_settlements (runner_id, amount, errand_count, kind, reference, settled_by)
  VALUES (p_runner_id, v_amount, v_count, p_kind, v_ref, auth.uid())
  RETURNING * INTO s;

  /* The same predicate as the sum above, inside the same statement-level snapshot. An errand
     settled between the two would be counted by neither — it simply stays outstanding for the
     next settlement, which is the safe direction to be wrong in. */
  UPDATE errands SET fee_settlement_id = s.id
   WHERE runner_id = p_runner_id AND status = 'settled'
     AND fee_settlement_id IS NULL AND platform_fee > 0;

  SELECT sp.user_id INTO v_user FROM service_providers sp WHERE sp.id = p_runner_id;
  IF v_user IS NOT NULL THEN
    INSERT INTO notifications (user_id, title, message, type, link)
    VALUES (v_user,
            CASE WHEN p_kind = 'waived' THEN 'Your Seva fees were waived'
                 ELSE 'Your Seva fees are settled' END,
            CASE WHEN p_kind = 'waived'
                 THEN 'We have cleared ₹' || trim_scale(v_amount) || ' across ' || v_count ||
                      ' errand(s). Nothing to pay.'
                 ELSE 'Thank you — ₹' || trim_scale(v_amount) || ' across ' || v_count ||
                      ' errand(s) is now marked paid.' END,
            'success', '/services/saathi/runner');
  END IF;
  RETURN s;
END; $$;
REVOKE ALL ON FUNCTION public.settle_runner_fees(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_runner_fees(uuid, text, text) TO authenticated;  -- is_admin() inside

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Assertions.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.my_fee_balance()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.admin_fee_ledger()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.settle_runner_fees(uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a fee-ledger function is executable by anon';
  END IF;

  IF has_table_privilege('anon', 'public.platform_fee_settlements', 'SELECT') THEN
    RAISE EXCEPTION 'anon can read the fee ledger';
  END IF;

  -- my_fee_balance must never take a runner id: it is scoped by auth.uid() alone.
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'my_fee_balance' AND pronargs > 0) THEN
    RAISE EXCEPTION 'my_fee_balance takes an argument — it could be pointed at another runner';
  END IF;

  -- The coordinate lockdown survived the grant rebuild above.
  IF EXISTS (SELECT 1 FROM information_schema.column_privileges
              WHERE table_schema='public' AND table_name='errands'
                AND column_name IN ('pickup_geo','drop_geo','pickup_lat','pickup_lng','drop_lat','drop_lng')
                AND privilege_type='SELECT' AND grantee IN ('anon','authenticated')) THEN
    RAISE EXCEPTION 'a coordinate column on errands is selectable by a client';
  END IF;
END $$;

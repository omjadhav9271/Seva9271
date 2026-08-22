/* Seva — Saathi (errand runner). Phase 1: the errand object and the `lead` money posture.

   THE FIRST CATEGORY TO CONSUME engagement_model. 20260828120000 added the column and said
   plainly that nothing reads it yet — "wiring a model to a different checkout is later work, per
   category". This is that work, for one category. Every other category still runs escrow; nothing
   here touches their flow.

   THE MONEY POSTURE, which is the whole point:
     · The customer reimburses the runner DIRECTLY by UPI — goods cost plus the errand fee.
     · Seva never holds, routes, escrows or refunds a rupee of it. There is no Razorpay order, no
       payment_transactions row, and no wallet movement anywhere in this file.
     · Seva accrues a small platform fee FROM THE RUNNER, on the ERRAND FEE ONLY, on completion
       only, recorded as errands.platform_fee — a receivable, collected out of band
       (accrue-and-settle). It is not a debit of anything Seva is holding, because Seva holds
       nothing.
   Errands are not §9(5)-notified housekeeping or passenger transport, and we do not collect the
   consideration, so this is the lightest posture available. See the Decisions Log, "Saathi
   (Errand Runner) — first per-category service", and /docs/Seva-Saathi-Build-Spec.md.

   🔴 wallet_transactions IS NOT TOUCHED, and must not be. That ledger is the provider PAYOUT rail
   for escrow bookings — money flowing OUT of Seva. Pushing an errand fee through it would make
   Seva look like the transacting party in the one category built specifically not to be, and
   would violate invariant 2's append-only server-only contract for a purpose it was never for.

   THREE DECISIONS IN HERE THAT LOOK LIKE OPTIONS AND ARE NOT:

   1) A RUNNER IS A service_providers ROW in the Saathi category (approved), and errands.runner_id
      REFERENCES service_providers, not auth.users — a deliberate deviation from the build spec's
      draft SQL. This is what "connect the trust" means in the schema: the runner inherits KYC,
      trust_tier, reputation_score, the geocoded service base and is_available, and an errand
      review can be an ordinary row in `reviews` (which keys provider_id → service_providers) and
      therefore reaches compute_reputation without a second reputation system existing.

   2) FEE HAGGLING DOES NOT REUSE THE `offers` TABLE, and the spec's "reuse Step-10 bargaining"
      is answered by NOT doing so. Step-10 is 1:1 and floor-priced: one named provider, a hidden
      floor_price the customer must not infer, bounded rounds, auto-accept thresholds, and a price
      that LOCKS INTO ESCROW on acceptance. An errand is 1:MANY — posted, dispatched in waves, and
      several runners may want it at once — with no listing, no floor and no escrow to lock into.
      `offers` carries UNIQUE (booking_id, round), so two runners bidding on one errand would
      collide on that index; making it fit means dropping a NOT NULL, reworking that constraint,
      rewriting the RLS policy, branching expire_stale_offers and branching
      accept_offer_internal — on the table that locks booking prices — after which none of the
      original logic is actually shared. That is not reuse, it is changing what `offers` means.
      An errand counter is a BID, so it gets a bid table: one open bid per runner per errand, the
      customer picks one. Ten columns, and `offers` is untouched.

   3) THE GOODS-VALUE GATE SHIPS WITH accept_errand, IN THIS FILE — not later with the tier UI.
      The rule is "how much of the customer's money may this runner handle", and shipping the
      acceptance path ungated for two phases is exactly how a gate gets forgotten. Phase 3 adds
      the VISIBILITY of the tiers; the rule is enforced from the first accept.

   Precise addresses follow 20260823120000 exactly: the location columns lose their SELECT grant
   and are readable only through a definer function that decides per caller and per status. RLS
   alone would nearly do it here (runner_id is NULL until acceptance) but it leaks in the one
   direction the booking version already closed — after a cancelled errand runner_id stays set,
   so the runner would keep the address forever. */

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) The Saathi category, born with its model decided.
--
-- Created here rather than through /admin/categories because a fresh database must come up
-- correct: admin_create_category takes six arguments and none of them is the engagement model (by
-- design — everything starts undecided), so the board can only ever produce this category as grey
-- and someone would have to remember the second step. The decision is already recorded in the
-- Decisions Log; this is it, in the schema. model_decided_at is stamped by the 20260828120000
-- trigger, not by this INSERT.
INSERT INTO service_categories (name, slug, description, icon, color, bg_color, engagement_model)
VALUES ('Saathi / Errand Runner', 'saathi',
        'Send someone you trust to fetch, pay, queue, drop or collect — you reimburse them directly.',
        'Footprints', '#14b8a6', '#0d2d2a', 'lead')
ON CONFLICT (slug) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      icon = EXCLUDED.icon,
      color = EXCLUDED.color,
      bg_color = EXCLUDED.bg_color,
      engagement_model = 'lead';

CREATE OR REPLACE FUNCTION public.saathi_category_id()
RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT id FROM service_categories WHERE slug = 'saathi';
$$;
GRANT EXECUTE ON FUNCTION public.saathi_category_id() TO anon, authenticated;

-- photo_id / selfie / pan came free: 20260802120000's trg_seed_base_kyc fires on the INSERT above.
-- A runner walks into homes and handles a stranger's cash, so the police check is offered as a
-- BADGE that unlocks tier 3 — never a gate, exactly as for maid / caretaker / delivery.
INSERT INTO category_kyc_requirements (category_id, doc_code, requirement, unlocks_tier, note)
SELECT c.id, 'police_verification', 'badge', 3,
       'Optional. Unlocks the Police Verified badge — customers handing over cash look for it.'
FROM service_categories c WHERE c.slug = 'saathi'
ON CONFLICT DO NOTHING;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) The errand. Its own object, not a booking: different money path, different lifecycle,
--    one-or-two locations, and a goods cost that only exists after the shopping is done.
CREATE TABLE IF NOT EXISTS errands (
  id               UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_id      UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  -- 🔴 service_providers.id, NOT auth.users.id — see decision (1) in the header.
  runner_id        UUID REFERENCES service_providers(id) ON DELETE SET NULL,
  category_id      UUID REFERENCES service_categories(id),
  title            TEXT NOT NULL,
  description      TEXT NOT NULL,

  -- Money. All of it moves customer ↔ runner directly; none of these columns is a Seva balance.
  goods_estimate   NUMERIC NOT NULL DEFAULT 0 CHECK (goods_estimate >= 0),
  errand_fee       NUMERIC NOT NULL CHECK (errand_fee > 0),
  final_goods_cost NUMERIC CHECK (final_goods_cost IS NULL OR final_goods_cost >= 0),
  platform_fee     NUMERIC,   -- accrued FROM THE RUNNER at settle, on errand_fee only

  -- Locations: one (fetch something to me) or two (A → B). Pincodes are the coarse half, shown
  -- before acceptance so a runner can judge the trip; the address columns are locked down in §5.
  pickup_address   TEXT,
  pickup_pincode   TEXT,
  pickup_lat       DOUBLE PRECISION,
  pickup_lng       DOUBLE PRECISION,
  drop_address     TEXT,
  drop_pincode     TEXT,
  drop_lat         DOUBLE PRECISION,
  drop_lng         DOUBLE PRECISION,

  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN
                     ('posted','accepted','in_progress','completed','settled',
                      'cancelled','disputed','expired')),
  receipt_url      TEXT,      -- proof of what the goods actually cost — feeds receipt_compliance

  created_at       TIMESTAMPTZ DEFAULT NOW(),
  expires_at       TIMESTAMPTZ DEFAULT NOW() + interval '6 hours',
  accepted_at      TIMESTAMPTZ,
  completed_at     TIMESTAMPTZ,
  settled_at       TIMESTAMPTZ
);

ALTER TABLE errands DROP CONSTRAINT IF EXISTS errands_pincode_shape;
ALTER TABLE errands ADD CONSTRAINT errands_pincode_shape CHECK (
  (pickup_pincode IS NULL OR pickup_pincode ~ '^[1-9][0-9]{5}$')
  AND (drop_pincode IS NULL OR drop_pincode ~ '^[1-9][0-9]{5}$')
);

ALTER TABLE errands DROP CONSTRAINT IF EXISTS errands_coord_range;
ALTER TABLE errands ADD CONSTRAINT errands_coord_range CHECK (
  ((pickup_lat IS NULL AND pickup_lng IS NULL)
    OR (pickup_lat BETWEEN -90 AND 90 AND pickup_lng BETWEEN -180 AND 180))
  AND ((drop_lat IS NULL AND drop_lng IS NULL)
    OR (drop_lat BETWEEN -90 AND 90 AND drop_lng BETWEEN -180 AND 180))
);

/* The COARSE pickup point the open-errand feed measures against.

   Same ~250 m snap, and for the same reason as service_providers.geo (20260818120000): a feed that
   reports a true distance to a precise home lets whoever can choose their origin trilaterate it.
   A runner cannot move their own base freely — but they can open a second account whose base they
   choose, so "the attacker picks the origin" is only slightly harder here than it was there.
   Snapping destroys the information rather than hiding it; the runner gets the precise address the
   moment they accept, which is when they are entitled to it. Schema-qualified because a generated
   expression is resolved at DDL time. */
ALTER TABLE errands ADD COLUMN IF NOT EXISTS pickup_geo extensions.geography(Point, 4326)
  GENERATED ALWAYS AS (
    CASE WHEN pickup_lat IS NOT NULL AND pickup_lng IS NOT NULL
         THEN extensions.ST_SnapToGrid(
                extensions.ST_SetSRID(extensions.ST_MakePoint(pickup_lng, pickup_lat), 4326),
                0.0025
              )::extensions.geography
         ELSE NULL END
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_errands_open ON errands(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_errands_runner ON errands(runner_id);
CREATE INDEX IF NOT EXISTS idx_errands_customer ON errands(customer_id);
CREATE INDEX IF NOT EXISTS idx_errands_geo ON errands USING GIST (pickup_geo);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) The audit trail, from the first errand rather than retrofitted.
--    20,202 seeded bookings once shared 145 booking_events between them, and every one of those
--    bookings rendered an empty timeline. The trail is what makes a status explainable to the
--    party it happened to, and it is where Phase 3's operational metrics will read from.
CREATE TABLE IF NOT EXISTS errand_events (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  errand_id   UUID REFERENCES errands(id) ON DELETE CASCADE NOT NULL,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  actor_id    UUID REFERENCES auth.users(id),
  actor_role  TEXT CHECK (actor_role IN ('customer','runner','system','admin')),
  meta        JSONB DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_errand_events_errand ON errand_events(errand_id, created_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Fee bids. A runner saying "not for ₹40 — ₹80 and I'll go".
--    One OPEN bid per runner per errand (the partial unique index below); re-bidding replaces it.
--    Several runners may bid on the same errand at once, which is the shape `offers` cannot take.
CREATE TABLE IF NOT EXISTS errand_fee_offers (
  id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  errand_id  UUID REFERENCES errands(id) ON DELETE CASCADE NOT NULL,
  runner_id  UUID REFERENCES service_providers(id) ON DELETE CASCADE NOT NULL,
  amount     NUMERIC NOT NULL CHECK (amount > 0),
  note       TEXT,
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending','accepted','declined','withdrawn','expired')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_open_bid_per_runner
  ON errand_fee_offers(errand_id, runner_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_errand_bids ON errand_fee_offers(errand_id, created_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) RLS, grants, and the address lockdown.
--
-- Supabase's default privileges GRANT ALL on a new table to anon and authenticated, so every
-- table above is wide open until this section runs. Writes go to nobody: all three tables are
-- RPC-only, exactly as offers / reviews / disputes are.
ALTER TABLE errands            ENABLE ROW LEVEL SECURITY;
ALTER TABLE errand_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE errand_fee_offers  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_errand_party(p_errand_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM errands e
    WHERE e.id = p_errand_id
      AND (e.customer_id = auth.uid()
           OR auth.uid() IN (SELECT user_id FROM service_providers WHERE id = e.runner_id))
  );
$$;
REVOKE ALL ON FUNCTION public.is_errand_party(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_errand_party(uuid) TO authenticated;

DROP POLICY IF EXISTS "read_own_errands" ON errands;
CREATE POLICY "read_own_errands" ON errands FOR SELECT TO authenticated
USING (customer_id = auth.uid()
       OR auth.uid() IN (SELECT user_id FROM service_providers WHERE id = errands.runner_id)
       OR public.is_admin());

DROP POLICY IF EXISTS "read_own_errand_events" ON errand_events;
CREATE POLICY "read_own_errand_events" ON errand_events FOR SELECT TO authenticated
USING (public.is_errand_party(errand_id) OR public.is_admin());

-- A bid is visible to the runner who made it and to the customer who has to choose between them.
DROP POLICY IF EXISTS "read_errand_bids" ON errand_fee_offers;
CREATE POLICY "read_errand_bids" ON errand_fee_offers FOR SELECT TO authenticated
USING (auth.uid() IN (SELECT user_id FROM service_providers WHERE id = errand_fee_offers.runner_id)
       OR EXISTS (SELECT 1 FROM errands e WHERE e.id = errand_fee_offers.errand_id
                                            AND e.customer_id = auth.uid())
       OR public.is_admin());

REVOKE INSERT, UPDATE, DELETE ON errands           FROM authenticated, anon;
REVOKE INSERT, UPDATE, DELETE ON errand_events     FROM authenticated, anon;
REVOKE INSERT, UPDATE, DELETE ON errand_fee_offers FROM authenticated, anon;
REVOKE ALL ON errands           FROM anon;
REVOKE ALL ON errand_events     FROM anon;
REVOKE ALL ON errand_fee_offers FROM anon;
GRANT SELECT ON errand_events     TO authenticated;
GRANT SELECT ON errand_fee_offers TO authenticated;

/* The address columns lose their SELECT grant. Mechanism copied from 20260823120000: RLS is
   ROW-level and cannot show a column to one party and hide it from the other on the same row, so
   the privilege comes off the column and reads route through a definer function.

   The retained list is BUILT FROM THE CATALOG, not typed out — hand-enumerating means the next
   migration that adds a column silently leaves it ungranted and the failure surfaces as a 42501
   on an unrelated page weeks later. Withholding is the deliberate act, so the withheld list is
   what this file names. pickup_geo is withheld too: it is coarse, but it is still a coordinate,
   and nothing in the client has any business reading a geography column. */
DO $$
DECLARE
  withheld text[] := ARRAY['pickup_address','pickup_lat','pickup_lng','pickup_geo',
                           'drop_address','drop_lat','drop_lng'];
  cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'errands'
    AND NOT (column_name = ANY (withheld));

  EXECUTE 'REVOKE SELECT ON public.errands FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.errands TO authenticated', cols);
END $$;

/* The only way to read an errand's addresses.

   No row for a non-party — a stranger does not learn that the errand exists. `revealed` is the
   honest flag the UI renders against: false means the address really was not sent, not blanked in
   the browser.

   🔴 THE BOUNDARY IS 'accepted' AND LATER, AND CANCELLED CLOSES IT AGAIN. Statuses are listed
   rather than expressed as "not in (posted, …)" so a status added later is withheld by default
   instead of revealed by accident. */
CREATE OR REPLACE FUNCTION public.errand_location(p_errand_id uuid)
RETURNS TABLE (
  errand_id uuid, viewer_role text, revealed boolean,
  pickup_address text, pickup_pincode text, pickup_lat double precision, pickup_lng double precision,
  drop_address text, drop_pincode text, drop_lat double precision, drop_lng double precision
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e errands%ROWTYPE;
  uid uuid := auth.uid();
  is_customer boolean; is_runner boolean; admin boolean; can_see boolean;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to view an errand address';
  END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id;
  IF NOT FOUND THEN RETURN; END IF;

  is_customer := (e.customer_id = uid);
  is_runner   := EXISTS (SELECT 1 FROM service_providers sp
                          WHERE sp.id = e.runner_id AND sp.user_id = uid);
  admin       := public.is_admin();
  IF NOT (is_customer OR is_runner OR admin) THEN RETURN; END IF;

  can_see := is_customer OR admin OR (is_runner AND e.status IN
               ('accepted','in_progress','completed','settled','disputed'));

  RETURN QUERY SELECT
    e.id,
    CASE WHEN is_customer THEN 'customer' WHEN is_runner THEN 'runner' ELSE 'admin' END,
    can_see,
    CASE WHEN can_see THEN e.pickup_address ELSE NULL END,
    e.pickup_pincode,
    CASE WHEN can_see THEN e.pickup_lat ELSE NULL END,
    CASE WHEN can_see THEN e.pickup_lng ELSE NULL END,
    CASE WHEN can_see THEN e.drop_address ELSE NULL END,
    e.drop_pincode,
    CASE WHEN can_see THEN e.drop_lat ELSE NULL END,
    CASE WHEN can_see THEN e.drop_lng ELSE NULL END;
END; $$;
REVOKE ALL ON FUNCTION public.errand_location(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_location(uuid) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) The runner tier ladder — the SECOND trust track, and deliberately not the reputation score.
--
-- The 1–5 reputation score MEASURES; it is Bayesian, time-decayed and can go down, which is what
-- makes it worth trusting and what makes it useless as a progress bar. This ladder MOTIVATES:
-- count-driven, monotonic in effort, with a trust FLOOR so it cannot be farmed by volume alone.
-- Two systems on purpose. Do not "simplify" by deriving one from the other.
--
-- What the ladder buys is not status, it is CUSTODY: how much of the customer's money this runner
-- may be holding. A table rather than a CASE so Phase 3's progress-to-next-tier is a query
-- against the same rows the gate reads, instead of the same thresholds written twice.
CREATE TABLE IF NOT EXISTS runner_tier_levels (
  code        TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  rank        INT NOT NULL UNIQUE,
  min_errands INT NOT NULL,
  min_trust   NUMERIC NOT NULL,
  goods_limit NUMERIC       -- NULL = uncapped
);
ALTER TABLE runner_tier_levels ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "read_tier_levels" ON runner_tier_levels;
-- Public on purpose: "what do I need for Silver" is common knowledge, and a ladder nobody can see
-- motivates nobody. The reputation formula's WEIGHTS stay private; these thresholds are the rules
-- of the game.
CREATE POLICY "read_tier_levels" ON runner_tier_levels FOR SELECT TO anon, authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON runner_tier_levels FROM authenticated, anon;

INSERT INTO runner_tier_levels (code, label, rank, min_errands, min_trust, goods_limit) VALUES
  ('new',      'New',      0,   0, 0,   300),
  ('bronze',   'Bronze',   1,   5, 3.5, 1000),
  ('silver',   'Silver',   2,  25, 3.8, 3000),
  ('gold',     'Gold',     3,  75, 4.2, 8000),
  ('platinum', 'Platinum', 4, 200, 4.4, NULL)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label, rank = EXCLUDED.rank, min_errands = EXCLUDED.min_errands,
  min_trust = EXCLUDED.min_trust, goods_limit = EXCLUDED.goods_limit;

/* Where a runner stands, and what stands between them and the next rung.

   Readable by any signed-in user because the customer is shown the badge and the errands-done
   count — that is the point of a tier. It returns thresholds and counts, never formula weights. */
CREATE OR REPLACE FUNCTION public.runner_tier(p_runner_id uuid)
RETURNS TABLE (
  runner_id uuid, code text, label text, rank int,
  errands_done int, trust numeric, goods_limit numeric,
  next_code text, next_label text, next_min_errands int, next_min_trust numeric,
  errands_to_next int, trust_to_next numeric
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_done int; v_trust numeric; cur runner_tier_levels; nxt runner_tier_levels;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to read a runner tier';
  END IF;

  SELECT count(*) INTO v_done FROM errands
   WHERE errands.runner_id = p_runner_id AND status = 'settled';
  SELECT COALESCE(reputation_score, 0) INTO v_trust FROM service_providers WHERE id = p_runner_id;
  IF v_trust IS NULL THEN RETURN; END IF;   -- not a provider: no row, nothing learned

  -- Highest rung whose BOTH conditions are met. 'new' has thresholds of zero, so an approved
  -- runner always matches at least it.
  SELECT * INTO cur FROM runner_tier_levels
   WHERE min_errands <= v_done AND min_trust <= v_trust
   ORDER BY rank DESC LIMIT 1;
  SELECT * INTO nxt FROM runner_tier_levels WHERE rank = cur.rank + 1;

  RETURN QUERY SELECT
    p_runner_id, cur.code, cur.label, cur.rank, v_done, v_trust, cur.goods_limit,
    nxt.code, nxt.label, nxt.min_errands, nxt.min_trust,
    -- NULL, not 0, at the top of the ladder: "0 errands to go" would read as almost-there.
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, nxt.min_errands - v_done) END,
    CASE WHEN nxt.code IS NULL THEN NULL ELSE GREATEST(0, round(nxt.min_trust - v_trust, 2)) END;
END; $$;
REVOKE ALL ON FUNCTION public.runner_tier(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.runner_tier(uuid) TO authenticated;

/* The gate itself, as one answer. Server-side, and the only place the rule is written.

   🔴 A GOODS-FREE ERRAND IS EXEMPT. "Queue at the passport office", "collect my parcel", "drop
   these keys" involve none of the customer's money, so a limit on money handled has nothing to
   bite on — and refusing them would lock a New runner out of the very errands they could safely
   build a record with. This is the supply unlock, not an oversight. */
CREATE OR REPLACE FUNCTION public.errand_within_goods_limit(p_runner_id uuid, p_goods numeric)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_limit numeric;
BEGIN
  IF COALESCE(p_goods, 0) <= 0 THEN RETURN true; END IF;   -- no goods money, no gate

  /* FOUND, not a flag column. `SELECT x, true INTO v_limit, v_found` sets BOTH targets to NULL
     when the query returns no rows — so `IF NOT v_found` would evaluate NULL, fall through, and
     the function would return true for a runner it could not find. A gate that fails open is
     worse than no gate, because it looks enforced. */
  SELECT rt.goods_limit INTO v_limit FROM public.runner_tier(p_runner_id) rt;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN v_limit IS NULL OR p_goods <= v_limit;            -- NULL limit = uncapped (Platinum)
END; $$;
REVOKE ALL ON FUNCTION public.errand_within_goods_limit(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.errand_within_goods_limit(uuid, numeric) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) The Saathi platform fee.
--
-- Separate from platform_fee_pct() (1%, escrow bookings) because it is a different charge on a
-- different base: 1% of a ₹60 errand fee is 60 paise, which is not a business. This is a fee the
-- RUNNER owes Seva on the ERRAND FEE ONLY — never on the goods, which are the customer's money
-- passing through. It is POLICY, and it is stamped onto errands.platform_fee at settle so a
-- historical row keeps the rate it was actually charged (the lesson from the 15% → 1% change:
-- fee + payout = amount is the invariant; the rate is not).
CREATE OR REPLACE FUNCTION public.saathi_platform_fee_pct()
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT 0.05::numeric $$;
GRANT EXECUTE ON FUNCTION public.saathi_platform_fee_pct() TO anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8) Who is a runner. An approved provider in the Saathi category — either as their primary
--    category or through provider_services, which exists precisely for "also offers".
CREATE OR REPLACE FUNCTION public.my_runner_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT sp.id FROM service_providers sp
  WHERE sp.user_id = auth.uid()
    AND sp.status = 'approved'
    AND (sp.category_id = public.saathi_category_id()
         OR EXISTS (SELECT 1 FROM provider_services ps
                     WHERE ps.provider_id = sp.id
                       AND ps.category_id = public.saathi_category_id()))
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.my_runner_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_runner_id() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9) The RPCs. Every write to every table above goes through one of these.
--
-- 🔴 NONE OF THEM RETURNS THE `errands` COMPOSITE. A SECURITY DEFINER function runs as the table
-- owner and therefore bypasses the column grants §5 just established — returning `errands` would
-- hand back pickup_address to whoever called it, undoing the lockdown through the front door.
-- (This is why start_negotiation returns `offers` and never service_providers.) They return the
-- id; the client reads what it is entitled to through errand_location() and the granted columns.

-- post_errand — the customer creates it. Address goes in as text; the coarse pincode is what the
-- feed will show until someone accepts.
CREATE OR REPLACE FUNCTION public.post_errand(
  p_title text, p_description text, p_errand_fee numeric,
  p_goods_estimate numeric DEFAULT 0,
  p_pickup_address text DEFAULT NULL, p_pickup_pincode text DEFAULT NULL,
  p_pickup_lat double precision DEFAULT NULL, p_pickup_lng double precision DEFAULT NULL,
  p_drop_address text DEFAULT NULL, p_drop_pincode text DEFAULT NULL,
  p_drop_lat double precision DEFAULT NULL, p_drop_lng double precision DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_id uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'You must be signed in to post an errand'; END IF;
  IF btrim(COALESCE(p_title, '')) = '' THEN RAISE EXCEPTION 'an errand needs a title'; END IF;
  IF btrim(COALESCE(p_description, '')) = '' THEN
    RAISE EXCEPTION 'say what you need done — the runner is deciding whether to take it';
  END IF;
  IF p_errand_fee IS NULL OR p_errand_fee <= 0 THEN
    RAISE EXCEPTION 'offer the runner a fee';
  END IF;
  IF COALESCE(p_goods_estimate, 0) < 0 THEN RAISE EXCEPTION 'goods estimate cannot be negative'; END IF;
  IF btrim(COALESCE(p_pickup_address, '')) = '' AND btrim(COALESCE(p_drop_address, '')) = '' THEN
    RAISE EXCEPTION 'an errand needs at least one address';
  END IF;

  INSERT INTO errands (customer_id, category_id, title, description, errand_fee, goods_estimate,
                       pickup_address, pickup_pincode, pickup_lat, pickup_lng,
                       drop_address, drop_pincode, drop_lat, drop_lng)
  VALUES (uid, public.saathi_category_id(), btrim(p_title), btrim(p_description),
          p_errand_fee, COALESCE(p_goods_estimate, 0),
          NULLIF(btrim(COALESCE(p_pickup_address, '')), ''), NULLIF(btrim(COALESCE(p_pickup_pincode, '')), ''),
          p_pickup_lat, p_pickup_lng,
          NULLIF(btrim(COALESCE(p_drop_address, '')), ''), NULLIF(btrim(COALESCE(p_drop_pincode, '')), ''),
          p_drop_lat, p_drop_lng)
  RETURNING id INTO v_id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (v_id, NULL, 'posted', uid, 'customer',
          jsonb_build_object('fee', p_errand_fee, 'goods_estimate', COALESCE(p_goods_estimate, 0)));
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision) TO authenticated;

/* open_errands — what a runner may see BEFORE accepting anything.

   This is the read half of the privacy invariant, so it lives with the write half rather than
   waiting for the dispatch phase. It returns no address and no coordinates: a pincode, and a
   distance measured from the runner's own snapped base to the errand's snapped pickup point.

   `within_my_limit` is returned rather than used to filter. An errand above the runner's tier is
   SHOWN, marked, and not acceptable — "needs Silver, 12 errands away" tells them what the ladder
   is for, where hiding it makes the app look empty and teaches nobody anything. */
CREATE OR REPLACE FUNCTION public.open_errands(
  p_radius_km double precision DEFAULT 15, p_limit int DEFAULT 30
) RETURNS TABLE (
  id uuid, title text, description text, goods_estimate numeric, errand_fee numeric,
  pickup_pincode text, drop_pincode text, two_stop boolean,
  distance_km double precision, created_at timestamptz, expires_at timestamptz,
  bid_count int, my_bid numeric, within_my_limit boolean
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_runner uuid := public.my_runner_id(); v_geo extensions.geography; v_limit numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN RETURN; END IF;   -- not an approved Saathi runner: nothing to see

  SELECT sp.geo INTO v_geo FROM service_providers sp WHERE sp.id = v_runner;
  SELECT rt.goods_limit INTO v_limit FROM public.runner_tier(v_runner) rt;

  RETURN QUERY
  SELECT e.id, e.title, e.description, e.goods_estimate, e.errand_fee,
         e.pickup_pincode, e.drop_pincode,
         (e.drop_address IS NOT NULL) AS two_stop,
         CASE WHEN v_geo IS NULL OR e.pickup_geo IS NULL THEN NULL
              ELSE round((ST_Distance(e.pickup_geo, v_geo) / 1000)::numeric, 1)::double precision
         END AS distance_km,
         e.created_at, e.expires_at,
         (SELECT count(*)::int FROM errand_fee_offers b
           WHERE b.errand_id = e.id AND b.status = 'pending') AS bid_count,
         (SELECT b.amount FROM errand_fee_offers b
           WHERE b.errand_id = e.id AND b.runner_id = v_runner AND b.status = 'pending') AS my_bid,
         (COALESCE(e.goods_estimate, 0) <= 0 OR v_limit IS NULL OR e.goods_estimate <= v_limit)
           AS within_my_limit
    FROM errands e
   WHERE e.status = 'posted'
     AND e.expires_at > now()
     AND e.customer_id <> auth.uid()          -- never offer someone their own errand
     AND (v_geo IS NULL OR e.pickup_geo IS NULL
          OR ST_DWithin(e.pickup_geo, v_geo, p_radius_km * 1000))
   ORDER BY e.created_at DESC, e.id           -- a total order: offset paging must be stable
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
END; $$;
REVOKE ALL ON FUNCTION public.open_errands(double precision, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_errands(double precision, int) TO authenticated;

-- accept_errand — the runner claims it at the posted fee. THE GATE IS HERE.
CREATE OR REPLACE FUNCTION public.accept_errand(p_errand_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); t record;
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
          '. They can now see the address.', 'success', '/services/saathi/' || e.id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.accept_errand(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_errand(uuid) TO authenticated;

-- counter_errand_fee — the runner's bid. Gated too: there is no point bidding on custody you
-- could not be granted, and letting them find out only after the customer picks them is worse.
CREATE OR REPLACE FUNCTION public.counter_errand_fee(
  p_errand_id uuid, p_amount numeric, p_note text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); v_bid uuid; t record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  IF v_runner IS NULL THEN RAISE EXCEPTION 'Only an approved Saathi runner can bid'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'a counter needs an amount'; END IF;

  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  IF e.customer_id = auth.uid() THEN RAISE EXCEPTION 'you cannot bid on your own errand'; END IF;
  IF e.status <> 'posted' OR e.expires_at <= now() THEN
    RAISE EXCEPTION 'this errand is no longer open';
  END IF;
  IF NOT public.errand_within_goods_limit(v_runner, e.goods_estimate) THEN
    SELECT * INTO t FROM public.runner_tier(v_runner) rt;
    RAISE EXCEPTION 'This errand is above your % goods limit of ₹%.', t.label, trim_scale(t.goods_limit);
  END IF;

  UPDATE errand_fee_offers SET status = 'withdrawn', responded_at = now()
   WHERE errand_id = e.id AND runner_id = v_runner AND status = 'pending';

  INSERT INTO errand_fee_offers (errand_id, runner_id, amount, note, expires_at)
  VALUES (e.id, v_runner, p_amount, NULLIF(btrim(COALESCE(p_note, '')), ''),
          LEAST(e.expires_at, now() + interval '2 hours'))
  RETURNING id INTO v_bid;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, e.status, e.status, auth.uid(), 'runner',
          jsonb_build_object('event', 'fee_bid', 'amount', p_amount));
  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (e.customer_id, 'A runner countered your fee',
          'Someone will run "' || e.title || '" for ₹' || trim_scale(p_amount) ||
          ' instead of ₹' || trim_scale(e.errand_fee) || '.', 'info',
          '/services/saathi/' || e.id);
  RETURN v_bid;
END; $$;
REVOKE ALL ON FUNCTION public.counter_errand_fee(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.counter_errand_fee(uuid, numeric, text) TO authenticated;

-- accept_errand_bid — the customer picks a bid, which sets the fee AND assigns that runner.
-- The gate is re-checked here: the bid may be hours old and a tier is a live fact.
CREATE OR REPLACE FUNCTION public.accept_errand_bid(p_bid_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b errand_fee_offers; e errands; v_runner_user uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;

  SELECT * INTO b FROM errand_fee_offers WHERE id = p_bid_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'offer not found'; END IF;
  SELECT * INTO e FROM errands WHERE id = b.errand_id FOR UPDATE;
  IF e.customer_id <> auth.uid() THEN RAISE EXCEPTION 'not your errand'; END IF;
  IF e.status <> 'posted' THEN RAISE EXCEPTION 'this errand is no longer open'; END IF;
  IF b.status <> 'pending' THEN RAISE EXCEPTION 'that offer is no longer open'; END IF;
  IF b.expires_at <= now() THEN RAISE EXCEPTION 'that offer has expired'; END IF;
  IF NOT public.errand_within_goods_limit(b.runner_id, e.goods_estimate) THEN
    RAISE EXCEPTION 'that runner can no longer handle this errand''s goods value';
  END IF;

  UPDATE errand_fee_offers SET status = 'accepted', responded_at = now() WHERE id = b.id;
  UPDATE errand_fee_offers SET status = 'declined', responded_at = now()
   WHERE errand_id = e.id AND id <> b.id AND status = 'pending';
  UPDATE errands SET runner_id = b.runner_id, errand_fee = b.amount,
                     status = 'accepted', accepted_at = now()
   WHERE id = e.id;

  SELECT user_id INTO v_runner_user FROM service_providers WHERE id = b.runner_id;
  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, 'posted', 'accepted', auth.uid(), 'customer',
          jsonb_build_object('event', 'bid_accepted', 'fee', b.amount));
  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (v_runner_user, 'Your offer was accepted',
          '₹' || trim_scale(b.amount) || ' agreed for "' || e.title ||
          '". The address is now visible.', 'success', '/services/saathi/' || e.id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.accept_errand_bid(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_errand_bid(uuid) TO authenticated;

-- start_errand — the runner is on it. Optional, and only a marker; nothing gates on it.
CREATE OR REPLACE FUNCTION public.start_errand(p_errand_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id();
BEGIN
  IF v_runner IS NULL THEN RAISE EXCEPTION 'Only the assigned runner can do that'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND OR e.runner_id IS DISTINCT FROM v_runner THEN RAISE EXCEPTION 'not your errand'; END IF;
  IF e.status <> 'accepted' THEN RAISE EXCEPTION 'this errand is not waiting to start'; END IF;

  UPDATE errands SET status = 'in_progress' WHERE id = e.id;
  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role)
  VALUES (e.id, 'accepted', 'in_progress', auth.uid(), 'runner');
  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (e.customer_id, 'Your runner has started',
          '"' || e.title || '" is under way.', 'info', '/services/saathi/' || e.id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.start_errand(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_errand(uuid) TO authenticated;

-- complete_errand — the runner reports what the goods actually cost and shows the bill.
CREATE OR REPLACE FUNCTION public.complete_errand(
  p_errand_id uuid, p_final_goods_cost numeric DEFAULT NULL, p_receipt_url text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_runner uuid := public.my_runner_id(); v_goods numeric; v_total numeric;
BEGIN
  IF v_runner IS NULL THEN RAISE EXCEPTION 'Only the assigned runner can do that'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND OR e.runner_id IS DISTINCT FROM v_runner THEN RAISE EXCEPTION 'not your errand'; END IF;
  IF e.status NOT IN ('accepted','in_progress') THEN
    RAISE EXCEPTION 'this errand is not in progress';
  END IF;
  IF COALESCE(p_final_goods_cost, 0) < 0 THEN RAISE EXCEPTION 'goods cost cannot be negative'; END IF;

  v_goods := COALESCE(p_final_goods_cost, e.goods_estimate, 0);
  v_total := v_goods + e.errand_fee;

  UPDATE errands SET status = 'completed', completed_at = now(),
                     final_goods_cost = v_goods,
                     receipt_url = COALESCE(NULLIF(btrim(COALESCE(p_receipt_url,'')),''), receipt_url)
   WHERE id = e.id;

  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, e.status, 'completed', auth.uid(), 'runner',
          jsonb_build_object('goods', v_goods, 'fee', e.errand_fee,
                             'receipt', (p_receipt_url IS NOT NULL)));
  -- The message states the whole sum, because the customer is about to pay it by UPI themselves.
  INSERT INTO notifications (user_id, title, message, type, link)
  VALUES (e.customer_id, 'Errand done — pay your runner',
          'Pay ₹' || trim_scale(v_total) || ' by UPI (₹' || trim_scale(v_goods) ||
          ' goods + ₹' || trim_scale(e.errand_fee) || ' fee), then confirm.', 'success',
          '/services/saathi/' || e.id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.complete_errand(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_errand(uuid, numeric, text) TO authenticated;

/* settle_errand — the CUSTOMER confirms they paid the runner directly.

   🔴 This moves no money. It cannot: Seva is not holding any. It records that the direct UPI
   payment happened, accrues Seva's fee from the runner on the errand fee only, and recomputes
   both reputations. The customer is the one who confirms, for the same reason as everywhere else
   in this codebase — whoever benefits from a claim does not get to make it, and the runner
   marking themselves paid is exactly that claim. */
CREATE OR REPLACE FUNCTION public.settle_errand(p_errand_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e errands; v_fee numeric; v_runner_user uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in'; END IF;
  SELECT * INTO e FROM errands WHERE id = p_errand_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'errand not found'; END IF;
  IF e.customer_id <> auth.uid() THEN
    RAISE EXCEPTION 'only the customer can confirm they have paid';
  END IF;
  IF e.status <> 'completed' THEN RAISE EXCEPTION 'this errand is not finished yet'; END IF;

  -- On the ERRAND FEE ONLY. The goods money is the customer's, passing through the runner's hands.
  v_fee := round(e.errand_fee * public.saathi_platform_fee_pct(), 2);

  UPDATE errands SET status = 'settled', settled_at = now(), platform_fee = v_fee
   WHERE id = e.id;

  SELECT user_id INTO v_runner_user FROM service_providers WHERE id = e.runner_id;
  INSERT INTO errand_events (errand_id, from_status, to_status, actor_id, actor_role, meta)
  VALUES (e.id, 'completed', 'settled', auth.uid(), 'customer',
          jsonb_build_object('fee', e.errand_fee, 'goods', e.final_goods_cost,
                             'platform_fee', v_fee, 'paid_by', 'upi_direct'));

  INSERT INTO notifications (user_id, title, message, type, link) VALUES
    (v_runner_user, 'Errand settled',
     '₹' || trim_scale(e.errand_fee) || ' confirmed. Seva''s fee on this errand is ₹' ||
     trim_scale(v_fee) || '. Rate your customer.', 'success', '/services/saathi/' || e.id),
    (e.customer_id, 'Errand settled', 'Rate your runner — it is what makes the next match better.',
     'success', '/services/saathi/' || e.id);

  -- Both parties' trust is re-derived from what just happened. compute_reputation is revoked from
  -- authenticated; this is DEFINER, so it runs as owner and may call it. Phase 3 teaches that
  -- function to read errands — until then a runner's ops term still comes from bookings only.
  PERFORM public.compute_reputation('provider', e.runner_id);
  PERFORM public.compute_reputation('customer', e.customer_id);
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.settle_errand(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_errand(uuid) TO authenticated;

-- cancel_errand — either party backs out. Cancelling CLOSES the address again (see §5).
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
  RETURN e.id;
END; $$;
REVOKE ALL ON FUNCTION public.cancel_errand(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_errand(uuid, text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 10) Fail the migration rather than find any of this in a browser. Each block is a property the
--     file exists to establish; 20260818120000 shipped believing a REVOKE FROM PUBLIC excluded
--     anon, and it did not.
DO $$
DECLARE leaked text; missing text; v_model text;
BEGIN
  -- (a) the category is real, and its model is decided
  SELECT engagement_model INTO v_model FROM service_categories WHERE slug = 'saathi';
  IF v_model IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'the Saathi category is not on the lead model (got %)', COALESCE(v_model, 'NULL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM category_kyc_requirements r
                   JOIN service_categories c ON c.id = r.category_id
                  WHERE c.slug = 'saathi' AND r.doc_code = 'photo_id' AND r.requirement = 'required') THEN
    RAISE EXCEPTION 'Saathi has no KYC checklist — the base-requirements trigger did not fire';
  END IF;

  -- (b) no address column is selectable by a client
  SELECT string_agg(DISTINCT column_name, ', ') INTO leaked
  FROM information_schema.column_privileges
  WHERE table_schema = 'public' AND table_name = 'errands'
    AND privilege_type = 'SELECT' AND grantee IN ('anon','authenticated')
    AND column_name IN ('pickup_address','pickup_lat','pickup_lng','pickup_geo',
                        'drop_address','drop_lat','drop_lng');
  IF leaked IS NOT NULL THEN
    RAISE EXCEPTION 'Errand address privacy violated: % selectable by anon/authenticated', leaked;
  END IF;

  -- (c) and the lockdown did not take the rest of the table with it
  SELECT string_agg(c.column_name, ', ') INTO missing
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'errands'
    AND c.column_name NOT IN ('pickup_address','pickup_lat','pickup_lng','pickup_geo',
                              'drop_address','drop_lat','drop_lng')
    AND NOT EXISTS (
      SELECT 1 FROM information_schema.column_privileges p
      WHERE p.table_schema = 'public' AND p.table_name = 'errands'
        AND p.column_name = c.column_name AND p.privilege_type = 'SELECT'
        AND p.grantee = 'authenticated');
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Errand lockdown went too far: % is no longer selectable', missing;
  END IF;

  -- (d) anon executes none of it. Supabase's default privileges grant EXECUTE to anon on every
  --     new function in public, and REVOKE ... FROM PUBLIC does not remove a direct role grant.
  SELECT string_agg(sig, ', ') INTO leaked FROM (
    SELECT sig FROM unnest(ARRAY[
      'public.post_errand(text,text,numeric,numeric,text,text,double precision,double precision,text,text,double precision,double precision)',
      'public.open_errands(double precision,int)',
      'public.accept_errand(uuid)',
      'public.counter_errand_fee(uuid,numeric,text)',
      'public.accept_errand_bid(uuid)',
      'public.start_errand(uuid)',
      'public.complete_errand(uuid,numeric,text)',
      'public.settle_errand(uuid)',
      'public.cancel_errand(uuid,text)',
      'public.errand_location(uuid)',
      'public.runner_tier(uuid)',
      'public.errand_within_goods_limit(uuid,numeric)',
      'public.my_runner_id()',
      'public.is_errand_party(uuid)'
    ]) AS sig
    WHERE has_function_privilege('anon', sig, 'EXECUTE')
  ) x;
  IF leaked IS NOT NULL THEN
    RAISE EXCEPTION 'anon can execute: %', leaked;
  END IF;

  -- (e) nothing here may write to a client
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
              WHERE table_schema='public' AND table_name IN ('errands','errand_events','errand_fee_offers')
                AND grantee IN ('anon','authenticated')
                AND privilege_type IN ('INSERT','UPDATE','DELETE')) THEN
    RAISE EXCEPTION 'errand tables are client-writable — they are RPC-only';
  END IF;

  -- (f) the gate is a real rule, not a column somebody can set
  IF (SELECT goods_limit FROM runner_tier_levels WHERE code = 'new') IS NULL THEN
    RAISE EXCEPTION 'the New tier has no goods limit — the gate would pass everything';
  END IF;
  IF (SELECT count(*) FROM runner_tier_levels) < 5 THEN
    RAISE EXCEPTION 'the runner tier ladder is incomplete';
  END IF;
END $$;

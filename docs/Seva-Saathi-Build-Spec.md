# Seva — Saathi (Errand Runner): Build Spec

> The first **per-category service** to wire a non-escrow engagement model to a real flow. Read `CLAUDE.md`, `/docs/Seva-Decisions-Log.md`, and `/docs/Seva-Saathi-Domain-Design.md` (the full rationale) first. This spec is the *build*; the domain-design doc is the *why*. Because this is large, it is scoped in **phases** — build and verify one before the next.

---

## Where you are (grounded in the current repo)

- **The engagement-model infrastructure already exists.** `service_categories.engagement_model` (`placement` / `lead` / `escrow` / `directory`) + `model_decided_at` were added in `20260828120000_seva_category_engagement_model.sql`, admin-driven via `/admin/categories`. **But nothing consumes it yet** — that migration states plainly: *"No booking, payment, escrow or fee path reads this column yet… wiring a model to a different checkout is later work, per category."* **Saathi is that first wiring.**
- Today **all** categories run the identical escrow flow (UPI → Razorpay escrow → 1% fee → wallet → release on confirm). Saathi must **not** use it.
- You have: the Step-7 reputation engine, Step-6 bidirectional reviews, Step-10 structured bargaining, Step-11 PostGIS matching + `search_providers`, saved addresses + booking service-location, KYC (live selfie + Indian IDs), disputes, `trust_tier` + `recompute_trust_tier`, and the dormant wallet ledger. **Saathi reuses all of these — it should build almost no new trust/identity machinery.**

## The core principle for this build

**Connect the trust, keep the money independent.** Saathi feeds the *existing* shared reputation/KYC/dispute systems (person-level, portable) and adds only its own *transaction-level* pieces: the `lead` money flow, the errand post-and-accept flow, errand-specific review dimensions, and the goods-value gate. Do **not** fork a second reputation system.

**Saathi's engagement model = `lead`** (errands are not §9(5)-notified; customer reimburses the runner directly by UPI; Seva takes a small per-errand fee from the runner). Escrow stays dormant for this category.

---

## Phase 1 — the errand data model + the `lead` money posture

`supabase/migrations/20260829120000_seva_saathi_errands.sql`:

```sql
/* Seva — Saathi (errand runner). The first category wired to a non-escrow (lead) model.
   Money never touches Seva: customer reimburses the runner directly by UPI (goods + errand fee);
   Seva accrues a small per-errand platform fee FROM THE RUNNER, on the ERRAND FEE ONLY, on
   completion only. Not §9(5) (errands are not notified housekeeping/transport). See
   /docs/Seva-Saathi-Domain-Design.md and the Decisions Log for rationale. */

-- Errands are their own object (not bookings — different money posture, different lifecycle).
CREATE TABLE IF NOT EXISTS errands (
  id            UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_id   UUID REFERENCES auth.users(id) NOT NULL,
  runner_id     UUID REFERENCES auth.users(id),            -- null until accepted
  category_id   UUID REFERENCES service_categories(id),    -- the Saathi category
  title         TEXT NOT NULL,
  description   TEXT NOT NULL,
  -- money (all direct customer↔runner; Seva never holds it)
  goods_estimate    NUMERIC DEFAULT 0,   -- estimated goods cost (0 = no goods, see gate exemption)
  errand_fee        NUMERIC NOT NULL,    -- what the customer offers the runner (bargainable)
  final_goods_cost  NUMERIC,             -- actual, from the shown bill
  -- locations: 1 or 2 (A→B courier needs no customer visit). Precise address revealed per RLS.
  pickup_address    TEXT, pickup_lat double precision, pickup_lng double precision,
  drop_address      TEXT, drop_lat double precision, drop_lng double precision,
  status        TEXT NOT NULL DEFAULT 'posted' CHECK (status IN
                  ('posted','accepted','in_progress','completed','settled','cancelled','disputed','expired')),
  receipt_url   TEXT,                    -- proof of goods (feeds receipt_compliance)
  platform_fee  NUMERIC,                 -- accrued from runner on completion (errand_fee only)
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  accepted_at   TIMESTAMPTZ, completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_errands_status ON errands(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_errands_runner ON errands(runner_id);
CREATE INDEX IF NOT EXISTS idx_errands_customer ON errands(customer_id);

ALTER TABLE errands ENABLE ROW LEVEL SECURITY;
-- Customer sees own; runner sees own; a POSTED errand's COARSE info is visible to eligible runners
-- for dispatch, but the PRECISE address is revealed only to the assigned runner after acceptance
-- (same privacy invariant as booking service-location). Writes are RPC-only.
CREATE POLICY errands_read_own ON errands FOR SELECT TO authenticated
  USING (customer_id = auth.uid() OR runner_id = auth.uid());
REVOKE INSERT, UPDATE, DELETE ON errands FROM authenticated, anon;

-- Precise-address reveal: a runner reading a posted errand for dispatch gets coarse fields only.
-- The dispatch feed is served by an RPC that returns distance + area, never raw pickup/drop
-- address, until they are the accepted runner. (Mirror the Step-11 coordinate-privacy invariant.)
```

Plus the RPCs (bodies follow the established SECURITY DEFINER pattern):
- `post_errand(...)` — customer creates a `posted` errand (validates they're the customer; stores locations; sets fee).
- `accept_errand(errand_id)` — runner claims a `posted` errand. **Enforces the goods-value gate** (see Phase 3): rejects if `goods_estimate` exceeds the runner's tier limit. Sets `runner_id`, `accepted`, `accepted_at`. Reveals precise address to that runner only.
- `counter_errand_fee(errand_id, amount)` — **reuse Step-10 bargaining** for the fee; do not rebuild.
- `complete_errand(errand_id, final_goods_cost, receipt_url)` — runner marks done; records the bill.
- `settle_errand(errand_id)` — customer confirms settlement (they've paid goods + fee by UPI). Accrues `platform_fee` from the runner (on `errand_fee` only). Triggers reputation recompute for **both** parties.

---

## Phase 2 — dispatch (waves that don't starve supply) + the flow

- **Dispatch RPC / notification waves:**
  - **Wave 1 (~30–60s):** highest-`trust_tier`/reputation available runners within a near radius. Head start, **not** exclusivity.
  - **Wave 2:** widen (lower trust, farther).
  - **Auto-widen** if no acceptance — an errand must never sit unfilled by rule.
  - **Customer opt-out escape valve:** if still unfilled, *"No verified runners available — open to new runners?"*
  - Reuse the existing realtime notification machinery; the runner's feed updates live (no refresh).
- **Customer UI (`app/saathi/` or under services):** pick Saathi → title + description → pick a **saved address** or GPS pin (support **1 or 2 locations**) → goods estimate + errand fee → post. Live status as it's accepted/completed.
- **Runner UI:** live feed of eligible errands (coarse location only pre-accept) → accept / ignore / **counter fee** → **"Open in Google Maps"** (prefilled coords; address is source of truth) → mark complete + upload receipt.
- **Settlement:** customer pays goods + fee **by UPI directly** (no escrow, no cash) → customer taps "settle" → both rate each other.

---

## Phase 3 — trust, tiers, the goods gate, and visibility

- **Feed errand signals into the EXISTING Step-7 engine** (do not build a new one): errand-specific review dimensions (honesty 0.40 / care 0.25 / speed 0.20 / communication 0.15) + operational facts (completion, cancellation, receipt_compliance, dispute_fault_rate). Blend 0.60 review + 0.40 ops, Bayesian-shrunk, time-decayed, rater-weighted — exactly as Step 7, with errand inputs.
- **Progression = count + trust floor** (a *separate* system from the 1–5 score):

  | Tier | Requirement | Goods limit |
  |---|---|---|
  | New | verified | ₹300 |
  | Bronze | 5 errands + trust ≥ 3.5 | ₹1,000 |
  | Silver | 25 + trust ≥ 3.8 | ₹3,000 |
  | Gold | 75 + trust ≥ 4.2 | ₹8,000 |
  | Platinum | 200 + trust ≥ 4.4 | uncapped |

  (Starting values — tunable.) The gate is enforced in `accept_errand`. **Goods-money-free errands (`goods_estimate = 0`) are EXEMPT from the gate — open to all tiers** (a major supply unlock; document detection).
- **Review dimensions explained at point of rating** (helper text per §3.3 of the design doc).
- **Bidirectional** — runner rates the customer too (availability, clarity, fairness, respect). A low-trust customer is deprioritised.
- **Visibility (common knowledge):** runner dashboard shows tier + score + **progress to next tier** + dimension breakdown; errands above their limit show *"needs Silver — X errands away"*, not hidden. Customer sees runner tier badge + score + errands-done. A public **"How trust works"** page. **Never expose the raw formula weights.**

---

## Gotchas / decisions baked in

- **Saathi's category `engagement_model` must be set to `lead`** in `/admin/categories` (the infra exists; this is the first category to be *consumed*, not just recorded). The checkout/flow reads it to route to the errand flow, not escrow.
- **Money never touches Seva** — customer→runner UPI direct; Seva accrues a small fee **from the runner, on the errand fee only, on completion only.** Collect by **accrue-and-settle** (periodic UPI link) at launch; migrate to a prepaid runner balance (the dormant wallet ledger) only if collection fails.
- **UPI only — no cash, no escrow** for Saathi.
- **Precise address revealed only to the accepted runner** (RLS), mirroring the Step-11/booking-location invariant. Dispatch feed shows distance/area, never raw address.
- **Reuse, don't rebuild:** Step-7 reputation, Step-6 reviews, Step-10 bargaining, Step-11 matching, KYC, disputes. Saathi adds only the errand object, the lead money flow, dispatch waves, and the goods gate.
- **Exclusions (do NOT build):** group/bulk multi-customer errands, cash, escrow-for-errands, in-app navigation/tracking, runner subscription.

---

## Definition of done

- Saathi category exists with `engagement_model = 'lead'`; the errand flow (not escrow) is what runs for it.
- A customer can post an errand (1 or 2 locations, saved addresses, goods estimate + fee); eligible runners get waved notifications (head-start by trust, auto-widening, customer opt-out); a runner can accept / counter-fee / complete with receipt; both settle by direct UPI and rate each other.
- 🔴 Seva never holds errand money; the platform fee is accrued from the runner, on the errand fee only, on completion only.
- 🔴 The goods-value gate is enforced server-side in `accept_errand` (a runner cannot accept above their tier limit); goods-free errands are exempt; the gate is visible to both sides (never the raw weights).
- 🔴 Precise address is revealed only to the accepted runner (RLS); the dispatch feed exposes no raw address/coords.
- Trust feeds the existing Step-7 engine (no second reputation system); progression tiers = count + trust floor, shown with progress-to-next-tier.
- `npm run typecheck` and `npm run build` pass.

---

## Copy-paste prompt for Claude Code

```
Context: Seva. Read CLAUDE.md, /docs/Seva-Decisions-Log.md, /docs/Seva-Saathi-Domain-Design.md
(the rationale), and /docs/Seva-Saathi-Build-Spec.md (this spec — the source of truth) first.
We are building the FIRST per-category service: Saathi (errand runner), wired to the LEAD
engagement model — NOT escrow.

Read these first, then propose a phased plan and WAIT for my OK before editing:
- supabase/migrations/20260828120000_seva_category_engagement_model.sql (the engagement_model
  infra — currently RECORDED but consumed nowhere; Saathi is the first to consume it)
- app/admin/categories/page.tsx (how models are set), lib matching/reputation/bargaining,
  supabase/migrations for Step-6 reviews, Step-7 reputation, Step-10 bargaining, Step-11
  search_providers + booking service-location (precise-address reveal pattern), KYC, disputes
- lib/supabase.ts

Build in PHASES; stop for my OK + my db push + my verify between each:

PHASE 1 — errand model + lead money posture.
  Migration 20260829120000_seva_saathi_errands.sql per the spec: errands table (own object, not
  bookings), RLS (parties read; precise address revealed only to the accepted runner; RPC-only
  writes), and the RPCs post_errand / accept_errand (ENFORCES the goods-value gate) /
  counter_errand_fee (REUSE Step-10 bargaining) / complete_errand (records bill+receipt) /
  settle_errand (accrues the runner platform fee on the errand fee only, on completion only;
  recomputes reputation for both). Set the Saathi category's engagement_model='lead'.

PHASE 2 — dispatch + flow.
  Wave notifications (wave1 ~30-60s highest-trust nearby = head start not exclusivity; wave2
  widen; auto-widen if unaccepted; customer opt-out escape valve), reusing existing realtime.
  Customer UI (post: title/description, saved-address-or-GPS, 1 or 2 locations, goods estimate +
  fee) and runner UI (live feed coarse-location-only pre-accept, accept/ignore/counter,
  Open-in-Google-Maps prefilled, complete + receipt upload). Settlement by direct UPI (NO escrow,
  NO cash); both rate each other.

PHASE 3 — trust, tiers, gate, visibility.
  Feed errand signals into the EXISTING Step-7 engine (do NOT build a second reputation system):
  review dims honesty0.40/care0.25/speed0.20/communication0.15 + ops (completion, cancellation,
  receipt_compliance, dispute_fault_rate), blend 0.60/0.40. Progression = count + trust floor
  (New/Bronze/Silver/Gold/Platinum per the spec table) enforced in accept_errand; goods-free
  errands (goods_estimate=0) EXEMPT from the gate. Review dims explained at point of rating.
  Bidirectional (runner rates customer). Visibility: runner dashboard tier+score+progress-to-next
  +dimension breakdown; over-limit errands shown as "needs Silver — X away" not hidden; customer
  sees runner tier+score+errands-done; a public "How trust works" page. NEVER expose raw weights.

Do NOT: use escrow/cash for Saathi; hold errand money in Seva; build a second reputation system;
build group/bulk multi-customer errands, in-app navigation, live tracking, or a runner
subscription; touch other categories' flows.

Done when (verify per phase): customer posts → waved dispatch → runner accepts/counters/completes
→ direct-UPI settle → both rate; Seva never holds money; fee accrued from runner on errand-fee-
only on completion; goods gate enforced server-side (over-tier accept rejected) with goods-free
exempt; precise address revealed only to the accepted runner; trust feeds the Step-7 engine;
tiers = count+floor shown with progress; typecheck + build pass.

I'll db push each phase's migration and run checks between phases. After Phase 3, add
scripts/verify-saathi.mjs asserting: post/accept/complete/settle happy path; a runner CANNOT
accept above their tier limit; goods-free errand accepted by a New runner; precise address NOT
readable by a non-accepted runner; platform fee computed on errand_fee only; reputation recomputed
for both after settle. Then a watch-along browser check via Claude-in-Chrome (confirm connected,
pause before sign-in).

FINALLY: update /docs/Seva-Decisions-Log.md with a "Saathi (first per-category service)" entry —
engagement_model=lead and why (not §9(5); direct UPI; fee from runner on errand-fee-only);
two-track trust (score vs count-based tiers); goods gate with goods-free exemption; UPI-only/
no-escrow/no-cash; reuse-not-rebuild; and the exclusions. Concise, in the existing ✅/⏸️ style.

Report per phase what changed and how each "Done when" was verified — especially the goods gate
and the precise-address reveal.
```

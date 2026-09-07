/* Saathi — the errand flow, client side.
 *
 * THE ONE THING TO KEEP STRAIGHT: an errand is not a booking, because the money is not Seva's.
 * The customer pays the runner directly by UPI — goods plus the errand fee — and Seva accrues a
 * small fee FROM THE RUNNER on the errand fee only, at settle. There is no checkout in this file,
 * no Razorpay, no escrow and no wallet. If you find yourself importing lib/razorpay here, the
 * category's engagement model has been forgotten. See 20260829120000.
 *
 * The second thing: EVERY write goes through an RPC, and the precise address is never in a table
 * read. `errands` has its address columns revoked, so `select('*')` would 42501 — the helpers
 * below name their columns, and the address comes from errandLocation() alone.
 */
import { supabase } from '@/lib/supabase';

export type ErrandStatus =
  | 'posted' | 'accepted' | 'in_progress' | 'completed' | 'settled'
  | 'cancelled' | 'disputed' | 'expired';

/* The columns a client may actually SELECT. Address, coordinates and pickup_geo are absent
   because the grant is absent — this constant is the readable half of the lockdown, written out
   so a `select('*')` never creeps back in. */
export const ERRAND_SELECT =
  'id, customer_id, runner_id, category_id, title, description, goods_estimate, errand_fee, ' +
  'final_goods_cost, platform_fee, pickup_pincode, drop_pincode, status, receipt_url, ' +
  'needed_by, prepaid_goods, ' +
  'created_at, expires_at, accepted_at, completed_at, settled_at';

export type ErrandRow = {
  id: string;
  needed_by: string | null;
  prepaid_goods: boolean;
  customer_id: string;
  runner_id: string | null;
  category_id: string | null;
  title: string;
  description: string;
  goods_estimate: number;
  errand_fee: number;
  final_goods_cost: number | null;
  platform_fee: number | null;
  pickup_pincode: string | null;
  drop_pincode: string | null;
  status: ErrandStatus;
  receipt_url: string | null;
  created_at: string;
  expires_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
  settled_at: string | null;
};

export type OpenErrand = {
  id: string;
  title: string;
  description: string;
  goods_estimate: number;
  errand_fee: number;
  pickup_pincode: string | null;
  drop_pincode: string | null;
  two_stop: boolean;
  distance_km: number | null;
  created_at: string;
  expires_at: string | null;
  bid_count: number;
  my_bid: number | null;
  within_my_limit: boolean;
  needed_by: string | null;
  /* The customer pays the merchant, so the runner holds none of their money and the goods gate
     does not apply. `custody_value` is what the gate actually measures — goods_estimate stays as
     the sticker price, which is still what the runner should expect to see at the till. */
  prepaid_goods: boolean;
  custody_value: number;
  customer_errands_settled: number;
  customer_rating: number | null;
};

export type ErrandLocation = {
  errand_id: string;
  viewer_role: 'customer' | 'runner' | 'admin';
  revealed: boolean;
  pickup_address: string | null;
  pickup_pincode: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  drop_address: string | null;
  drop_pincode: string | null;
  drop_lat: number | null;
  drop_lng: number | null;
};

export type RunnerTier = {
  runner_id: string;
  code: string;
  label: string;
  rank: number;
  errands_done: number;
  trust: number;
  goods_limit: number | null;
  next_code: string | null;
  next_label: string | null;
  next_min_errands: number | null;
  next_min_trust: number | null;
  errands_to_next: number | null;
  trust_to_next: number | null;
};

export type FeeBid = {
  id: string;
  errand_id: string;
  runner_id: string;
  amount: number;
  note: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn' | 'expired';
  created_at: string;
  expires_at: string;
};

export type ErrandEvent = {
  id: string;
  errand_id: string;
  from_status: string | null;
  to_status: string;
  actor_role: 'customer' | 'runner' | 'system' | 'admin' | null;
  meta: Record<string, unknown> | null;
  created_at: string;
};

/* Status presentation. `settled` is the terminal good state — NOT `completed`, which here means
   "the runner is done and the customer has not yet confirmed they paid". Getting those two the
   wrong way round would tell a customer the errand is over while the runner is still owed money. */
export const ERRAND_STATUS: Record<ErrandStatus, { label: string; hint: string; text: string; bg: string }> = {
  posted:      { label: 'Looking for a runner', hint: 'Runners nearby have been told.', text: 'text-sky-300',     bg: 'bg-sky-500/10' },
  accepted:    { label: 'Runner assigned',      hint: 'They can see the address now.',  text: 'text-[#FF9933]',   bg: 'bg-[#FF9933]/10' },
  in_progress: { label: 'Under way',            hint: 'Your runner is on it.',          text: 'text-amber-300',   bg: 'bg-amber-500/10' },
  completed:   { label: 'Done — pay by UPI',    hint: 'Pay your runner, then confirm.', text: 'text-violet-300',  bg: 'bg-violet-500/10' },
  settled:     { label: 'Settled',              hint: 'Paid directly and confirmed.',   text: 'text-emerald-300', bg: 'bg-emerald-500/10' },
  cancelled:   { label: 'Cancelled',            hint: 'Nobody owes anybody anything.',  text: 'text-gray-400',    bg: 'bg-gray-500/10' },
  disputed:    { label: 'In dispute',           hint: 'Our team is looking at it.',     text: 'text-red-300',     bg: 'bg-red-500/10' },
  expired:     { label: 'Expired',              hint: 'Nobody picked it up in time.',   text: 'text-gray-400',    bg: 'bg-gray-500/10' },
};

export const TIER_STYLE: Record<string, { text: string; bg: string; ring: string }> = {
  new:      { text: 'text-gray-300',    bg: 'bg-gray-500/10',    ring: 'ring-gray-500/30' },
  bronze:   { text: 'text-amber-300',   bg: 'bg-amber-600/10',   ring: 'ring-amber-600/30' },
  silver:   { text: 'text-slate-200',   bg: 'bg-slate-400/10',   ring: 'ring-slate-400/30' },
  gold:     { text: 'text-yellow-300',  bg: 'bg-yellow-500/10',  ring: 'ring-yellow-500/30' },
  platinum: { text: 'text-cyan-200',    bg: 'bg-cyan-400/10',    ring: 'ring-cyan-400/30' },
};
export const tierStyle = (code: string | null | undefined) =>
  (code && TIER_STYLE[code]) || TIER_STYLE.new;

export const rupees = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** One decimal, always — the pickup point is snapped to a ~250 m grid, so a second would be a lie. */
export const errandDistance = (km: number | null) =>
  km === null || km === undefined ? null : km < 1 ? `${Math.round(km * 1000 / 100) * 100} m away` : `${km.toFixed(1)} km away`;

/* ── reads ─────────────────────────────────────────────────────────────────── */

/** Every errand this user is party to — RLS decides which, so no filter is needed here. */
export async function fetchMyErrands(): Promise<ErrandRow[]> {
  const { data, error } = await supabase
    .from('errands').select(ERRAND_SELECT).order('created_at', { ascending: false }).limit(100);
  if (error) { console.error('Failed to load errands:', error.message); return []; }
  return (data ?? []) as unknown as ErrandRow[];
}

export async function fetchErrand(id: string): Promise<ErrandRow | null> {
  const { data, error } = await supabase
    .from('errands').select(ERRAND_SELECT).eq('id', id).maybeSingle();
  if (error) { console.error('Failed to load errand:', error.message); return null; }
  return (data ?? null) as unknown as ErrandRow | null;
}

/**
 * The address, and whether it was actually sent.
 *
 * `revealed: false` means the fields came back NULL from the server — not blanked in the browser.
 * A runner who has not accepted gets NO ROW AT ALL, which is why this returns null rather than a
 * withheld shape: there is nothing to render, not even an outline.
 */
export async function fetchErrandLocation(id: string): Promise<ErrandLocation | null> {
  const { data, error } = await supabase.rpc('errand_location', { p_errand_id: id });
  if (error) { console.error('errand_location failed:', error.message); return null; }
  return ((data ?? [])[0] ?? null) as ErrandLocation | null;
}

export async function fetchOpenErrands(radiusKm = 15, limit = 30): Promise<OpenErrand[]> {
  const { data, error } = await supabase.rpc('open_errands', { p_radius_km: radiusKm, p_limit: limit });
  if (error) { console.error('open_errands failed:', error.message); return []; }
  return (data ?? []) as OpenErrand[];
}

export async function fetchRunnerTier(runnerId: string): Promise<RunnerTier | null> {
  const { data, error } = await supabase.rpc('runner_tier', { p_runner_id: runnerId });
  if (error) { console.error('runner_tier failed:', error.message); return null; }
  return ((data ?? [])[0] ?? null) as RunnerTier | null;
}

export async function fetchBids(errandId: string): Promise<FeeBid[]> {
  const { data, error } = await supabase
    .from('errand_fee_offers').select('*').eq('errand_id', errandId)
    .order('created_at', { ascending: false });
  if (error) { console.error('Failed to load offers:', error.message); return []; }
  return (data ?? []) as FeeBid[];
}

export async function fetchErrandEvents(errandId: string): Promise<ErrandEvent[]> {
  const { data, error } = await supabase
    .from('errand_events').select('*').eq('errand_id', errandId).order('created_at');
  if (error) { console.error('Failed to load the trail:', error.message); return []; }
  return (data ?? []) as ErrandEvent[];
}

/** The Saathi provider row this user owns, if any — the "am I a runner" question. */
export async function fetchMyRunnerId(): Promise<string | null> {
  const { data, error } = await supabase.rpc('my_runner_id');
  if (error) { console.error('my_runner_id failed:', error.message); return null; }
  return (data ?? null) as string | null;
}

/* ── writes: every one an RPC ──────────────────────────────────────────────── */

type Rpc = { error: string | null };
const call = async (fn: string, args: Record<string, unknown>): Promise<Rpc & { data?: unknown }> => {
  const { data, error } = await supabase.rpc(fn, args);
  // The RPCs raise sentences meant for a person ("above your New limit of ₹300"), so the message
  // is surfaced as-is rather than replaced with a generic failure.
  return { error: error ? error.message : null, data };
};

export type PostErrandInput = {
  title: string; description: string; errandFee: number; goodsEstimate: number;
  pickupAddress?: string | null; pickupPincode?: string | null;
  pickupLat?: number | null; pickupLng?: number | null;
  dropAddress?: string | null; dropPincode?: string | null;
  dropLat?: number | null; dropLng?: number | null;
  neededBy?: string | null;
  prepaidGoods?: boolean;
};

export async function postErrand(input: PostErrandInput) {
  return call('post_errand', {
    p_title: input.title, p_description: input.description,
    p_errand_fee: input.errandFee, p_goods_estimate: input.goodsEstimate,
    p_pickup_address: input.pickupAddress ?? null, p_pickup_pincode: input.pickupPincode ?? null,
    p_pickup_lat: input.pickupLat ?? null, p_pickup_lng: input.pickupLng ?? null,
    p_drop_address: input.dropAddress ?? null, p_drop_pincode: input.dropPincode ?? null,
    p_drop_lat: input.dropLat ?? null, p_drop_lng: input.dropLng ?? null,
    p_needed_by: input.neededBy ?? null, p_prepaid_goods: input.prepaidGoods ?? false,
  });
}

/* What this errand is probably worth.
 *
 * A bare number with a ₹60 default taught first-time customers nothing, and the data has a ₹5 fee
 * against ₹200 of shopping — an errand no runner will ever take. When nothing happens the
 * conclusion drawn is "there are no runners here", not "my price was wrong", and that
 * misattribution costs a customer permanently.
 *
 * 🔴 `basis` MATTERS AND MUST REACH THE COPY. 'observed' means the range came from fees runners
 * near them actually took; 'guide' means it is a starting point we made up because there is not
 * enough local history yet. Presenting the second as the first is how a marketplace teaches people
 * to distrust its numbers. See 20260923120000.
 */
export type FeeSuggestion = {
  suggested_min: number;
  suggested_max: number;
  basis: 'observed' | 'guide';
  sample_n: number;
  typical_accepted: number | null;
  unfilled_below: number | null;
};

export async function suggestErrandFee(args: {
  pincode?: string | null; neededBy?: string | null; goods?: number; prepaid?: boolean;
}): Promise<FeeSuggestion | null> {
  const { data, error } = await supabase.rpc('suggest_errand_fee', {
    p_pincode: args.pincode ?? null,
    p_needed_by: args.neededBy ?? null,
    p_goods: args.goods ?? 0,
    p_prepaid: args.prepaid ?? false,
  });
  if (error) { console.error('suggest_errand_fee failed:', error.message); return null; }
  return (data?.[0] as FeeSuggestion) ?? null;
}

/* The deadline choices, as offers rather than a datetime picker.
 *
 * A picker asks someone to think in wall-clock time about a job they think about in "now-ish" —
 * and on a phone it is four taps. These are one tap each and cover what an errand actually needs;
 * `null` is a real answer, not a skipped field, so it says "no rush" out loud rather than leaving
 * the runner to guess from silence. */
export const URGENCY_CHOICES: { key: string; label: string; hint: string; at: () => string | null }[] = [
  { key: 'hour',  label: 'Within the hour', hint: 'Runners see this first',
    at: () => new Date(Date.now() + 60 * 60 * 1000).toISOString() },
  { key: 'three', label: 'Within 3 hours',  hint: '',
    at: () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() },
  { key: 'today', label: 'By tonight',      hint: '',
    at: () => {
      const d = new Date(); d.setHours(21, 0, 0, 0);
      // Posted after 9pm, "tonight" can only mean tomorrow.
      if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
      return d.toISOString();
    } },
  { key: 'none',  label: 'No rush',         hint: 'Open for 6 hours', at: () => null },
];

/** "in 40 min" / "by 6:30 pm" / "overdue" — a deadline is only useful as time remaining. */
export function untilDeadline(iso: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'overdue';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `in ${mins} min`;
  if (mins < 60 * 10) {
    const h = Math.floor(mins / 60), m = mins % 60;
    return m ? `in ${h}h ${m}m` : `in ${h}h`;
  }
  return `by ${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
}

export const acceptErrand = (id: string) => call('accept_errand', { p_errand_id: id });
export const counterErrandFee = (id: string, amount: number, note?: string) =>
  call('counter_errand_fee', { p_errand_id: id, p_amount: amount, p_note: note ?? null });
export const acceptErrandBid = (bidId: string) => call('accept_errand_bid', { p_bid_id: bidId });
export const startErrand = (id: string) => call('start_errand', { p_errand_id: id });
export const completeErrand = (id: string, goodsCost: number | null, receiptUrl?: string | null) =>
  call('complete_errand', { p_errand_id: id, p_final_goods_cost: goodsCost, p_receipt_url: receiptUrl ?? null });
export const settleErrand = (id: string) => call('settle_errand', { p_errand_id: id });

/* ── the bill ───────────────────────────────────────────────────────────────
 *
 * The receipt is the only evidence of what the customer's money actually bought, and
 * 20260831120000 scores its absence: a settled goods-money errand without one costs the runner 2
 * points of operational score (−0.6 blended). Until 20260904120000 there was nowhere to put the
 * file and no caller passed the argument, so every runner paid that penalty for evidence the
 * product never asked them for. These two functions are the missing half.
 *
 * The object key is `<errand_id>/<uuid>.<ext>` — the storage policies split on the first segment
 * to decide who may read it, so the errand id must lead and nothing else may.
 */
export const RECEIPT_BUCKET = 'errand-receipts';
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
const RECEIPT_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
];

export function validateReceiptFile(file: File): string | null {
  if (file.size > RECEIPT_MAX_BYTES) return 'That file is over the 10 MB limit.';
  if (file.type && !RECEIPT_MIME.includes(file.type)) {
    return 'A photo of the bill or a PDF, please — that file type is not accepted.';
  }
  return null;
}

/* Upload and return the object KEY (not a URL) — that is what errands.receipt_url stores and what
   complete_errand expects. A signed URL is minted per view and would be stale in the column. */
export async function uploadErrandReceipt(
  errandId: string, file: File,
): Promise<{ path: string } | { error: string }> {
  const invalid = validateReceiptFile(file);
  if (invalid) return { error: invalid };

  const dot = file.name.lastIndexOf('.');
  const ext = dot > -1 ? file.name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : 'jpg';
  const key = `${errandId}/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage.from(RECEIPT_BUCKET).upload(key, file, {
    contentType: file.type || undefined,
    upsert: false,
  });
  // RLS refuses anyone who is not the assigned runner of an in-flight errand; say so plainly.
  if (error) return { error: error.message };
  return { path: key };
}

// Short-lived signed URL. Both parties may sign; an outsider is refused by the storage policy.
export async function errandReceiptSignedUrl(
  path: string, expiresIn = 3600,
): Promise<string | null> {
  const { data } = await supabase.storage.from(RECEIPT_BUCKET).createSignedUrl(path, expiresIn);
  return data?.signedUrl ?? null;
}
export const cancelErrand = (id: string, reason?: string) =>
  call('cancel_errand', { p_errand_id: id, p_reason: reason ?? null });

/* ── what the runner owes Seva ──────────────────────────────────────────────
 *
 * Saathi's money never touches Seva, so the platform fee cannot be deducted at source — the
 * customer pays the runner directly and the fee is a debt afterwards. It had been accruing in
 * `errands.platform_fee` since launch with nothing reading it: no balance, no invoice, no
 * reminder, no way to record collection. See 20260920120000.
 */
export type FeeBalance = {
  outstanding: number;
  errand_count: number;
  oldest_settled_at: string | null;
  lifetime_charged: number;
  lifetime_settled: number;
  lifetime_waived: number;
};

export async function fetchMyFeeBalance(): Promise<FeeBalance | null> {
  const { data, error } = await supabase.rpc('my_fee_balance');
  if (error) { console.error('my_fee_balance failed:', error.message); return null; }
  return (data?.[0] as FeeBalance) ?? null;
}

export type FeeLedgerRow = {
  runner_id: string;
  business_name: string | null;
  upi_vpa: string | null;
  outstanding: number;
  errand_count: number;
  oldest_settled_at: string | null;
  lifetime_charged: number;
  lifetime_settled: number;
};

export async function fetchFeeLedger(): Promise<FeeLedgerRow[]> {
  const { data, error } = await supabase.rpc('admin_fee_ledger');
  if (error) { console.error('admin_fee_ledger failed:', error.message); return []; }
  return (data as FeeLedgerRow[]) ?? [];
}

/** Admin only. Covers everything outstanding for that runner — the amount is computed server-side. */
export const settleRunnerFees = (
  runnerId: string, kind: 'collected' | 'waived', reference?: string,
) => call('settle_runner_fees', {
  p_runner_id: runnerId, p_kind: kind, p_reference: reference ?? null,
});

/* Disputes. Until 20260913120000 an errand could not be disputed at all — `disputes.booking_id`
 * was NOT NULL and Saathi creates no booking — so the category with the most cash exposure and no
 * escrow was the one with no recourse.
 *
 * 🔴 AN ERRAND DISPUTE CANNOT REFUND. Seva holds none of this money. What it can do is assign
 * fault, record what happened, and feed the reputation engine. The copy must never imply
 * otherwise: the protection here is that someone who takes people's money and runs stops being
 * able to take errands.
 */
export const ERRAND_DISPUTE_REASONS: { code: string; forRole: 'customer' | 'runner' | 'both'; label: string }[] = [
  { code: 'goods_not_delivered', forRole: 'customer', label: 'They never brought what I paid for' },
  { code: 'wrong_items',         forRole: 'customer', label: 'They brought the wrong thing' },
  { code: 'overcharged_vs_bill', forRole: 'customer', label: 'They asked for more than the bill said' },
  { code: 'work_not_done',       forRole: 'customer', label: 'The errand was never done' },
  { code: 'not_reimbursed',      forRole: 'runner',   label: 'I was never paid what I spent' },
  { code: 'payment_not_received', forRole: 'runner',  label: 'They confirmed, but no money arrived' },
  { code: 'customer_behaviour',  forRole: 'runner',   label: 'How I was treated' },
  { code: 'other',               forRole: 'both',     label: 'Something else' },
];

export const raiseErrandDispute = (id: string, reason: string, description: string) =>
  call('raise_errand_dispute', {
    p_errand_id: id, p_reason: reason, p_description: description,
  });

/* Recovery. See 20260910120000 — a runner cancelling now returns the errand to the pool rather
   than killing it, and these two are the controls the copy had been promising all along. */
export const editErrandFee = (id: string, amount: number) =>
  call('edit_errand_fee', { p_errand_id: id, p_amount: amount });

export const repostErrand = (id: string, fee?: number | null) =>
  call('repost_errand', { p_errand_id: id, p_errand_fee: fee ?? null });

/* ── the settlement handshake ───────────────────────────────────────────────
 *
 * How the two of them reach and pay each other. Same shape as errandLocation(): the server
 * decides what is revealed and hands back an honest `revealed` flag, so an absent number here
 * means it genuinely was not sent — never that the browser hid it. See 20260908120000.
 */
export type ErrandContact = {
  errand_id: string;
  viewer_role: 'customer' | 'runner' | 'admin';
  revealed: boolean;
  counterparty_name: string | null;
  counterparty_phone: string | null;
  runner_upi_vpa: string | null;
  amount_due: number | null;
};

export async function fetchErrandContact(errandId: string): Promise<ErrandContact | null> {
  const { data, error } = await supabase.rpc('errand_contact', { p_errand_id: errandId });
  if (error) { console.error('errand_contact failed:', error.message); return null; }
  return (data?.[0] as ErrandContact) ?? null;
}

export type PayoutDetails = { upi_vpa: string | null; phone: string | null; is_runner: boolean };

export async function fetchMyPayoutDetails(): Promise<PayoutDetails | null> {
  const { data, error } = await supabase.rpc('my_payout_details');
  if (error) { console.error('my_payout_details failed:', error.message); return null; }
  return (data?.[0] as PayoutDetails) ?? null;
}

export const saveMyPayoutDetails = (upiVpa: string | null, phone: string | null) =>
  call('set_my_payout_details', { p_upi_vpa: upiVpa, p_phone: phone });

/* How hard we actually looked, so the page can stop asserting it.
 *
 * The errand page used to say "Runners nearby have been notified" on every posted errand,
 * unconditionally — a sentence that was false on every errand ever posted, because dispatch had
 * never reached anybody (see 20260909120000). Counts and a radius only; never who.
 */
export type DispatchSummary = {
  runners_told: number;
  waves_run: number;
  widest_radius_km: number;
  exhausted: boolean;
};

export async function fetchDispatchSummary(errandId: string): Promise<DispatchSummary | null> {
  const { data, error } = await supabase.rpc('errand_dispatch_summary', { p_errand_id: errandId });
  if (error) { console.error('errand_dispatch_summary failed:', error.message); return null; }
  return (data?.[0] as DispatchSummary) ?? null;
}

/* A UPI intent link. On a phone this opens GPay/PhonePe/Paytm with everything filled in; on a
 * desktop it does nothing, which is why the raw VPA is always shown beside it rather than behind
 * it. `tn` is the note the payee sees on their statement — the errand title, trimmed, because
 * some PSP apps silently drop a long one and then the runner cannot tell two payments apart.
 *
 * Everything is encodeURIComponent'd: an `&` in a business name would otherwise inject a
 * parameter, and `am` must be a plain decimal or the app opens with an empty amount.
 */
export function upiPayLink(
  vpa: string, payeeName: string | null, amount: number, note?: string,
): string {
  const p = new URLSearchParams({
    pa: vpa,
    pn: (payeeName ?? 'Saathi runner').slice(0, 50),
    am: Number(amount).toFixed(2),
    cu: 'INR',
  });
  if (note) p.set('tn', `Seva errand: ${note}`.slice(0, 80));
  return `upi://pay?${p.toString()}`;
}

/* Digits only, so `tel:` works on every dialler. Stored bare by set_my_payout_details; the +91 is
   added here because that is a display and dialling concern, not a storage one. */
export const telLink = (phone: string) => `tel:+91${phone.replace(/[^0-9]/g, '')}`;
export const prettyPhone = (phone: string) => {
  const d = phone.replace(/[^0-9]/g, '');
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : phone;
};

/* ── trust: the visible half ────────────────────────────────────────────────
 *
 * 🔴 NOTHING HERE CAN SEE A WEIGHT. `errand_review_dimensions.weight` has no SELECT grant, so the
 * label and the help text arrive and the arithmetic does not. That split is enforced by the
 * database, not by this module remembering to omit a field — which matters, because "explain what
 * you are judged on" and "never publish the formula" are both requirements and only one of them
 * survives if a component decides where the line is.
 */

export type ReviewDimension = {
  code: string;
  direction: 'customer_to_provider' | 'provider_to_customer';
  label: string;
  help: string;
  sort_order: number;
};

export type RunnerProfile = {
  runner_id: string;
  business_name: string | null;
  city: string | null;
  trust_score: number;
  rating: number;
  total_reviews: number;
  trust_tier: number;
  is_verified: boolean;
  tier_code: string;
  tier_label: string;
  errands_done: number;
};

export type DimensionScore = { code: string; label: string; help: string; avg_score: number; n: number };

export type ErrandReview = {
  id: string;
  errand_id: string;
  reviewer_id: string;
  direction: 'customer_to_provider' | 'provider_to_customer';
  rating: number;
  comment: string | null;
  dimensions: Record<string, number> | null;
  created_at: string;
};

/**
 * What a side is asked to rate. Ordered by the DB, not by the component.
 *
 * The direction is optional because a settled errand needs BOTH sets at once: the form asks your
 * four, and the review you are shown in return is scored on the other four. Reading them in one
 * request and indexing by code beats two round trips and a second loading state.
 */
/* The dimensions THIS errand can honestly be rated on.
 *
 * The generic fetch below returns all four for a direction, which is right for the legend on
 * /trust and wrong for a form: "Honesty with money — did they charge you what the bill said?" is
 * unanswerable on an errand where the runner handled none of the customer's money, and it used to
 * be required anyway, feeding a guess into the heaviest-weighted dimension of their score.
 *
 * The server decides, and the same predicate gates submit_errand_review — so the form cannot ask
 * for something the writer will reject, or omit something it demands. See 20260921120000.
 */
export async function fetchErrandReviewForm(errandId: string): Promise<ReviewDimension[]> {
  const { data, error } = await supabase.rpc('errand_review_form', { p_errand_id: errandId });
  if (error) { console.error('errand_review_form failed:', error.message); return []; }
  return (data as ReviewDimension[]) ?? [];
}

export async function fetchReviewDimensions(
  direction?: ReviewDimension['direction'],
): Promise<ReviewDimension[]> {
  let q = supabase
    .from('errand_review_dimensions')
    .select('code, direction, label, help, sort_order');
  if (direction) q = q.eq('direction', direction);
  const { data, error } = await q.order('sort_order');
  if (error) { console.error('review dimensions failed:', error.message); return []; }
  return (data ?? []) as ReviewDimension[];
}

/** code → label, for rendering somebody else's scores. Keyed per direction; the two sets differ. */
export const dimensionLabels = (dims: ReviewDimension[], direction: ReviewDimension['direction']) =>
  Object.fromEntries(
    dims.filter((d) => d.direction === direction).map((d) => [d.code, d.label] as const),
  ) as Record<string, string>;

/** The exact weighted composite the server computed, kept beside the rounded star. */
export const reviewComposite = (r: Pick<ErrandReview, 'dimensions' | 'rating'>) =>
  Number(r.dimensions?._composite ?? r.rating);

export type TierLevel = {
  code: string; label: string; rank: number;
  min_errands: number; min_trust: number; goods_limit: number | null;
};

/** The ladder itself. Anon-readable on purpose — /trust is read before anyone signs up. */
export async function fetchTierLadder(): Promise<TierLevel[]> {
  const { data, error } = await supabase
    .from('runner_tier_levels')
    .select('code, label, rank, min_errands, min_trust, goods_limit')
    .order('rank');
  if (error) { console.error('tier ladder failed:', error.message); return []; }
  return (data ?? []) as TierLevel[];
}

export async function fetchRunnerProfile(runnerId: string): Promise<RunnerProfile | null> {
  const { data, error } = await supabase.rpc('runner_public_profile', { p_runner_id: runnerId });
  if (error) { console.error('runner_public_profile failed:', error.message); return null; }
  return ((data ?? [])[0] ?? null) as RunnerProfile | null;
}

export async function fetchMyDimensions(): Promise<DimensionScore[]> {
  const { data, error } = await supabase.rpc('my_errand_dimensions');
  if (error) { console.error('my_errand_dimensions failed:', error.message); return []; }
  return (data ?? []) as DimensionScore[];
}

/* Reviews on one errand. RLS decides what comes back: your own always, the other side's only once
   you have written yours (or after fourteen days). So an empty counterpart here means "not
   revealed yet", never "they did not review you" — the UI has to say the former. */
export async function fetchErrandReviews(errandId: string): Promise<ErrandReview[]> {
  const { data, error } = await supabase
    .from('reviews')
    .select('id, errand_id, reviewer_id, direction, rating, comment, dimensions, created_at')
    .eq('errand_id', errandId);
  if (error) { console.error('Failed to load reviews:', error.message); return []; }
  return (data ?? []) as unknown as ErrandReview[];
}

/** The overall star is computed server-side from these; nobody types an overall score. */
export const submitErrandReview = (errandId: string, scores: Record<string, number>, comment?: string) =>
  call('submit_errand_review', { p_errand_id: errandId, p_scores: scores, p_comment: comment ?? null });

/**
 * Navigation is delegated, exactly as it is for bookings: Google Maps geocodes an Indian address
 * far better than we do (our own geocoder cannot find "Prem Auto, Kalyan"), and an in-app map
 * would be a route, an ETA and a live position — all of which are Step 15, none of which is this.
 */
export const mapsLink = (address: string | null, lat: number | null, lng: number | null) =>
  address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`
  : lat !== null && lng !== null ? `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`
  : null;

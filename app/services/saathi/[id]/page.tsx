'use client';

/* /services/saathi/[id] — one errand, from both sides.
 *
 * THE REVEAL IS READ AFTER THE SERVER CONFIRMS, NEVER WHEN THE LOCAL STATUS STRING CHANGES.
 * That distinction already cost this codebase a bug once: /bookings/[id] updated its status
 * optimistically, so the effect that re-read the address fired while the transition RPC was still
 * in flight, the server correctly answered "still requested → withheld", and the provider sat
 * looking at "unlocks once you accept" on a booking they had just accepted. Here every action
 * awaits its RPC and then re-reads BOTH the errand and the location. Slower by one round trip,
 * and right.
 *
 * THE MONEY BLOCK IS A STATEMENT, NOT A CHECKOUT. There is no Pay button on this page and there
 * must never be one: Seva does not hold errand money. What the page owes the customer is the
 * arithmetic — what the goods cost, what the fee is, what the total to send by UPI is — and a
 * confirm button that means "I have paid them", not "charge me".
 */

import { useState, useEffect, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Footprints, MapPin, Loader2, ShieldCheck, Navigation, CheckCircle2, XCircle, Wallet,
  Clock, ArrowLeft, Lock, Receipt, Star, BadgeCheck, EyeOff, HelpCircle, Phone, Copy, Check,
  TrendingUp, RotateCcw, ShieldAlert, Store,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { ErrandReview } from '@/components/errand-review';
import {
  fetchErrand, fetchErrandLocation, fetchBids, fetchErrandEvents, fetchMyRunnerId,
  fetchErrandReviews, fetchReviewDimensions, fetchRunnerProfile, fetchErrandContact,
  fetchDispatchSummary,
  acceptErrandBid, startErrand, completeErrand, settleErrand, cancelErrand,
  editErrandFee, repostErrand, raiseErrandDispute, ERRAND_DISPUTE_REASONS,
  uploadErrandReceipt, errandReceiptSignedUrl, validateReceiptFile,
  ERRAND_STATUS, rupees, mapsLink, tierStyle, dimensionLabels, reviewComposite,
  upiPayLink, telLink, prettyPhone, untilDeadline,
  type ErrandRow, type ErrandLocation, type FeeBid, type ErrandEvent, type ErrandContact,
  type DispatchSummary,
  type ErrandReview as ErrandReviewRow, type ReviewDimension, type RunnerProfile,
} from '@/lib/errands';

export default function ErrandPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [errand, setErrand] = useState<ErrandRow | null>(null);
  const [location, setLocation] = useState<ErrandLocation | null>(null);
  const [bids, setBids] = useState<FeeBid[]>([]);
  const [events, setEvents] = useState<ErrandEvent[]>([]);
  const [myRunnerId, setMyRunnerId] = useState<string | null>(null);
  const [reviews, setReviews] = useState<ErrandReviewRow[]>([]);
  const [dims, setDims] = useState<ReviewDimension[]>([]);
  const [runner, setRunner] = useState<RunnerProfile | null>(null);
  /* How to reach and pay the other person. Revealed by the server for the life of the errand only
     — see 20260908120000. Refreshed alongside the errand because the window opens on acceptance
     and closes on settlement, both of which are status changes. */
  const [contact, setContact] = useState<ErrandContact | null>(null);
  const [copied, setCopied] = useState(false);
  /* How many runners were actually told. The page used to assert this rather than know it. */
  const [dispatch, setDispatch] = useState<DispatchSummary | null>(null);
  /* Cancelling now asks why. cancel_errand always accepted a reason and the UI never sent one, so
     every cancellation on record is reasonless — nothing for the ops score to weigh and nothing
     for an admin to read. It stays optional: a required box just collects "asdf". */
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [raising, setRaising] = useState(false);
  const [newFee, setNewFee] = useState('');
  /* Raising a dispute. Deliberately not a one-tap button: it opens a case a person has to read,
     and the description is required server-side because "somebody has to read this and decide". */
  const [disputing, setDisputing] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeText, setDisputeText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* The completion form. This used to be a window.prompt(), which could not carry a file and
     froze any automation that touched it — a tab-modal dialog blocks the page outright. */
  const [completing, setCompleting] = useState(false);
  const [finalCost, setFinalCost] = useState('');
  const [receipt, setReceipt] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [billUrl, setBillUrl] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [e, loc, b, ev, rv, ct, ds] = await Promise.all([
      fetchErrand(id), fetchErrandLocation(id), fetchBids(id), fetchErrandEvents(id),
      fetchErrandReviews(id), fetchErrandContact(id), fetchDispatchSummary(id),
    ]);
    setErrand(e); setLocation(loc); setBids(b); setEvents(ev); setReviews(rv); setContact(ct);
    setDispatch(ds);
  }, [id]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) { router.replace(`/auth/signin?next=/services/saathi/${id}`); return; }
    (async () => {
      // Both directions at once: the form needs mine, and the review I am shown is scored on theirs.
      const [rid, d] = await Promise.all([fetchMyRunnerId(), fetchReviewDimensions()]);
      setMyRunnerId(rid); setDims(d);
      await refresh();
      setLoading(false);
    })();
  }, [authLoading, user, router, id, refresh]);

  /* Who took it. Loaded off errand.runner_id rather than inside refresh() so it is not re-fetched
     on every status change — the runner does not change once assigned. */
  useEffect(() => {
    if (!errand?.runner_id) { setRunner(null); return; }
    fetchRunnerProfile(errand.runner_id).then(setRunner);
  }, [errand?.runner_id]);

  /* The bill, signed for whoever is looking. Minted here rather than inside the click handler:
     after an await the browser no longer counts it as a user gesture and blocks the popup. The
     storage policy decides whether a URL comes back at all — an outsider gets null. */
  useEffect(() => {
    if (!errand?.receipt_url) { setBillUrl(null); return; }
    errandReceiptSignedUrl(errand.receipt_url).then(setBillUrl);
  }, [errand?.receipt_url]);

  // Live: a counter-offer arriving, or the other side moving the errand on.
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`saathi-errand-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'errands', filter: `id=eq.${id}` }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'errand_fee_offers', filter: `errand_id=eq.${id}` }, refresh)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [id, user, refresh]);

  /* One place where an action is run. The refresh is INSIDE, after the await, so the address is
     re-read against what the server actually did — see the file header. */
  const act = async (fn: () => Promise<{ error: string | null }>) => {
    setBusy(true); setError(null);
    const { error: err } = await fn();
    if (err) setError(err);
    await refresh();
    setBusy(false);
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-[#FF9933] animate-spin" />
      </div>
    );
  }

  if (!errand) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20">
        <div className="max-w-2xl mx-auto px-4 py-20 text-center">
          <p className="text-gray-400 mb-4">That errand isn&apos;t yours, or no longer exists.</p>
          <Link href="/services/saathi" className="text-sm font-medium text-[#FF9933] hover:text-[#e8872e]">
            Back to Saathi
          </Link>
        </div>
      </div>
    );
  }

  const isCustomer = errand.customer_id === user?.id;
  const isRunner = !!myRunnerId && errand.runner_id === myRunnerId;
  const s = ERRAND_STATUS[errand.status];
  const goods = errand.final_goods_cost ?? errand.goods_estimate ?? 0;
  /* 🔴 A PREPAID ERRAND'S GOODS ARE NOT OWED TO THE RUNNER. The customer paid the shop directly,
     so folding the shopping into "to pay by UPI" would have them pay for it a second time — on a
     ₹6,000 grocery run, twice. The fee is the whole of what changes hands between these two.
     errand_contact.amount_due does the same arithmetic server-side; the two must agree. */
  const total = errand.prepaid_goods
    ? Number(errand.errand_fee)
    : Number(goods) + Number(errand.errand_fee);
  const pendingBids = bids.filter((b) => b.status === 'pending');

  /* Finish: upload the bill FIRST, then record the cost. In that order on purpose — if the upload
     fails the errand stays in flight and can be retried, whereas completing first would close the
     window the storage policy allows writes in and strand the receipt forever. */
  const submitCompletion = async () => {
    const n = Number(finalCost);
    if (!Number.isFinite(n) || n < 0) { setError('That is not an amount.'); return; }
    setError(null);
    let path: string | null = null;
    if (receipt) {
      setUploading(true);
      const up = await uploadErrandReceipt(errand.id, receipt);
      setUploading(false);
      if ('error' in up) { setError(up.error); return; }
      path = up.path;
    }
    setCompleting(false);
    await act(() => completeErrand(errand.id, n, path));
  };
  const nav = location?.revealed
    ? mapsLink(location.pickup_address, location.pickup_lat, location.pickup_lng) : null;

  /* Reviews. RLS already decided what came back — mine always, theirs only once I have written
     mine — so an absent counterpart here means "not revealed yet", never "they did not rate you".
     The copy below has to say the first thing, because saying the second would be a lie that
     makes people chase a review that already exists. */
  const myDirection: ReviewDimension['direction'] | null =
    isCustomer ? 'customer_to_provider' : isRunner ? 'provider_to_customer' : null;
  const myReview = reviews.find((r) => r.reviewer_id === user?.id) ?? null;
  const theirReview = reviews.find((r) => r.reviewer_id !== user?.id) ?? null;
  const rt = tierStyle(runner?.tier_code);

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <Link href={isRunner ? '/services/saathi/runner' : '/services/saathi'}
          className="inline-flex items-center gap-2 text-sm text-gray-400 hover:text-white transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>

        <header className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <Footprints className="w-4 h-4 text-teal-400" />
                <span className="text-xs font-semibold uppercase tracking-wide text-teal-400">Saathi errand</span>
              </div>
              <h1 className="text-2xl font-black text-white">{errand.title}</h1>
              <p className="text-gray-400 mt-2">{errand.description}</p>
            </div>
            <div className="text-right">
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${s.bg} ${s.text} whitespace-nowrap`}>
                {s.label}
              </span>
              <p className="text-xs text-gray-500 mt-2 max-w-[12rem]">{s.hint}</p>
            </div>
          </div>
          {/* The deadline, stated once and prominently. It drives the runner feed's order and the
              errand's expiry, so hiding it here would leave the two sides reading different jobs. */}
          {errand.needed_by && !['settled', 'cancelled', 'expired'].includes(errand.status) && (
            <p className={`text-sm mt-3 inline-flex items-center gap-1.5 font-medium ${
              untilDeadline(errand.needed_by) === 'overdue' ? 'text-red-300' : 'text-[#FF9933]'
            }`}>
              <Clock className="w-4 h-4" />
              {untilDeadline(errand.needed_by) === 'overdue'
                ? 'Past the time it was needed'
                : `Needed ${untilDeadline(errand.needed_by)}`}
            </p>
          )}
          <p className="text-xs text-gray-500 mt-4">
            {isCustomer ? 'You posted this.' : isRunner ? 'You are running this.' : 'You are viewing this as an admin.'}
          </p>
        </header>

        {error && (
          <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">{error}</p>
        )}

        {/* ── who took it ───────────────────────────────────────────────────
            The customer's half of "common knowledge": the tier, the star, how many errands are
            behind it. Not the formula — what it takes to climb is on /trust, what each answer is
            worth is nowhere, by design. */}
        {runner && !isRunner && (
          <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            <h2 className="font-semibold text-white mb-4">Your runner</h2>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-white font-semibold">{runner.business_name ?? 'A Saathi runner'}</p>
                  {runner.is_verified && (
                    <span className="inline-flex items-center gap-1 text-xs text-teal-300">
                      <BadgeCheck className="w-3.5 h-3.5" /> ID verified
                    </span>
                  )}
                </div>
                <span className={`inline-block mt-2 text-xs font-bold uppercase tracking-wide px-2.5 py-1 rounded-full ring-1 ${rt.bg} ${rt.text} ${rt.ring}`}>
                  {runner.tier_label} runner
                </span>
                {runner.city && <p className="text-xs text-gray-500 mt-2">{runner.city}</p>}
              </div>
              {/* 🔴 THE TRUST SCORE LEADS, not the star average, and the difference is not
                  cosmetic. The ladder on /trust states its floors in trust-score terms ("Silver:
                  score at least 3.8"), so showing a 4.4★ review average beside a "New" badge
                  reads as a contradiction — the two numbers are different things and only one of
                  them is what the tier was measured against. The star stays, because how many
                  people said so is real evidence; it just stops being the headline. */}
              <div className="flex items-center gap-5 text-right">
                <div>
                  <p className="text-xl font-black text-white">
                    {Number(runner.trust_score) > 0 ? Number(runner.trust_score).toFixed(2) : '—'}
                  </p>
                  <p className="text-xs text-gray-500">trust score</p>
                </div>
                <div>
                  <p className="text-xl font-black text-white inline-flex items-center gap-1.5">
                    <Star className="w-4 h-4 text-[#FF9933] fill-[#FF9933]" />
                    {Number(runner.rating) > 0 ? Number(runner.rating).toFixed(1) : '—'}
                  </p>
                  <p className="text-xs text-gray-500">
                    {runner.total_reviews} review{runner.total_reviews === 1 ? '' : 's'}
                  </p>
                </div>
                <div>
                  <p className="text-xl font-black text-white">{runner.errands_done}</p>
                  <p className="text-xs text-gray-500">errands settled</p>
                </div>
              </div>
            </div>
            <Link href="/trust" className="mt-4 inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors">
              <HelpCircle className="w-3.5 h-3.5" /> How trust works on Seva
            </Link>
          </section>
        )}

        {/* ── the address, and its honest state ─────────────────────────────── */}
        <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#FF9933]" /> Where
          </h2>
          {location?.revealed ? (
            <div className="space-y-4">
              <div>
                <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">
                  {location.drop_address ? 'First stop' : 'Address'}
                </p>
                <p className="text-white">{location.pickup_address}</p>
                {location.pickup_pincode && <p className="text-sm text-gray-500">{location.pickup_pincode}</p>}
              </div>
              {location.drop_address && (
                <div>
                  <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">Then</p>
                  <p className="text-white">{location.drop_address}</p>
                  {location.drop_pincode && <p className="text-sm text-gray-500">{location.drop_pincode}</p>}
                </div>
              )}
              {nav && (
                <a href={nav} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-white hover:border-[#FF9933]/50 transition-colors">
                  <Navigation className="w-4 h-4 text-[#FF9933]" /> Open in Google Maps
                </a>
              )}
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-xl bg-[#0f0f0f] border border-[#242424] px-4 py-4">
              <Lock className="w-4 h-4 text-gray-500 mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm text-gray-300">
                  {errand.pickup_pincode ? `Somewhere in ${errand.pickup_pincode}` : 'Near the pinned location'}
                  {errand.drop_pincode ? ` → ${errand.drop_pincode}` : ''}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {['cancelled', 'expired'].includes(errand.status)
                    ? 'This errand is closed, so the address is no longer shared.'
                    : 'The full address goes to the runner who takes it — nobody else.'}
                </p>
              </div>
            </div>
          )}
        </section>

        {/* ── the money, stated ─────────────────────────────────────────────── */}
        <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <h2 className="font-semibold text-white mb-1 flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#FF9933]" /> The money
          </h2>
          <p className="text-xs text-gray-500 mb-4">
            Paid directly between the two of you by UPI. Seva doesn&apos;t hold or route it.
          </p>
          <dl className="space-y-2.5 text-sm">
            {/* 🔴 A PREPAID ERRAND'S GOODS ARE NOT PART OF THE TOTAL TO SEND. The customer pays
                the shop directly, so adding the shopping to what they owe the runner would have
                them paying for it twice. The figure still shows, because the runner needs to know
                what to expect at the till — it just is not money that changes hands here. */}
            <div className="flex items-center justify-between">
              <dt className="text-gray-400">
                {errand.prepaid_goods
                  ? 'Shopping, paid by you at the shop'
                  : errand.final_goods_cost !== null ? 'What the runner spent' : 'Estimated to spend'}
              </dt>
              <dd className={errand.prepaid_goods ? 'text-gray-400 font-medium' : 'text-white font-medium'}>
                {Number(goods) > 0 ? rupees(goods) : 'nothing'}
              </dd>
            </div>
            {errand.prepaid_goods && (
              <p className="text-xs text-teal-300 flex items-start gap-1.5 pt-0.5">
                <Store className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                Not included below — you settle that with the shop, not with your runner.
              </p>
            )}
            <div className="flex items-center justify-between">
              <dt className="text-gray-400">Errand fee</dt>
              <dd className="text-white font-medium">{rupees(errand.errand_fee)}</dd>
            </div>
            <div className="flex items-center justify-between pt-2.5 border-t border-[#2a2a2a]">
              <dt className="text-white font-semibold">
                {errand.status === 'settled' ? 'Paid by UPI' : 'To pay by UPI'}
              </dt>
              <dd className="text-white font-black text-lg">{rupees(total)}</dd>
            </div>
            {errand.platform_fee !== null && (
              <div className="flex items-center justify-between pt-2.5 border-t border-[#2a2a2a] text-xs">
                <dt className="text-gray-500">
                  Seva&apos;s fee, charged to the runner on the errand fee only
                </dt>
                <dd className="text-gray-400">{rupees(errand.platform_fee)}</dd>
              </div>
            )}
          </dl>
          {errand.receipt_url && (
            <p className="mt-4 text-xs text-gray-500 flex items-center gap-1.5 flex-wrap">
              <Receipt className="w-3.5 h-3.5" /> The runner attached a bill.
              {billUrl && (
                <a href={billUrl} target="_blank" rel="noopener noreferrer"
                  className="font-medium text-[#FF9933] hover:text-[#e8872e]">
                  View it
                </a>
              )}
            </p>
          )}
        </section>

        {/* ── reaching and paying each other ─────────────────────────────────
            The half of "pay them directly by UPI" that was missing: an address to send it to.
            Sits immediately under the arithmetic, because the two are one thought — here is what
            you owe, here is where it goes.

            🔴 STILL NOT A CHECKOUT. The link is a upi:// intent handed to the customer's own PSP
            app; Seva neither routes nor confirms the money, and settle_errand remains the
            customer's word that it arrived. Adding a webhook here would be a tax posture change.

            Rendered off contact.revealed, never off the status string — the server decides, and it
            closes this window at settlement while the address stays readable. */}
        {contact?.revealed && (
          <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            <h2 className="font-semibold text-white mb-1 flex items-center gap-2">
              <Phone className="w-4 h-4 text-[#FF9933]" />
              {isRunner ? 'Your customer' : 'Paying your runner'}
            </h2>
            <p className="text-xs text-gray-500 mb-4">
              {isRunner
                ? 'Call them if something changes — a shop shut, a price different from the estimate.'
                : 'Send it straight to them. Seva never sees this payment.'}
            </p>

            {/* The customer's half: an amount, a destination, and one tap. */}
            {!isRunner && contact.runner_upi_vpa && (
              <div className="rounded-xl bg-[#0f0f0f] border border-[#242424] p-4 mb-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                  <span className="text-xs uppercase tracking-wide text-gray-500">Their UPI ID</span>
                  <span className="text-lg font-black text-white">
                    {rupees(contact.amount_due ?? total)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-0 truncate rounded-lg bg-[#161616] border border-[#2a2a2a] px-3 py-2 text-sm text-white font-mono">
                    {contact.runner_upi_vpa}
                  </code>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(contact.runner_upi_vpa ?? '')
                        .then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })
                        .catch(() => setError('Could not copy — select the ID and copy it by hand.'));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium border border-[#2a2a2a] text-gray-300 hover:text-white hover:border-[#3a3a3a] transition-colors"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                {/* An intent link, so on a phone this is one tap into GPay/PhonePe/Paytm with the
                    amount and the note already filled. On a desktop nothing happens, which is
                    exactly why the ID above is shown plainly rather than hidden behind this. */}
                <a
                  href={upiPayLink(
                    contact.runner_upi_vpa,
                    contact.counterparty_name,
                    Number(contact.amount_due ?? total),
                    errand.title,
                  )}
                  className="mt-3 inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold"
                >
                  <Wallet className="w-4 h-4" /> Pay {rupees(contact.amount_due ?? total)} by UPI
                </a>
                <p className="text-xs text-gray-500 mt-2.5">
                  Opens your UPI app on a phone. On a computer, copy the ID above instead. Come
                  back and confirm once it has gone through.
                </p>
              </div>
            )}

            {/* Both halves: a number to call. There is no chat on an errand, and this is why. */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-white truncate">
                  {contact.counterparty_name ?? (isRunner ? 'Your customer' : 'Your runner')}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {contact.counterparty_phone
                    ? prettyPhone(contact.counterparty_phone)
                    : 'No number on file for them.'}
                </p>
              </div>
              {contact.counterparty_phone && (
                <a
                  href={telLink(contact.counterparty_phone)}
                  className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-white hover:border-[#FF9933]/50 transition-colors"
                >
                  <Phone className="w-4 h-4 text-[#FF9933]" /> Call
                </a>
              )}
            </div>

            <p className="text-xs text-gray-500 mt-4 flex items-start gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
              Shared with you only for this errand, and only until it is settled.
            </p>
          </section>
        )}

        {/* ── counter-offers, for the customer to choose between ─────────────── */}
        {isCustomer && errand.status === 'posted' && pendingBids.length > 0 && (
          <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            <h2 className="font-semibold text-white mb-1">
              {pendingBids.length} runner{pendingBids.length === 1 ? '' : 's'} asked for a different fee
            </h2>
            <p className="text-xs text-gray-500 mb-4">
              Accepting one sets the fee and gives that runner the errand. The others are declined.
            </p>
            <div className="space-y-3">
              {pendingBids.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#0f0f0f] border border-[#242424] px-4 py-3">
                  <div>
                    <p className="text-white font-semibold">{rupees(b.amount)}</p>
                    {b.note && <p className="text-xs text-gray-400 mt-0.5">“{b.note}”</p>}
                  </div>
                  <button
                    onClick={() => act(() => acceptErrandBid(b.id))} disabled={busy}
                    className="rounded-xl px-4 py-2 text-sm font-semibold saffron-btn disabled:opacity-60"
                  >
                    Accept {rupees(b.amount)}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ── what each side can do next ────────────────────────────────────── */}
        <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <h2 className="font-semibold text-white mb-4">What happens next</h2>
          <div className="flex flex-wrap gap-3">
            {isRunner && errand.status === 'accepted' && (
              <button onClick={() => act(() => startErrand(errand.id))} disabled={busy}
                className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Footprints className="w-4 h-4" />} I&apos;m on it
              </button>
            )}

            {isRunner && ['accepted', 'in_progress'].includes(errand.status) && !completing && (
              <button
                onClick={() => {
                  setFinalCost(String(errand.goods_estimate ?? 0));
                  setReceipt(null);
                  setCompleting(true);
                }}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-white hover:border-emerald-500/50 transition-colors disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-400" /> Done — record the bill
              </button>
            )}

            {isCustomer && errand.status === 'completed' && (
              <button onClick={() => act(() => settleErrand(errand.id))} disabled={busy}
                className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                I&apos;ve paid {rupees(total)} — confirm
              </button>
            )}

            {/* Raising the fee — the thing the unfilled-errand copy has always advised and the
                product never allowed. Customer only, and only while nobody has taken it. */}
            {isCustomer && errand.status === 'posted' && !raising && (
              <button
                onClick={() => {
                  setNewFee(String(Math.round(Number(errand.errand_fee) * 1.5)));
                  setRaising(true);
                }}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-white hover:border-[#FF9933]/50 transition-colors disabled:opacity-60"
              >
                <TrendingUp className="w-4 h-4 text-[#FF9933]" /> Raise the fee
              </button>
            )}

            {/* The errand is over and the customer still wants it done. A new row, not a
                resurrected one — see repost_errand. */}
            {isCustomer && ['cancelled', 'expired'].includes(errand.status) && (
              <button
                onClick={async () => {
                  setBusy(true); setError(null);
                  const { error: err, data } = await repostErrand(errand.id);
                  setBusy(false);
                  if (err) { setError(err); return; }
                  if (typeof data === 'string') router.push(`/services/saathi/${data}`);
                }}
                disabled={busy}
                className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                Post it again
              </button>
            )}

            {(isCustomer || isRunner) && ['posted', 'accepted', 'in_progress'].includes(errand.status) && !cancelling && (
              <button onClick={() => { setCancelReason(''); setCancelling(true); }} disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-gray-400 hover:text-red-300 hover:border-red-500/40 transition-colors disabled:opacity-60">
                <XCircle className="w-4 h-4" /> Cancel
              </button>
            )}
          </div>

          {/* ── something went wrong ─────────────────────────────────────────
              The last recourse that did not exist. Offered from acceptance onward, and for
              fourteen days after settlement — because settlement here is only the customer's WORD
              that they sent money by UPI, not a payment Seva observed, so "they confirmed and
              never paid me" is a real thing a runner must be able to raise after the fact. */}
          {(isCustomer || isRunner)
            && ['accepted', 'in_progress', 'completed', 'settled'].includes(errand.status)
            && !disputing && (
            <button
              onClick={() => { setDisputeReason(''); setDisputeText(''); setDisputing(true); }}
              disabled={busy}
              className="mt-4 inline-flex items-center gap-2 text-sm font-medium text-gray-500 hover:text-red-300 transition-colors disabled:opacity-60"
            >
              <ShieldAlert className="w-4 h-4" /> Something went wrong
            </button>
          )}

          {disputing && (
            <div className="mt-4 rounded-xl border border-red-500/20 bg-red-500/[0.04] p-4 space-y-3">
              <p className="text-sm font-medium text-white">What happened?</p>
              <div className="grid gap-2">
                {ERRAND_DISPUTE_REASONS
                  .filter((r) => r.forRole === 'both' || r.forRole === (isRunner ? 'runner' : 'customer'))
                  .map((r) => (
                    <label key={r.code} className="flex items-start gap-2.5 text-sm text-gray-300 cursor-pointer">
                      <input
                        type="radio" name="dispute-reason" value={r.code}
                        checked={disputeReason === r.code}
                        onChange={() => setDisputeReason(r.code)}
                        className="mt-1 accent-[#FF9933]"
                      />
                      {r.label}
                    </label>
                  ))}
              </div>
              <label htmlFor="dispute-text" className="block text-sm font-medium text-white pt-1">
                Tell us the whole thing
              </label>
              <textarea
                id="dispute-text" value={disputeText} rows={3} maxLength={1000}
                onChange={(e) => setDisputeText(e.target.value)}
                placeholder="What you expected, what actually happened, and what you have already tried."
                className="w-full rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] px-4 py-2.5 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933] resize-none"
              />
              {/* 🔴 Never imply a refund. Seva holds none of this money and cannot return it. */}
              <p className="text-xs text-gray-500 flex items-start gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-red-300" />
                A person reads every one of these. Because you paid each other directly, Seva
                cannot reverse the payment — what we can do is decide what happened and act on the
                account at fault, which is what keeps this working for everyone else.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={async () => {
                    if (!disputeReason) { setError('Pick what went wrong.'); return; }
                    if (disputeText.trim().length < 10) { setError('A sentence or two, so it can be judged.'); return; }
                    setDisputing(false);
                    await act(() => raiseErrandDispute(errand.id, disputeReason, disputeText.trim()));
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-red-500/40 text-red-300 hover:bg-red-500/10 transition-colors disabled:opacity-60"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldAlert className="w-4 h-4" />}
                  Open a case
                </button>
                <button onClick={() => { setDisputing(false); setError(null); }} disabled={busy}
                  className="rounded-xl px-4 py-2.5 text-sm font-medium text-gray-400 hover:text-white transition-colors disabled:opacity-60">
                  Never mind
                </button>
              </div>
            </div>
          )}

          {/* Raising the fee, inline. Up only — a fee a runner already weighed and declined should
              not shrink under them; edit_errand_fee refuses it server-side too. */}
          {isCustomer && raising && (
            <div className="mt-4 rounded-xl border border-[#2a2a2a] bg-[#111111] p-4 space-y-3">
              <label htmlFor="new-fee" className="block text-sm font-medium text-white">
                What will you offer instead?
              </label>
              <div className="relative max-w-xs">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">₹</span>
                <input
                  id="new-fee" type="number" min="1" step="1" value={newFee} autoFocus
                  onChange={(e) => setNewFee(e.target.value)}
                  className="w-full rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] pl-7 pr-3 py-2.5 text-white text-sm focus:outline-none focus:border-[#FF9933]"
                />
              </div>
              <p className="text-xs text-gray-500">
                Currently {rupees(errand.errand_fee)}. Every runner in range hears the new number,
                including the ones who already passed on it. It can only go up — to offer less,
                cancel this errand and post it again.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={async () => {
                    const n = Number(newFee);
                    if (!Number.isFinite(n) || n <= 0) { setError('That is not an amount.'); return; }
                    setRaising(false);
                    await act(() => editErrandFee(errand.id, n));
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <TrendingUp className="w-4 h-4" />}
                  Offer {rupees(Number(newFee) || 0)}
                </button>
                <button onClick={() => { setRaising(false); setError(null); }} disabled={busy}
                  className="rounded-xl px-4 py-2.5 text-sm font-medium text-gray-400 hover:text-white transition-colors disabled:opacity-60">
                  Keep it at {rupees(errand.errand_fee)}
                </button>
              </div>
            </div>
          )}

          {/* Cancelling. The two sides mean different things by it, and the copy says so: a runner
              hands the errand back, a customer calls it off. */}
          {cancelling && (
            <div className="mt-4 rounded-xl border border-red-500/20 bg-red-500/[0.04] p-4 space-y-3">
              <p className="text-sm font-medium text-white">
                {isRunner ? 'Hand this errand back?' : 'Call this errand off?'}
              </p>
              <p className="text-xs text-gray-400">
                {isRunner
                  ? 'It goes back to other runners straight away, and you will not be able to take it again. Telling your customer why costs you nothing and saves them guessing.'
                  : errand.runner_id
                    ? 'Your runner is already on it, so let them know why.'
                    : 'It stops looking for a runner. You can post it again later.'}
              </p>
              <label htmlFor="cancel-reason" className="sr-only">Why?</label>
              <input
                id="cancel-reason" value={cancelReason} autoFocus maxLength={140}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={isRunner ? 'My bike broke down' : 'I no longer need this'}
                className="w-full rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] px-4 py-2.5 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]"
              />
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={async () => {
                    setCancelling(false);
                    await act(() => cancelErrand(errand.id, cancelReason.trim() || undefined));
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold border border-red-500/40 text-red-300 hover:bg-red-500/10 transition-colors disabled:opacity-60"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                  {isRunner ? 'Hand it back' : 'Cancel the errand'}
                </button>
                <button onClick={() => { setCancelling(false); setError(null); }} disabled={busy}
                  className="rounded-xl px-4 py-2.5 text-sm font-medium text-gray-400 hover:text-white transition-colors disabled:opacity-60">
                  Never mind
                </button>
              </div>
            </div>
          )}

          {/* The bill. An inline form, not a dialog: it has to carry a FILE, and a window.prompt()
              cannot — which is how receipt_url came to be scored but never writable. */}
          {isRunner && completing && (
            <div className="mt-4 rounded-xl border border-[#2a2a2a] bg-[#111111] p-4 space-y-4">
              <div>
                <label htmlFor="final-cost" className="block text-sm font-medium text-white mb-1.5">
                  What did the goods actually cost?
                </label>
                <div className="relative max-w-xs">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">₹</span>
                  <input
                    id="final-cost" type="number" min="0" step="0.01" value={finalCost}
                    onChange={(e) => setFinalCost(e.target.value)}
                    className="w-full rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] pl-7 pr-3 py-2.5 text-white text-sm focus:outline-none focus:border-[#FF9933]"
                  />
                </div>
                <p className="mt-1.5 text-xs text-gray-500">Enter 0 if there was nothing to buy.</p>
              </div>

              <div>
                {/* 🔴 PROOF, NOT A BILL. This asked only for a receipt and, when there were no
                    goods, said none was needed and none was expected — correct about a BILL and
                    wrong about the JOB. Queue for me, drop these keys, collect this parcel are
                    the majority of errands and the whole goods-free segment opened to new runners,
                    and every one of them used to end on nobody's word but the runner's. Since
                    errands became disputable (20260913120000) this attachment is the ONLY artefact
                    a case can turn on: errand disputes cannot carry evidence files, because
                    evidence storage is keyed on a booking an errand does not have. */}
                <label htmlFor="receipt-file" className="block text-sm font-medium text-white mb-1.5">
                  {Number(finalCost) > 0 ? 'A photo of the bill' : 'A photo showing it is done'}
                </label>
                <input
                  id="receipt-file" type="file" accept="image/*,application/pdf"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    const bad = f ? validateReceiptFile(f) : null;
                    if (bad) { setError(bad); setReceipt(null); return; }
                    setError(null); setReceipt(f);
                  }}
                  className="block w-full text-sm text-gray-400 file:mr-3 file:rounded-lg file:border-0 file:bg-[#2a2a2a] file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-[#333333]"
                />
                <p className="mt-1.5 text-xs text-gray-500 flex items-start gap-1.5">
                  <Receipt className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
                  {Number(finalCost) > 0
                    ? 'Your customer sees this bill. Finishing a shopping errand without one lowers your trust score — it is the only proof of what their money bought.'
                    : 'The parcel at their door, the stamped slip, the token, the receipt from the counter — whatever shows you did it. Your customer sees it, and if they ever say it was not done this is the only thing that speaks for you.'}
                </p>
              </div>

              {!receipt && (
                <p className="text-xs text-[#FF9933] flex items-start gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  You can finish without a photo, and sometimes there is nothing to photograph —
                  but errands closed without one count against your trust score, and leave you
                  nothing to point at if this is ever questioned.
                </p>
              )}

              <div className="flex flex-wrap gap-3">
                <button onClick={submitCompletion} disabled={busy || uploading}
                  className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60">
                  {busy || uploading
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <CheckCircle2 className="w-4 h-4" />}
                  {uploading ? 'Sending the bill…' : 'Record it and finish'}
                </button>
                <button
                  onClick={() => { setCompleting(false); setReceipt(null); setError(null); }}
                  disabled={busy || uploading}
                  className="rounded-xl px-4 py-2.5 text-sm font-medium text-gray-400 hover:text-white transition-colors disabled:opacity-60"
                >
                  Not yet
                </button>
              </div>
            </div>
          )}

          {isCustomer && errand.status === 'completed' && (
            <p className="text-xs text-gray-500 mt-4 flex items-start gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
              Confirm only once the money has actually reached them. Your runner can&apos;t mark
              themselves paid — that is deliberately your call.
            </p>
          )}
          {/* 🔴 THIS USED TO BE ONE UNCONDITIONAL SENTENCE — "Runners nearby have been notified" —
              and it was false on every errand ever posted, because dispatch had never reached
              anybody (20260909120000). Now it reports what actually happened. The wording is
              deliberately different in each case: being told nobody is in range is disappointing
              but actionable, whereas being told a lie you later discover is corrosive. */}
          {isCustomer && errand.status === 'posted' && pendingBids.length === 0 && (
            <p className="text-xs text-gray-500 mt-4">
              {dispatch === null ? (
                'Looking for runners near you.'
              ) : dispatch.runners_told > 0 ? (
                <>
                  <strong className="text-gray-400">
                    {dispatch.runners_told} runner{dispatch.runners_told === 1 ? '' : 's'}
                  </strong>{' '}
                  within {dispatch.widest_radius_km} km {dispatch.runners_told === 1 ? 'has' : 'have'}{' '}
                  been told. If nobody takes it, raising the fee is usually what does.
                </>
              ) : dispatch.exhausted ? (
                <>
                  We have looked as far as {dispatch.widest_radius_km} km and found no available
                  runner yet. Nobody has been told — this is not a fee problem. Leave it open and
                  we will keep trying as runners come on.
                </>
              ) : (
                'Widening the search — no runner is in range yet.'
              )}
            </p>
          )}
        </section>

        {/* ── rating each other ─────────────────────────────────────────────
            Only once SETTLED. `completed` means the runner says they are done and the money has
            not been confirmed — a review written then is leverage over a payment, which is exactly
            what submit_errand_review refuses server-side. The UI agrees with it rather than
            offering a form the server will reject. */}
        {errand.status === 'settled' && (
          <>
            {myDirection && !myReview && (
              <ErrandReview errandId={errand.id} direction={myDirection} onDone={refresh} />
            )}

            {(myReview || theirReview) && (
              <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6 space-y-5">
                <h2 className="font-semibold text-white">Ratings</h2>

                {myReview && (
                  <ReviewCard
                    heading={myDirection === 'provider_to_customer' ? 'What you said about them' : 'What you said'}
                    review={myReview}
                    labels={dimensionLabels(dims, myReview.direction)}
                  />
                )}

                {theirReview ? (
                  <ReviewCard
                    heading="What they said about you"
                    review={theirReview}
                    labels={dimensionLabels(dims, theirReview.direction)}
                  />
                ) : myReview ? (
                  <div className="flex items-start gap-3 rounded-xl bg-[#0f0f0f] border border-[#242424] px-4 py-4">
                    <EyeOff className="w-4 h-4 text-gray-500 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-gray-300">Their rating of you isn&apos;t shown yet.</p>
                      <p className="text-xs text-gray-500 mt-1">
                        {/* Never "they haven't rated you" — this side genuinely cannot tell the
                            difference, and guessing the unkind version invents a slight. */}
                        Ratings unlock for both of you at the same time, so neither can answer the
                        other. If they don&apos;t write one, theirs appears after fourteen days.
                      </p>
                    </div>
                  </div>
                ) : null}

                <Link href="/trust" className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors">
                  <HelpCircle className="w-3.5 h-3.5" /> What these ratings do
                </Link>
              </section>
            )}
          </>
        )}

        {/* ── the trail ─────────────────────────────────────────────────────── */}
        {events.length > 0 && (
          <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
              <Clock className="w-4 h-4 text-gray-500" /> History
            </h2>
            <ol className="space-y-3">
              {events.map((ev) => {
                const kind = (ev.meta?.event as string) ?? null;
                const label =
                  kind === 'dispatch' ? `Told ${ev.meta?.runners} runner(s) within ${ev.meta?.radius_km} km`
                  : kind === 'fee_bid' ? `A runner asked for ${rupees(Number(ev.meta?.amount))}`
                  : kind === 'bid_accepted' ? `Offer of ${rupees(Number(ev.meta?.fee))} accepted`
                  : kind === 'unfilled_nudge' ? 'Nobody had taken it yet'
                  : ERRAND_STATUS[ev.to_status as keyof typeof ERRAND_STATUS]?.label ?? ev.to_status;
                return (
                  <li key={ev.id} className="flex items-start gap-3 text-sm">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#FF9933] mt-1.5 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-gray-300">{label}</p>
                      <p className="text-xs text-gray-600">
                        {new Date(ev.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                        {ev.actor_role ? ` · ${ev.actor_role}` : ''}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </div>
    </div>
  );
}

/* One review, rendered from its dimensions.
 *
 * The star shown is `_composite` — the exact weighted number the server computed — not the rounded
 * integer in `rating`, so a 3.6 does not display as a 4 next to the answers that produced it. The
 * WEIGHTS are still absent: this shows the four answers and their result, never how the result was
 * reached. That column has no SELECT grant, so this cannot leak it even by mistake.
 */
function ReviewCard({
  heading, review, labels,
}: {
  heading: string;
  review: ErrandReviewRow;
  labels: Record<string, string>;
}) {
  const scores = Object.entries(review.dimensions ?? {}).filter(([k]) => !k.startsWith('_'));
  return (
    <div className="rounded-xl bg-[#0f0f0f] border border-[#242424] px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p className="text-sm font-medium text-gray-200">{heading}</p>
        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-white">
          <Star className="w-4 h-4 text-[#FF9933] fill-[#FF9933]" />
          {reviewComposite(review).toFixed(1)}
        </span>
      </div>
      <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
        {scores.map(([code, score]) => (
          <div key={code} className="flex items-center justify-between gap-3 text-xs">
            <dt className="text-gray-400 truncate">{labels[code] ?? code}</dt>
            <dd className="flex items-center gap-0.5 flex-shrink-0" aria-label={`${score} out of 5`}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Star
                  key={n}
                  className={`w-3 h-3 ${Number(score) >= n ? 'text-[#FF9933] fill-[#FF9933]' : 'text-gray-700'}`}
                />
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {review.comment && <p className="text-sm text-gray-300 mt-3 italic">“{review.comment}”</p>}
    </div>
  );
}

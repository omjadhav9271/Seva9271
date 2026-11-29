'use client';

/* /services/saathi/runner — the runner's feed.
 *
 * TWO RULES THIS PAGE EXISTS TO HONOUR.
 *
 * 1) Nothing here carries an address. open_errands returns a pincode and a distance measured from
 *    the runner's own snapped base — never a street, never coordinates. The address arrives only
 *    after acceptance, through errand_location(), on the errand's own page. Adding an address to
 *    this list would be the stalking risk the whole location design exists to prevent.
 *
 * 2) An errand above the runner's goods limit is SHOWN, marked, and not acceptable — never hidden.
 *    Hiding it makes the app look empty and teaches nobody what the ladder is for; showing it with
 *    "needs Silver — 12 errands away" turns a refusal into a route. The gate itself is server-side
 *    in accept_errand; `within_my_limit` here is the explanation, not the enforcement.
 */

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Bike, MapPin, Wallet, Loader2, Lock, ArrowRight, TrendingUp, RefreshCw, Package,
  Star, HelpCircle, Clock, Store, UserRound,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import {
  fetchOpenErrands, fetchMyRunnerId, fetchRunnerTier, fetchMyDimensions,
  fetchMyPayoutDetails, fetchMyFeeBalance, acceptErrand, counterErrandFee,
  errandDistance, rupees, tierStyle, untilDeadline,
  type OpenErrand, type RunnerTier, type DimensionScore, type PayoutDetails, type FeeBalance,
} from '@/lib/errands';
import { PayoutDetailsCard } from '@/components/payout-details';

export default function RunnerFeedPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [tier, setTier] = useState<RunnerTier | null>(null);
  const [dims, setDims] = useState<DimensionScore[]>([]);
  const [feed, setFeed] = useState<OpenErrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [radius, setRadius] = useState(15);
  /* Which card has its counter box open, and what is typed in it. This replaced a
     window.prompt(): a tab-modal dialog blocks the whole page, including any automation. */
  const [counterFor, setCounterFor] = useState<string | null>(null);
  const [counterAmount, setCounterAmount] = useState('');
  /* Where this runner gets paid. accept_errand REFUSES without a UPI ID, so this is not a profile
     setting that can wait — it is a precondition of the only button on the page. Loaded with the
     feed so the card can be shown before they hit the server rule rather than after. */
  const [payout, setPayout] = useState<PayoutDetails | null>(null);
  /* What this runner owes Seva. Accrued at settlement and collected out of band, because Seva is
     never in the payment path and cannot deduct at source — so the only honest thing is to say the
     number out loud rather than let it build somewhere they never see. */
  const [fees, setFees] = useState<FeeBalance | null>(null);

  const load = useCallback(async (rid: string | null, km: number) => {
    const [rows, t, d, pay] = await Promise.all([
      fetchOpenErrands(km, 40),
      rid ? fetchRunnerTier(rid) : Promise.resolve(null),
      rid ? fetchMyDimensions() : Promise.resolve([]),
      fetchMyPayoutDetails(),
    ]);
    fetchMyFeeBalance().then(setFees);
    setFeed(rows);
    setTier(t);
    setDims(d);
    setPayout(pay);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) { router.replace('/auth/signin?next=/services/saathi/runner'); return; }
    (async () => {
      const rid = await fetchMyRunnerId();
      setRunnerId(rid);
      if (rid) await load(rid, radius);
      setLoading(false);
    })();
    // radius is handled by its own effect below; this one is the first paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user, router]);

  useEffect(() => {
    if (!runnerId) return;
    load(runnerId, radius);
  }, [radius, runnerId, load]);

  /* A feed that needs refreshing is a feed that shows errands somebody else already took. Any
     insert or update on `errands` can change what is open, so the whole feed is re-read rather
     than patched — it is at most 40 coarse rows and correctness beats cleverness here. */
  useEffect(() => {
    if (!runnerId) return;
    const channel = supabase
      .channel(`saathi-feed-${runnerId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'errands' },
        () => { fetchOpenErrands(radius, 40).then(setFeed); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [runnerId, radius]);

  const take = async (id: string) => {
    setBusy(id); setError(null);
    const { error: err } = await acceptErrand(id);
    setBusy(null);
    if (err) { setError(err); await load(runnerId, radius); return; }
    router.push(`/services/saathi/${id}`);
  };

  const counter = async (e: OpenErrand) => {
    const amount = Number(counterAmount);
    if (!Number.isFinite(amount) || amount <= 0) { setError('That is not an amount.'); return; }
    setBusy(e.id); setError(null);
    const { error: err } = await counterErrandFee(e.id, amount);
    setBusy(null);
    if (err) { setError(err); return; }
    setCounterFor(null); setCounterAmount('');
    await load(runnerId, radius);
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-[#FF9933] animate-spin" />
      </div>
    );
  }

  /* Not a runner. Honest signposting rather than a 404 or an empty list: say what this is, say
     what it takes, and point at the one control that gets them there. */
  if (!runnerId) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20">
        <div className="max-w-2xl mx-auto px-4 py-20 text-center">
          <Bike className="w-12 h-12 text-gray-700 mx-auto mb-4" />
          <h1 className="text-2xl font-black text-white mb-2">Run errands on Seva</h1>
          <p className="text-gray-400 mb-6">
            Errands go to approved Saathi runners. You need a verified profile — a photo ID and a
            live selfie — and then errands near you show up here.
          </p>
          <Link href="/become-provider" className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3 text-sm font-semibold">
            Apply as a runner <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    );
  }

  const ts = tierStyle(tier?.code);

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="bg-[#0a0a0a] border-b border-[#1e1e1e] py-8">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Bike className="w-7 h-7 text-teal-400" />
              <h1 className="text-2xl font-black text-white">Errands near you</h1>
            </div>
            <Link href="/services/saathi" className="text-sm text-gray-400 hover:text-white transition-colors">
              Post an errand instead
            </Link>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="text-xs text-gray-500 mr-1">Within</span>
            {[5, 15, 40].map((km) => (
              <button
                key={km} onClick={() => setRadius(km)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-full transition-colors ${
                  radius === km
                    ? 'bg-[#FF9933]/15 text-[#FF9933] ring-1 ring-[#FF9933]/30'
                    : 'bg-[#1a1a1a] text-gray-400 hover:text-white'
                }`}
              >
                {km} km
              </button>
            ))}
            <button
              onClick={() => load(runnerId, radius)}
              className="ml-2 inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-4">
        {/* Jobs first: this is the screen a runner opens to find work. The UPI prompt stays above
            them only while it is missing, because without it no errand can be taken. */}
        {payout && !payout.upi_vpa && (
          <PayoutDetailsCard details={payout} tone="prompt"
            onSaved={() => { fetchMyPayoutDetails().then(setPayout); }} />
        )}

        {error && (
          <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">{error}</p>
        )}

        {feed.length === 0 ? (
          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-10 text-center">
            <Package className="w-10 h-10 text-gray-700 mx-auto mb-3" />
            <p className="text-gray-400 mb-1">Nothing open within {radius} km.</p>
            <p className="text-sm text-gray-500">Try a wider radius — or leave this open, new errands appear here live.</p>
          </div>
        ) : feed.map((e) => {
          const blocked = !e.within_my_limit;
          const deadline = untilDeadline(e.needed_by);
          const urgent = !!e.needed_by
            && new Date(e.needed_by).getTime() - Date.now() < 90 * 60 * 1000;
          return (
            /* data-errand is a test hook, and it earns its place: a probe that locates this card
               by matching its text picks up whichever nested <div> happens to start with the same
               words — an inner element with no buttons in it — and then reports "no accept button"
               and "no reason given" about a card that renders both. It cost two false failures. */
            <div
              key={e.id} data-errand={e.id} data-within-limit={String(e.within_my_limit)}
              className={`rounded-2xl border bg-[#161616] p-5 ${blocked ? 'border-[#242424] opacity-75' : 'border-[#2a2a2a]'}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-white">{e.title}</p>
                  <p className="text-sm text-gray-400 mt-1">{e.description}</p>
                </div>
                <div className="text-right whitespace-nowrap">
                  <p className="text-xl font-black text-white">{rupees(e.errand_fee)}</p>
                  <p className="text-xs text-gray-500">your fee</p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-gray-400">
                {/* Deadline leads, because it decides whether to take it NOW. The feed is sorted
                    by it, so a card with no deadline genuinely has none. */}
                {deadline && (
                  <span className={`inline-flex items-center gap-1.5 font-semibold ${
                    deadline === 'overdue' ? 'text-red-300'
                      : urgent ? 'text-[#FF9933]' : 'text-gray-300'
                  }`}>
                    <Clock className="w-3.5 h-3.5" />
                    {deadline === 'overdue' ? 'past its time' : `needed ${deadline}`}
                  </span>
                )}
                {e.distance_km !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" /> {errandDistance(e.distance_km)}
                  </span>
                )}
                {/* A GPS-pinned errand may carry no pincode; the distance above already places it. */}
                {(e.pickup_pincode || e.drop_pincode || e.two_stop) && (
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" /> {e.pickup_pincode ?? 'Pickup'}
                    {e.drop_pincode ? ` → ${e.drop_pincode}` : e.two_stop ? ' → second stop' : ''}
                  </span>
                )}
                {/* Phrased by WHO HOLDS THE MONEY, not by the sticker price. "₹6,000 to spend" and
                    "₹6,000, but they pay the shop" are different jobs, and only the second is open
                    to a new runner. */}
                <span className={`inline-flex items-center gap-1.5 ${e.prepaid_goods ? 'text-teal-300' : ''}`}>
                  {e.prepaid_goods ? <Store className="w-3.5 h-3.5" /> : <Wallet className="w-3.5 h-3.5" />}
                  {e.prepaid_goods
                    ? `${rupees(e.goods_estimate)} of shopping — they pay the shop`
                    : Number(e.goods_estimate) > 0
                      ? `~${rupees(e.goods_estimate)} to spend (reimbursed)`
                      : 'nothing to buy'}
                </span>
                {/* Who they would be going to meet. The customer has always seen the runner's tier
                    and score; the person travelling to a stranger's address saw nothing. */}
                <span className="inline-flex items-center gap-1.5">
                  <UserRound className="w-3.5 h-3.5" />
                  {e.customer_rating !== null
                    ? `${Number(e.customer_rating).toFixed(1)}★ customer`
                    : 'new customer'}
                  {e.customer_errands_settled > 0 && `, ${e.customer_errands_settled} done`}
                </span>
                {e.bid_count > 0 && <span>{e.bid_count} runner{e.bid_count === 1 ? '' : 's'} countered</span>}
              </div>

              {blocked ? (
                <div className="mt-4 flex items-start gap-2 rounded-xl bg-[#0f0f0f] border border-[#242424] px-4 py-3">
                  <Lock className="w-4 h-4 text-gray-500 mt-0.5 flex-shrink-0" />
                  <p className="text-xs text-gray-400">
                    This one asks you to handle {rupees(e.custody_value)}, above your{' '}
                    {tier?.label ?? 'current'} limit of {rupees(tier?.goods_limit)}.{' '}
                    {tier?.next_label && Number(tier.errands_to_next) > 0 && (
                      <>Needs <strong className="text-gray-300">{tier.next_label}</strong> — {tier.errands_to_next} errand
                      {tier.errands_to_next === 1 ? '' : 's'} away.</>
                    )}
                    {/* The way out, said on the card. A locked errand was a dead end with no
                        action and no alternative; the customer can reopen it to everyone by paying
                        the shop directly, and the runner is the one who knows to ask. */}
                    {' '}
                    <span className="text-gray-500">
                      If they pay the shop themselves you can take it today — worth a message.
                    </span>
                  </p>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => take(e.id)} disabled={busy === e.id || !payout?.upi_vpa}
                    title={payout?.upi_vpa ? undefined : 'Add your UPI ID first — your customer pays you directly.'}
                    className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
                  >
                    {busy === e.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bike className="w-4 h-4" />}
                    Take it for {rupees(e.errand_fee)}
                  </button>
                  {counterFor === e.id ? (
                    <span className="inline-flex items-center gap-2">
                      <span className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">₹</span>
                        <input
                          type="number" min="1" step="1" value={counterAmount} autoFocus
                          aria-label={`What would you do "${e.title}" for?`}
                          onChange={(ev) => setCounterAmount(ev.target.value)}
                          onKeyDown={(ev) => { if (ev.key === 'Enter') counter(e); }}
                          className="w-32 rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] pl-7 pr-3 py-2.5 text-white text-sm focus:outline-none focus:border-[#FF9933]"
                        />
                      </span>
                      <button
                        onClick={() => counter(e)} disabled={busy === e.id}
                        className="rounded-xl px-4 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-white hover:border-[#FF9933] transition-colors disabled:opacity-60"
                      >
                        {busy === e.id ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Send'}
                      </button>
                      <button
                        onClick={() => { setCounterFor(null); setError(null); }}
                        className="text-sm font-medium text-gray-500 hover:text-white transition-colors"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => {
                        setCounterAmount(String(Math.round(Number(e.errand_fee) * 1.5)));
                        setCounterFor(e.id);
                      }}
                      disabled={busy === e.id}
                      className="rounded-xl px-5 py-2.5 text-sm font-semibold border border-[#2a2a2a] text-gray-300 hover:text-white hover:border-[#3a3a3a] transition-colors disabled:opacity-60"
                    >
                      {e.my_bid ? `You asked ${rupees(e.my_bid)}` : 'Ask for more'}
                    </button>
                  )}
                  <span className="text-xs text-gray-500">Address unlocks when you take it.</span>
                </div>
              )}
            </div>
          );
        })}

        {/* Your account: what you owe, where you are paid, and your record. */}
        {/* Owed to Seva. Shown only when there is something to show, and it does NOT block taking
            work: a runner who owes ₹18 should not be locked out of earning the money to pay it.
            The point is that they are told, early and in their own words. */}
        {fees && Number(fees.outstanding) > 0 && (
          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  You owe Seva {rupees(fees.outstanding)}
                </p>
                <p className="text-sm text-gray-400 mt-1">
                  Our share of {fees.errand_count} settled errand{fees.errand_count === 1 ? '' : 's'} —
                  charged on your fee only, never on what you spent for the customer. We&apos;ll send
                  you a request to pay it; nothing is deducted from you automatically, because your
                  customers pay you directly and we are never in the middle.
                </p>
              </div>
              <p className="text-2xl font-black text-white whitespace-nowrap">{rupees(fees.outstanding)}</p>
            </div>
          </div>
        )}

        {payout?.upi_vpa && (
          <PayoutDetailsCard details={payout} tone="settings"
            onSaved={() => { fetchMyPayoutDetails().then(setPayout); }} />
        )}

        {/* The ladder, visible. What it takes and what it unlocks — never the formula behind
            the trust number, which is a different thing and stays ours. */}
        {tier && (
          <div className={`mt-6 rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5 ring-1 ${ts.ring}`}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <span className={`text-xs font-bold uppercase tracking-wide px-2.5 py-1 rounded-full ${ts.bg} ${ts.text}`}>
                  {tier.label} runner
                </span>
                <p className="text-sm text-gray-400 mt-2">
                  You can handle up to{' '}
                  <strong className="text-white">
                    {tier.goods_limit === null ? 'any amount' : rupees(tier.goods_limit)}
                  </strong>{' '}
                  of a customer&apos;s money.{' '}
                  <span className="text-gray-500">Errands with nothing to buy have no limit at all.</span>
                </p>
              </div>
              {/* Both halves of the two-track system, side by side and always — the count that
                  moves the ladder and the score that gates it.

                  🔴 The score used to appear ONLY inside the progress-to-next sentence below,
                  which is rendered only when there IS a next rung. So a Platinum runner — the
                  one person who has earned the number — was the one person never shown it. The
                  spec asks the dashboard for tier + score + progress + breakdown; three of those
                  were conditional on not being finished. */}
              <div className="flex items-center gap-6 text-right">
                <div>
                  <p className="text-2xl font-black text-white">{Number(tier.trust).toFixed(2)}</p>
                  <p className="text-xs text-gray-500">trust score</p>
                </div>
                <div>
                  <p className="text-2xl font-black text-white">{tier.errands_done}</p>
                  <p className="text-xs text-gray-500">errands settled</p>
                </div>
              </div>
            </div>

            {tier.next_label && (
              <div className="mt-4 pt-4 border-t border-[#2a2a2a] flex items-start gap-2 text-sm">
                <TrendingUp className="w-4 h-4 text-teal-400 mt-0.5 flex-shrink-0" />
                <p className="text-gray-400">
                  <strong className="text-white">{tier.next_label}</strong> needs{' '}
                  {Number(tier.errands_to_next) > 0
                    ? `${tier.errands_to_next} more errand${tier.errands_to_next === 1 ? '' : 's'}`
                    : 'no more errands'}
                  {Number(tier.trust_to_next) > 0
                    ? ` and ${tier.trust_to_next} more on your trust score.`
                    : `. Your trust score already qualifies.`}
                </p>
              </div>
            )}

            {/* How they actually score on each thing they are judged on — which is different
                from, and more useful than, one number. What each answer is WORTH stays ours:
                my_errand_dimensions returns no weights, and the column has no grant to leak. */}
            {dims.length > 0 && (
              <div className="mt-4 pt-4 border-t border-[#2a2a2a]">
                <p className="text-xs uppercase tracking-wide text-gray-500 mb-3">
                  What customers rate you on
                </p>
                <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
                  {dims.map((d) => (
                    <div key={d.code}>
                      <div className="flex items-center justify-between gap-3">
                        <dt className="text-sm text-gray-300 truncate" title={d.help}>{d.label}</dt>
                        <dd className="inline-flex items-center gap-1.5 flex-shrink-0 text-sm font-semibold text-white">
                          <Star className="w-3.5 h-3.5 text-[#FF9933] fill-[#FF9933]" />
                          {Number(d.avg_score).toFixed(1)}
                        </dd>
                      </div>
                      {/* A bar, so a weak dimension is visible without reading four numbers. */}
                      <div className="mt-1 h-1 rounded-full bg-[#0f0f0f] overflow-hidden">
                        <div className="h-full bg-[#FF9933]/60" style={{ width: `${(Number(d.avg_score) / 5) * 100}%` }} />
                      </div>
                      <p className="text-[11px] text-gray-600 mt-1">
                        from {d.n} rating{d.n === 1 ? '' : 's'}
                      </p>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            <Link href="/trust" className="mt-4 inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors">
              <HelpCircle className="w-3.5 h-3.5" /> How trust works on Seva
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

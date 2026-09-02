'use client';

/* /services/saathi — post an errand, and see the ones you have posted.
 *
 * THE FIRST CATEGORY THAT DOES NOT GO THROUGH CHECKOUT. Every other category on Seva routes
 * /services → /providers?category=… → a booking → Razorpay escrow. Saathi's engagement model is
 * `lead`, so this page is where that fork happens: you describe the errand, runners nearby are
 * told, one takes it, and you pay THEM directly by UPI. Seva never holds the money — which is why
 * there is no payment step anywhere on this route, and why adding one would be a tax posture
 * change, not a feature.
 *
 * The fee and the goods are kept visibly apart all the way through, because they are different
 * kinds of money: the goods cost is yours, passing through the runner's hands and reimbursed at
 * cost; the fee is what you are paying them for going. Blending them into one "total" is how a
 * customer ends up feeling overcharged for a ₹60 trip.
 */

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Footprints, MapPin, Wallet, ArrowRight, ArrowDown, Plus, X, Loader2, Info, Bike, ShieldCheck,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import {
  fetchMyErrands, fetchMyRunnerId, postErrand, ERRAND_STATUS, rupees,
  type ErrandRow,
} from '@/lib/errands';
import ErrandLocation, { type ErrandFix } from '@/components/errand-location';
import { supabase } from '@/lib/supabase';

export default function SaathiPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [errands, setErrands] = useState<ErrandRow[]>([]);
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [fee, setFee] = useState('60');
  const [goods, setGoods] = useState('0');
  const [pickup, setPickup] = useState('');
  const [pincode, setPincode] = useState('');
  /* The device fix, when the customer gives us one. This — not the pincode — is what the wave
     ladder ranks on: dispatch matches at 5 / 15 / 40 km, and a 2-5 km locality is not a position
     at the first rung. See 20260906120000, which also stops the server accepting an errand it
     cannot place at all.

     🔴 TWO ends, ONE pin. An A → B errand is posted from whichever end the customer is standing
     at, so both stops offer the button — but a fix means "where I am now" and nobody is in two
     places. Pinning one clears the other; the exclusion lives here because neither child can see
     the other. Server-side, 20260907120000 anchors dispatch on COALESCE(pickup, drop). */
  const [pickupFix, setPickupFix] = useState<ErrandFix | null>(null);
  const [dropFix, setDropFix] = useState<ErrandFix | null>(null);
  const pinPickup = (f: ErrandFix | null) => { setPickupFix(f); if (f) setDropFix(null); };
  const pinDrop = (f: ErrandFix | null) => { setDropFix(f); if (f) setPickupFix(null); };
  const [drop, setDrop] = useState('');
  const [dropPincode, setDropPincode] = useState('');
  const [twoStop, setTwoStop] = useState(false);

  const load = useCallback(async () => {
    const [rows, rid] = await Promise.all([fetchMyErrands(), fetchMyRunnerId()]);
    setErrands(rows);
    setRunnerId(rid);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) { router.replace('/auth/signin?next=/services/saathi'); return; }
    load();
  }, [authLoading, user, router, load]);

  /* Live, like the bell and the chat: a runner accepting is the whole point of this page, and
     finding out by refreshing is finding out late. Scoped to this user's own rows — RLS would
     filter anyway, but a filter here means the socket carries less. */
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`saathi-mine-${user.id}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'errands', filter: `customer_id=eq.${user.id}` },
        () => { fetchMyErrands().then(setErrands); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [user]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const feeNum = Number(fee), goodsNum = Number(goods || 0);
    if (!Number.isFinite(feeNum) || feeNum <= 0) { setError('Offer the runner a fee.'); return; }
    /* Caught here only to save a round trip; post_errand refuses a placeless errand regardless,
       and it is the one that can tell an unresolvable pincode from a missing one. EITHER stop
       satisfies this — the customer standing at the drop is the case that made both ends offer
       the button in the first place. */
    const placeable = pickupFix || pincode.trim()
      || (twoStop && (dropFix || dropPincode.trim()));
    if (!placeable) {
      setError('We need somewhere to start from — use your location at either stop, or enter a pincode.');
      return;
    }
    setPosting(true);
    const { error: err, data } = await postErrand({
      title: title.trim(), description: description.trim(),
      errandFee: feeNum, goodsEstimate: goodsNum,
      pickupAddress: pickup.trim() || null, pickupPincode: pincode.trim() || null,
      /* The whole point of this change. Absent these, pickup_geo was NULL on every errand ever
         posted and the dispatch radius filtered nothing — see 20260906120000. */
      pickupLat: pickupFix?.lat ?? null, pickupLng: pickupFix?.lng ?? null,
      dropAddress: twoStop ? (drop.trim() || null) : null,
      dropPincode: twoStop ? (dropPincode.trim() || null) : null,
      dropLat: twoStop ? (dropFix?.lat ?? null) : null,
      dropLng: twoStop ? (dropFix?.lng ?? null) : null,
    });
    setPosting(false);
    if (err) { setError(err); return; }
    setShowForm(false);
    setTitle(''); setDescription(''); setPickup(''); setDrop('');
    /* Cleared, not kept. A fix is a statement about where you are NOW, and reusing an hour-old one
       for the next errand is how a customer posts from the office and gets matched to runners near
       their flat. Closing the form unmounts the control, so reopening silently takes a fresh fix
       when the permission is already granted — no click lost by dropping this one. */
    setPickupFix(null); setDropFix(null);
    await load();
    if (typeof data === 'string') router.push(`/services/saathi/${data}`);
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-[#FF9933] animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="bg-[#0a0a0a] border-b border-[#1e1e1e] py-10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 mb-2">
            <Footprints className="w-8 h-8 text-teal-400" />
            <h1 className="text-3xl font-black text-white">Saathi</h1>
            <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-1 rounded-full bg-sky-500/10 text-sky-300 ring-1 ring-sky-500/30">
              Pay your runner directly
            </span>
          </div>
          <p className="text-gray-400 max-w-2xl">
            Send someone nearby to fetch, pay, queue, drop or collect. You reimburse them for
            anything they buy and pay them a fee for going — <strong className="text-gray-300">by UPI, straight to them</strong>.
            Seva doesn&apos;t hold the money.
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <button
              onClick={() => setShowForm((v) => !v)}
              className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3 text-sm font-semibold"
            >
              {showForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {showForm ? 'Close' : 'Post an errand'}
            </button>
            {runnerId && (
              <Link
                href="/services/saathi/runner"
                className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold border border-[#2a2a2a] bg-[#161616] text-white hover:border-teal-500/50 transition-colors"
              >
                <Bike className="w-4 h-4 text-teal-400" /> Run errands <ArrowRight className="w-4 h-4" />
              </Link>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        {showForm && (
          <form onSubmit={submit} className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6 space-y-5">
            <div>
              <label htmlFor="errand-title" className="block text-sm font-medium text-gray-300 mb-1.5">What do you need?</label>
              <input
                id="errand-title" value={title} onChange={(e) => setTitle(e.target.value)} required
                placeholder="Pick up my medicines from Apollo"
                className="w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50"
              />
            </div>

            <div>
              <label htmlFor="errand-desc" className="block text-sm font-medium text-gray-300 mb-1.5">The details</label>
              <textarea
                id="errand-desc" value={description} onChange={(e) => setDescription(e.target.value)} required rows={3}
                placeholder="Prescription is under Sharma. They close at 9pm. Ask for the generic if the brand is out."
                className="w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50 resize-none"
              />
              <p className="text-xs text-gray-500 mt-1.5">
                The runner reads this before deciding. Say what would make them turn back.
              </p>
            </div>

            {/* Two kinds of money, two fields, on purpose — see the file header. */}
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="errand-fee" className="block text-sm font-medium text-gray-300 mb-1.5">
                  Your fee to the runner
                </label>
                <div className="flex items-center gap-2 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 focus-within:border-[#FF9933]/50">
                  <span className="text-gray-500">₹</span>
                  <input
                    id="errand-fee" type="number" min="1" step="1" value={fee} required
                    onChange={(e) => setFee(e.target.value)}
                    className="flex-1 min-w-0 bg-transparent text-white text-sm focus:outline-none"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1.5">A runner can counter this before taking it.</p>
              </div>

              <div>
                <label htmlFor="errand-goods" className="block text-sm font-medium text-gray-300 mb-1.5">
                  Roughly what will they spend?
                </label>
                <div className="flex items-center gap-2 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 focus-within:border-[#FF9933]/50">
                  <span className="text-gray-500">₹</span>
                  <input
                    id="errand-goods" type="number" min="0" step="1" value={goods}
                    onChange={(e) => setGoods(e.target.value)}
                    className="flex-1 min-w-0 bg-transparent text-white text-sm focus:outline-none"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1.5">
                  {Number(goods || 0) > 0
                    ? 'You reimburse this at cost against the bill. It decides which runners can take it.'
                    : 'Nothing to buy — every runner can take this one.'}
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-[#2a2a2a] bg-[#0f0f0f]/40 p-4 sm:p-5">
              <ErrandLocation
                title={twoStop ? 'Stop A — where they pick it up' : 'Where should they go?'}
                hint={twoStop ? undefined : 'Your location decides which runners hear about this. The address is what they read after taking it.'}
                addressId="errand-pickup" pincodeId="errand-pincode" pincodeAriaLabel="Pincode"
                locateLabel={twoStop ? "I'm at stop A" : 'Use my location'}
                locateBenefit={twoStop ? undefined : ' — reaches the runners closest to you'}
                address={pickup} onAddress={setPickup} addressRequired
                addressPlaceholder="Flat 402, Sunrise Apartments, Malad West — near the Shell pump"
                fix={pickupFix} onFix={pinPickup}
                pincode={pincode} onPincode={setPincode}
                autoLocate
                variant={twoStop ? 'outline' : 'primary'}
                takesPinFrom={twoStop && dropFix ? 'stop B' : undefined}
              />

              {/* The toggle sits between the two stops, never below them. Under stop B it asked the
                  customer to scroll past a section to reach the control that created it — the
                  reading order said "here is B; now decide whether you wanted B". */}
              <label className="inline-flex items-center gap-2 text-sm text-gray-400 cursor-pointer mt-5">
                <input type="checkbox" checked={twoStop} onChange={(e) => setTwoStop(e.target.checked)} className="accent-[#FF9933]" />
                It needs a second stop (A → B)
              </label>

              {twoStop && (
                <>
                  {/* The arrow does the explaining a second heading would otherwise have to. */}
                  <div className="flex items-center gap-3 mt-4 mb-5" aria-hidden="true">
                    <div className="h-px flex-1 bg-[#2a2a2a]" />
                    <ArrowDown className="w-4 h-4 text-gray-600" />
                    <div className="h-px flex-1 bg-[#2a2a2a]" />
                  </div>

                  <ErrandLocation
                    title="Stop B — where it goes"
                    addressId="errand-drop" pincodeId="errand-drop-pincode" pincodeAriaLabel="Drop pincode"
                    locateLabel="I'm at stop B"
                    address={drop} onAddress={setDrop}
                    addressPlaceholder="Office reception, Nirlon Knowledge Park, Goregaon East"
                    fix={dropFix} onFix={pinDrop}
                    pincode={dropPincode} onPincode={setDropPincode}
                    variant="outline"
                    takesPinFrom={pickupFix ? 'stop A' : undefined}
                  />
                </>
              )}

              {/* The reveal rule, said where the addresses are being typed rather than in a policy
                  page — and worth restating now that a precise fix is collected at both ends. */}
              <p className="text-xs text-gray-500 mt-3 flex items-start gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
                Runners are matched by distance, but see only the pincode — never your address or
                your exact location — until one of them takes the errand. It then goes to that
                person alone.
              </p>
            </div>

            {error && (
              <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">{error}</p>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="submit" disabled={posting}
                className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3 text-sm font-semibold disabled:opacity-60"
              >
                {posting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Footprints className="w-4 h-4" />}
                {posting ? 'Posting…' : 'Post the errand'}
              </button>
              <p className="text-xs text-gray-500">
                Nothing is charged now. You pay the runner directly when it&apos;s done.
              </p>
            </div>
          </form>
        )}

        <section>
          <h2 className="text-lg font-bold text-white mb-4">Your errands</h2>
          {errands.length === 0 ? (
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-10 text-center">
              <Footprints className="w-10 h-10 text-gray-700 mx-auto mb-3" />
              <p className="text-gray-400 mb-1">No errands yet.</p>
              <p className="text-sm text-gray-500">Post one and runners nearby will hear about it within seconds.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {errands.map((e) => {
                const s = ERRAND_STATUS[e.status];
                return (
                  <Link
                    key={e.id} href={`/services/saathi/${e.id}`}
                    className="block rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5 seva-card-hover"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-white truncate">{e.title}</p>
                        <p className="text-sm text-gray-500 mt-0.5 line-clamp-1">{e.description}</p>
                      </div>
                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${s.bg} ${s.text} whitespace-nowrap`}>
                        {s.label}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-gray-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Wallet className="w-3.5 h-3.5" /> {rupees(e.errand_fee)} fee
                      </span>
                      {Number(e.goods_estimate) > 0 && (
                        <span className="inline-flex items-center gap-1.5">
                          <Info className="w-3.5 h-3.5" /> ~{rupees(e.goods_estimate)} of goods
                        </span>
                      )}
                      {e.pickup_pincode && (
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5" /> {e.pickup_pincode}
                          {e.drop_pincode ? ` → ${e.drop_pincode}` : ''}
                        </span>
                      )}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>

        {/* Honest signposting: the thing that makes Saathi cheap is the thing a customer should be
            told about, not a detail buried in terms. */}
        <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <p className="font-semibold text-white mb-2">How the money works</p>
          <ul className="text-sm text-gray-400 space-y-1.5">
            <li>· You pay the runner <strong className="text-gray-300">directly by UPI</strong> — what they spent, plus your fee.</li>
            <li>· Seva never holds it, so there is no escrow here and nothing to refund through us.</li>
            <li>· Seva charges the runner a small fee on the errand fee only, after it is done.</li>
            <li>· A runner&apos;s tier limits how much of your money they can be asked to handle.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

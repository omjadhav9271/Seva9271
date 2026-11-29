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
  Footprints, MapPin, Wallet, ArrowRight, Plus, X, Loader2, Info, Bike, ShieldCheck, Phone,
  Clock, Store,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import {
  fetchMyErrands, fetchMyRunnerId, postErrand, ERRAND_STATUS, rupees,
  fetchMyPayoutDetails, saveMyPayoutDetails, URGENCY_CHOICES, suggestErrandFee,
  type ErrandRow, type FeeSuggestion,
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
  const [showPast, setShowPast] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [fee, setFee] = useState('60');
  const [goods, setGoods] = useState('0');
  const [pickup, setPickup] = useState('');
  const [pincode, setPincode] = useState('');
  /* No `drop`/`dropPincode`/`twoStop` any more. The errands table keeps its drop_* columns and
     post_errand still accepts them — existing errands carry a second stop and every read surface
     renders it (saathi/[id] already says `drop_address ? 'First stop' : 'Address'`), and narrowing
     the RPC would be a destructive migration for no gain. What changed is that this form no longer
     ASKS: the second stop is prose in the details now. See the block comment on the location card. */
  /* The device fix, when the customer gives us one. This — not the pincode — is what the wave
     ladder ranks on: dispatch matches at 5 / 15 / 40 km, and a 2-5 km locality is not a position
     at the first rung. See 20260906120000, which also stops the server accepting an errand it
     cannot place at all.

     ONE pin, because dispatch asks one question of it: who is near enough to tell? The two-ended
     version this replaced let the customer pin either stop and cleared the other — correct, and
     still pointless, because both ended up feeding the same single anchor. */
  const [pickupFix, setPickupFix] = useState<ErrandFix | null>(null);
  /* The customer's own number, asked for ONLY when we do not already have one.
   *
   * errand_contact() reveals each side's phone to the other once an errand is taken
   * (20260908120000) — but a customer is never asked for one anywhere in signup or in this form,
   * so for most of them the runner's "Call" button had nothing behind it and the panel read "No
   * number on file for them". Half a contact channel is arguably worse than none: the runner is
   * told they can reach someone and then finds they cannot.
   *
   * Asked here rather than at signup because here is where it is obviously FOR something. Null
   * while unknown, '' once we know there is none to show. */
  const [myPhone, setMyPhone] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  /* When it is needed, and who pays the shop.
   *
   * Urgency was absent entirely, so every errand looked equally pressing — which means none did —
   * and a runner could not tell "within the hour" from "sometime today".
   *
   * `prepaid` is the bigger of the two. The goods gate exists because the runner is holding the
   * customer's cash; if the customer pays the merchant themselves the runner holds nothing, the
   * gate has nothing to protect, and a ₹6,000 shop that only a Silver runner could take becomes
   * one ANY verified runner can. On a marketplace this thin that is the largest single lever on
   * how many errands can actually be served. See 20260916120000. */
  const [urgency, setUrgency] = useState('none');
  const [prepaid, setPrepaid] = useState(false);
  /* What this errand is probably worth, recomputed as the inputs that decide it change. */
  const [feeHint, setFeeHint] = useState<FeeSuggestion | null>(null);

  /* Deep links from the home page: ?new=1 opens the form, &title= fills the first line. Read from
     location rather than useSearchParams, same as AuthGate. */
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('new') === '1') setShowForm(true);
    const t = q.get('title');
    if (t) setTitle(t.slice(0, 120));
  }, []);

  const load = useCallback(async () => {
    const [rows, rid, pay] = await Promise.all([
      fetchMyErrands(), fetchMyRunnerId(), fetchMyPayoutDetails(),
    ]);
    setErrands(rows);
    setRunnerId(rid);
    setMyPhone(pay?.phone ?? '');
    setLoading(false);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) { router.replace('/auth/signin?next=/services/saathi'); return; }
    load();
  }, [authLoading, user, router, load]);

  /* Urgency, custody and area are the only things we can honestly price on — there is no
     destination on a Saathi errand, so there is no trip distance. Debounced because the pincode
     arrives a keystroke at a time. */
  useEffect(() => {
    if (!showForm) return;
    const t = setTimeout(() => {
      suggestErrandFee({
        pincode: pincode.trim() || null,
        neededBy: URGENCY_CHOICES.find((u) => u.key === urgency)?.at() ?? null,
        goods: Number(goods || 0),
        prepaid,
      }).then(setFeeHint);
    }, 400);
    return () => clearTimeout(t);
  }, [showForm, pincode, urgency, goods, prepaid]);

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
       and it is the one that can tell an unresolvable pincode from a missing one. */
    if (!pickupFix && !pincode.trim()) {
      setError('We need to know where to send someone — use your location, or enter a pincode.');
      return;
    }
    setPosting(true);
    /* Saved before the errand exists, so a runner accepting seconds later already has a number to
       call. A failure here is not fatal to the errand — the phone is a nicety compared with the
       job being posted at all — so it is reported and stepped over rather than aborting. */
    if (!myPhone && phoneInput.trim()) {
      const { error: pErr } = await saveMyPayoutDetails(null, phoneInput.trim());
      if (pErr) { setPosting(false); setError(pErr); return; }
      setMyPhone(phoneInput.trim());
    }
    const { error: err, data } = await postErrand({
      title: title.trim(), description: description.trim(),
      errandFee: feeNum, goodsEstimate: goodsNum,
      pickupAddress: pickup.trim() || null, pickupPincode: pincode.trim() || null,
      /* The whole point of this change. Absent these, pickup_geo was NULL on every errand ever
         posted and the dispatch radius filtered nothing — see 20260906120000. */
      pickupLat: pickupFix?.lat ?? null, pickupLng: pickupFix?.lng ?? null,
      neededBy: URGENCY_CHOICES.find((u) => u.key === urgency)?.at() ?? null,
      prepaidGoods: goodsNum > 0 ? prepaid : false,
    });
    setPosting(false);
    if (err) { setError(err); return; }
    setShowForm(false);
    setTitle(''); setDescription(''); setPickup(''); setUrgency('none'); setPrepaid(false);
    /* Cleared, not kept. A fix is a statement about where you are NOW, and reusing an hour-old one
       for the next errand is how a customer posts from the office and gets matched to runners near
       their flat. Closing the form unmounts the control, so reopening silently takes a fresh fix
       when the permission is already granted — no click lost by dropping this one. */
    setPickupFix(null);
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
                id="errand-desc" value={description} onChange={(e) => setDescription(e.target.value)} required rows={4}
                placeholder="Prescription is under Sharma. They close at 9pm — then drop it at my flat, Sunrise Apartments B-402. Ask for the generic if the brand is out."
                className="w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50 resize-none"
              />
              {/* This line carries the second stop now. The form used to ask for stop B as three
                  structured fields; dispatch never used them (it anchors on ONE point), so they
                  bought form length and nothing else. The placeholder above models the habit —
                  it names a destination — because a hint people skim is weaker than an example. */}
              {/* 🔴 Do NOT put "they can ask you in chat" back here until an errand HAS a chat.
                  `messages` is keyed on booking_id, <BookingChat> is mounted only on
                  /bookings/[id], and Saathi deliberately creates no booking — so once a runner
                  accepts, there is no in-product channel between the two of them at all, and
                  runner_public_profile carries no phone either. This field is the whole handover. */}
              <p className="text-xs text-gray-500 mt-1.5">
                The runner reads this before deciding, so put the whole job here — including where
                it needs to go afterwards, and anything that would make them turn back. They have no
                way to ask you once they set off, so leave nothing out.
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
                {/* Advisory, never enforced: someone who wants to offer ₹20 may, and is told what
                    usually happens at ₹20. The `basis` word is load-bearing — see the lib note. */}
                {feeHint ? (
                  <div className="mt-1.5 space-y-1">
                    <p className="text-xs text-gray-400">
                      {feeHint.basis === 'observed' ? (
                        <>
                          Errands like this near you get taken at{' '}
                          <strong className="text-gray-200">
                            {rupees(feeHint.suggested_min)}–{rupees(feeHint.suggested_max)}
                          </strong>{' '}
                          <span className="text-gray-500">
                            (from {feeHint.sample_n} real errands, not a guess)
                          </span>
                        </>
                      ) : (
                        <>
                          A reasonable starting point is{' '}
                          <strong className="text-gray-200">
                            {rupees(feeHint.suggested_min)}–{rupees(feeHint.suggested_max)}
                          </strong>{' '}
                          <span className="text-gray-500">
                            — a guide, not yet based on what actually gets taken around here
                          </span>
                        </>
                      )}
                    </p>
                    {Number(fee) > 0 && Number(fee) < Number(feeHint.suggested_min) && (
                      <p className="text-xs text-[#FF9933]">
                        {rupees(Number(fee))} is under that. Runners will still see it — under-priced
                        errands usually just sit until they expire.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-gray-500 mt-1.5">A runner can counter this before taking it.</p>
                )}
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

            {/* When. One tap each, because a datetime picker asks someone to think in wall-clock
                time about a job they think about as "now-ish". */}
            <div>
              <span className="block text-sm font-medium text-gray-300 mb-1.5">When do you need it?</span>
              <div className="flex flex-wrap gap-2">
                {URGENCY_CHOICES.map((u) => (
                  <button
                    key={u.key} type="button" onClick={() => setUrgency(u.key)}
                    aria-pressed={urgency === u.key}
                    className={`text-sm font-semibold px-3.5 py-2 rounded-xl transition-colors ${
                      urgency === u.key
                        ? 'bg-[#FF9933]/15 text-[#FF9933] ring-1 ring-[#FF9933]/40'
                        : 'bg-[#0f0f0f] border border-[#2a2a2a] text-gray-400 hover:text-white'
                    }`}
                  >
                    {u.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-1.5 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 flex-shrink-0" />
                {URGENCY_CHOICES.find((u) => u.key === urgency)?.hint
                  || 'The soonest deadlines sit at the top of every runner\u2019s feed.'}
              </p>
            </div>

            {/* Who pays the shop. Only asked when there IS a shop — on a goods-free errand it is
                a question about nothing, and every runner can already take those. */}
            {Number(goods || 0) > 0 && (
              <div className="rounded-2xl border border-[#2a2a2a] bg-[#0f0f0f]/40 p-4 sm:p-5">
                <label htmlFor="errand-prepaid" className="flex items-start gap-3 cursor-pointer">
                  <input
                    id="errand-prepaid" type="checkbox" checked={prepaid}
                    onChange={(e) => setPrepaid(e.target.checked)}
                    className="mt-1 w-4 h-4 accent-[#FF9933] flex-shrink-0"
                  />
                  <span>
                    <span className="block text-sm font-medium text-white">
                      I&apos;ll pay the shop myself
                    </span>
                    <span className="block text-xs text-gray-400 mt-1">
                      They call you from the till and you send the money to the shop — or you order
                      and pay online and they just collect it.
                    </span>
                  </span>
                </label>
                <p className={`text-xs mt-3 flex items-start gap-1.5 ${prepaid ? 'text-teal-300' : 'text-gray-500'}`}>
                  <Store className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  {prepaid
                    ? `Because your runner never holds your ${rupees(Number(goods))}, every verified runner can take this — not just the experienced ones.`
                    : `Your runner will be handling ${rupees(Number(goods))} of your money, so only runners whose tier covers that can take it. Paying the shop yourself opens it to everyone.`}
                </p>
              </div>
            )}

            {/* ONE location, because the system only ever asks one question of it: who is near
                enough to tell? dispatch_errand_wave anchors on a SINGLE point, so the A → B pair
                this form used to collect fed nothing — three extra fields for a signal that was
                averaged away before it reached a query.

                And Saathi is not a courier. "Queue at the passport office", "pay my electricity
                bill", "collect a prescription" have one location and no second stop at all; an
                A → B structure imposed a delivery shape on the majority case. A destination, when
                there is one, is a DETAIL of the job — it lives in the details, where the runner
                already reads it before accepting (runner/page.tsx renders `description` in the
                feed) and where the counter-offer covers the rest: someone who reads "…then drop it
                in Thane" and thinks ₹60 is light asks for more before taking it.

                The trade, stated: the feed loses "400053 → 400063", the glance that let a runner
                judge trip length without reading prose. Distance, fee and description are all on
                the same row, so it is a read rather than a loss — but it is a read. */}
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#0f0f0f]/40 p-4 sm:p-5">
              <ErrandLocation
                title="Where do you need someone?"
                hint="This is the only thing we use to find runners near you. Where it goes afterwards — a floor, a gate, who to ask for — belongs in the details above."
                addressId="errand-pickup" pincodeId="errand-pincode" pincodeAriaLabel="Pincode"
                locateLabel="Use my location"
                locateBenefit=" — reaches the runners closest to you"
                address={pickup} onAddress={setPickup} addressRequired
                addressPlaceholder="Flat 402, Sunrise Apartments, Malad West — near the Shell pump"
                fix={pickupFix} onFix={setPickupFix}
                pincode={pincode} onPincode={setPincode}
                autoLocate
              />

              {/* The reveal rule, said where the address is being typed rather than in a policy
                  page — and worth restating now that a precise fix is collected. */}
              <p className="text-xs text-gray-500 mt-4 flex items-start gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
                Runners are matched by distance, but see only the pincode — never your address or
                your exact location — until one of them takes the errand. It then goes to that
                person alone.
              </p>
            </div>

            {/* Only when we have none. A customer who has already given us one is not asked
                again — a form that re-asks for what it knows reads as a form that is not paying
                attention. */}
            {myPhone === '' && (
              <div className="rounded-2xl border border-[#2a2a2a] bg-[#0f0f0f]/40 p-4 sm:p-5">
                <label htmlFor="errand-phone" className="block text-sm font-medium text-gray-300 mb-1.5">
                  Your mobile number
                </label>
                <div className="flex items-center gap-2 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 focus-within:border-[#FF9933]/50 max-w-xs">
                  <Phone className="w-3.5 h-3.5 text-gray-500 flex-shrink-0" />
                  <span className="text-gray-500 text-sm">+91</span>
                  <input
                    id="errand-phone" value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)}
                    inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210"
                    className="flex-1 min-w-0 bg-transparent text-white text-sm placeholder-gray-600 focus:outline-none"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-2 flex items-start gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
                  There is no chat on an errand, so this is how your runner asks you something —
                  a shop shut, a price different from the estimate. It goes to the one runner who
                  takes this errand, and stops being shared once it is settled.
                </p>
              </div>
            )}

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
          {(() => {
            /* In-flight first; finished ones fold away so a long history doesn't bury the errand
               that needs you now. */
            const DONE = ['settled', 'cancelled', 'expired'];
            const active = errands.filter((e) => !DONE.includes(e.status));
            const past = errands.filter((e) => DONE.includes(e.status));
            const shown = showPast ? [...active, ...past] : active;
            return errands.length === 0 ? (
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-10 text-center">
              <Footprints className="w-10 h-10 text-gray-700 mx-auto mb-3" />
              <p className="text-gray-400 mb-1">No errands yet.</p>
              <p className="text-sm text-gray-500">Post one and runners nearby will hear about it within seconds.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {active.length === 0 && !showPast && (
                <p className="text-sm text-gray-500">Nothing in progress right now.</p>
              )}
              {shown.map((e) => {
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
              {past.length > 0 && (
                <button
                  type="button" onClick={() => setShowPast((v) => !v)}
                  className="w-full rounded-xl border border-dashed border-[#2a2a2a] py-3 text-sm text-gray-400 hover:text-white hover:border-[#FF9933]/40 transition-colors"
                >
                  {showPast ? 'Hide past errands' : `Show past errands (${past.length})`}
                </button>
              )}
            </div>
          );
          })()}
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

'use client';

/* Where a runner gets paid, and how their customer reaches them.
 *
 * WHY THIS IS A BLOCKING CARD AND NOT A PROFILE SETTING. Saathi's money never touches Seva, so the
 * runner's UPI address is not a nicety — it is the entire settlement rail. accept_errand refuses
 * without one (20260908120000), so a runner with no UPI ID would otherwise meet a raw server error
 * on the one button the page exists for. This card is the server's rule, said before it bites.
 *
 * The phone is asked for in the same breath because it answers the other half of the same
 * question: an errand has no chat, and the runner's real channel when the shop is shut or the gate
 * is locked is a call. Both are revealed to the counterparty only while the errand is live.
 */

import { useState } from 'react';
import { Wallet, Phone, Loader2, CheckCircle2, ShieldCheck } from 'lucide-react';
import { saveMyPayoutDetails, prettyPhone, type PayoutDetails } from '@/lib/errands';

export function PayoutDetailsCard({
  details, onSaved, tone = 'prompt',
}: {
  details: PayoutDetails;
  onSaved: () => void;
  /* 'prompt' — something required is missing, so lead with why.
     'settings' — everything is on file; this is the quiet edit affordance. */
  tone?: 'prompt' | 'settings';
}) {
  const [upi, setUpi] = useState(details.upi_vpa ?? '');
  const [phone, setPhone] = useState(details.phone ?? '');
  const [open, setOpen] = useState(tone === 'prompt');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    const { error: err } = await saveMyPayoutDetails(upi.trim() || null, phone.trim() || null);
    setBusy(false);
    if (err) { setError(err); return; }
    onSaved();
    /* Always collapse, never `if (tone === 'settings')`. On a first save `tone` is still the
       'prompt' the parent rendered with — the refetch that flips it to 'settings' has not landed
       yet — so keying off it left the form sitting open over its own saved values. */
    setOpen(false);
  };

  if (!open) {
    return (
      <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-gray-300 inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            Customers pay you at <strong className="text-white">{details.upi_vpa}</strong>
          </p>
          {details.phone && (
            <p className="text-xs text-gray-500 mt-1 ml-6">
              They can call you on {prettyPhone(details.phone)} once they have taken you on.
            </p>
          )}
        </div>
        <button
          onClick={() => setOpen(true)}
          className="text-sm font-medium text-gray-400 hover:text-white transition-colors"
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <div className={`rounded-2xl border p-5 ${
      tone === 'prompt'
        ? 'border-[#FF9933]/40 bg-[#FF9933]/[0.06]'
        : 'border-[#2a2a2a] bg-[#161616]'
    }`}>
      <div className="flex items-start gap-3 mb-4">
        <Wallet className="w-5 h-5 text-[#FF9933] mt-0.5 flex-shrink-0" />
        <div>
          <p className="font-semibold text-white">
            {tone === 'prompt' ? 'Add your UPI ID to start taking errands' : 'How you get paid'}
          </p>
          <p className="text-sm text-gray-400 mt-1">
            Your customer pays you <strong className="text-gray-300">directly</strong> — what you
            spent, plus your fee. Seva never holds it, so we need somewhere to send them.
          </p>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="payout-upi" className="block text-sm font-medium text-gray-300 mb-1.5">
            Your UPI ID
          </label>
          <input
            id="payout-upi" value={upi} onChange={(e) => setUpi(e.target.value)}
            autoComplete="off" spellCheck={false} placeholder="name@okhdfcbank"
            className="w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50"
          />
          <p className="text-xs text-gray-500 mt-1.5">
            The one you use in GPay, PhonePe or Paytm.
          </p>
        </div>

        <div>
          <label htmlFor="payout-phone" className="block text-sm font-medium text-gray-300 mb-1.5">
            Your mobile number
          </label>
          <div className="flex items-center gap-2 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 focus-within:border-[#FF9933]/50">
            <Phone className="w-3.5 h-3.5 text-gray-500 flex-shrink-0" />
            <span className="text-gray-500 text-sm">+91</span>
            <input
              id="payout-phone" value={phone} onChange={(e) => setPhone(e.target.value)}
              inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210"
              className="flex-1 min-w-0 bg-transparent text-white text-sm placeholder-gray-600 focus:outline-none"
            />
          </div>
          <p className="text-xs text-gray-500 mt-1.5">
            So they can ask you something mid-errand.
          </p>
        </div>
      </div>

      {error && (
        <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 mt-4">
          {error}
        </p>
      )}

      <p className="text-xs text-gray-500 mt-4 flex items-start gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
        Neither is public. They go to one customer at a time, only after you take their errand, and
        stop being shared the moment it is settled.
      </p>

      <div className="flex flex-wrap items-center gap-3 mt-4">
        <button
          onClick={save} disabled={busy || !upi.trim()}
          className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
          Save
        </button>
        {tone === 'settings' && (
          <button
            onClick={() => { setOpen(false); setError(null); }}
            className="text-sm font-medium text-gray-500 hover:text-white transition-colors"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

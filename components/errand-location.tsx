'use client';

import { useEffect, useRef, useState } from 'react';
import { MapPin, Navigation, Loader2, X, Crosshair, AlertTriangle } from 'lucide-react';
import {
  accuracyVerdict, isPincode, requestBrowserLocation, resolvePincode,
  type AccuracyVerdict,
} from '@/lib/matching';

/* ONE END of an errand: where you are, then what to call it, then the fallback.
 *
 * ── THE ORDER IS THE ARGUMENT ───────────────────────────────────────────────────────────────
 * Device fix → address → pincode, top to bottom. The address is for the RUNNER, after they
 * accept; it is prose and no database can rank from it. The fix is what decides WHO EVEN HEARS
 * about the errand, at a 5 km first rung. Asking for the prose first put the ranking input third
 * on a form most people abandon after the fields they think are required.
 *
 * ── WHY THE SAME COMPONENT SERVES BOTH STOPS ────────────────────────────────────────────────
 * An A → B errand is posted from whichever end the customer is standing at — "collect my parcel
 * from the Apollo and bring it to my office" is written at the office. Giving the button to the
 * pickup alone left half of two-stop customers unable to hand us a position at all.
 *
 * 🔴 But nobody is in two places, so the two ends are MUTUALLY EXCLUSIVE. This component reports
 * a fix upward and the parent clears the other end — enforced there rather than here, because a
 * component that owns one end cannot see the other and should not pretend to.
 *
 * ── AND THE PREFERENCE IS STILL GRADED ──────────────────────────────────────────────────────
 * A desktop or VPN fix can land tens of km out, which is worse than the pincode it replaced.
 * accuracyVerdict() scores every fix and a poor one is said out loud and pushed back to the
 * pincode. "Prefer GPS" is only true while the GPS is actually better.
 */

export type ErrandFix = { lat: number; lng: number; accuracyM: number | null };

export default function ErrandLocation({
  title, hint, addressId, pincodeId, pincodeAriaLabel, locateLabel, locateBenefit,
  address, onAddress, addressPlaceholder, addressRequired = false,
  fix, onFix, pincode, onPincode, autoLocate = false, takesPinFrom, variant = 'primary',
}: {
  title: string;
  hint?: string;
  addressId: string;
  pincodeId: string;
  /** ui-check-saathi finds these fields by aria-label — 'Pincode' / 'Drop pincode'. Keep stable. */
  pincodeAriaLabel: string;
  locateLabel: string;
  locateBenefit?: string;
  address: string;
  onAddress: (next: string) => void;
  addressPlaceholder: string;
  addressRequired?: boolean;
  fix: ErrandFix | null;
  onFix: (next: ErrandFix | null) => void;
  pincode: string;
  onPincode: (next: string) => void;
  /** Silent prefill when the permission is ALREADY granted. Only the primary end sets this —
   *  auto-pinning one stop of a two-stop errand would be a guess about where the customer is. */
  autoLocate?: boolean;
  /** Named for the note we show when taking the pin moves it off the other stop. */
  takesPinFrom?: string;
  /* A one-stop errand has one location, so its button is THE primary action and is filled. Two
     stops means two of these plus a filled "Post the errand" — three saffron blocks stacked, all
     shouting equally, for a choice where only one can win. Outlined there: still first in its
     section, still obviously a button, no longer competing with its twin. */
  variant?: 'primary' | 'outline';
}) {
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pinNote, setPinNote] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<AccuracyVerdict | null>(null);
  const [blocked, setBlocked] = useState(false);
  const prefilled = useRef(false);

  // Read the permission WITHOUT asking, so a blocked site points at the browser control instead
  // of offering a button that fails silently every time it is pressed.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
        if (alive && status) setBlocked(status.state === 'denied');
      } catch { /* Safari has no permissions API for geolocation — assume askable */ }
    })();
    return () => { alive = false; };
  }, []);

  /* Already granted? Take it silently. Never PROMPT from here: in Chrome a dismissed permission
     is sticky per-origin, and a prompt fired before the customer has typed anything is the one
     people reflexively wave away — costing GPS for this site more or less permanently. */
  useEffect(() => {
    if (!autoLocate || prefilled.current || fix) return;
    prefilled.current = true;
    (async () => {
      try {
        const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
        if (status?.state !== 'granted') return;
      } catch { return; }
      const pos = await requestBrowserLocation();
      if ('error' in pos) return;            // silent: they never asked for this
      setVerdict(accuracyVerdict(pos.accuracyM));
      onFix({ lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLocate]);

  const useMyLocation = async () => {
    setLocating(true);
    setNote(null);
    const pos = await requestBrowserLocation();
    setLocating(false);
    if ('error' in pos) {
      setNote(pos.error);
      setVerdict(null);
      onFix(null);
      try {
        const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
        setBlocked(status?.state === 'denied');
      } catch { /* ignore */ }
      return;
    }
    const v = accuracyVerdict(pos.accuracyM);
    setVerdict(v);
    setNote(v.nudge);                         // a bad fix is reported, not buried
    onFix({ lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM });
  };

  /* Check the pincode against real supply BEFORE submit. post_errand refuses an errand it cannot
     place anywhere, and learning that from a red box after pressing "Post" is a worse way to find
     out than a grey line under the field you are still standing in. */
  const checkPincode = async (value: string) => {
    const pin = value.trim();
    setPinNote(null);
    if (!pin || !isPincode(pin)) return;
    setResolving(true);
    const hit = await resolvePincode(pin);
    setResolving(false);
    if (!hit) setPinNote(`We can't place ${pin} yet — the location button above is the surer route.`);
    else if (hit.granularity === 'district') {
      setPinNote(`${pin} resolves only to the wider ${pin.slice(0, 3)} area — your location would be far more exact.`);
    }
  };

  const toneClass = verdict?.tone === 'good' ? 'text-[#22c55e]'
    : verdict?.tone === 'poor' ? 'text-amber-400' : 'text-gray-400';

  return (
    <div>
      <p className="block text-sm font-medium text-gray-300 mb-1.5">{title}</p>
      {hint && <p className="text-xs text-gray-500 mb-2.5">{hint}</p>}

      {/* FIRST. type="button" is load-bearing — this lives inside the post-errand form, where a
          bare <button> defaults to submit and would post the errand on the first click. */}
      <button
        type="button"
        onClick={useMyLocation}
        disabled={locating}
        className={`w-full flex items-center justify-center gap-2.5 rounded-xl px-4 py-3 text-sm font-semibold
                    transition-colors disabled:opacity-60 ${
          fix
            ? 'bg-[#22c55e]/10 text-[#22c55e] border border-[#22c55e]/40 hover:bg-[#22c55e]/15'
            : variant === 'outline'
              ? 'border border-[#FF9933]/50 text-[#FF9933] hover:bg-[#FF9933]/10'
              : 'bg-[#FF9933] text-white hover:bg-[#e8872e] shadow-lg shadow-[#FF9933]/20'
        }`}
      >
        {locating
          ? <><Loader2 className="w-4 h-4 animate-spin" />Finding you…</>
          : fix
            ? <><Crosshair className="w-4 h-4" />Pinned to your location{verdict && <span className={`font-normal ${toneClass}`}>· {verdict.label}</span>}</>
            : <><Navigation className="w-4 h-4" />{locateLabel}{locateBenefit && <span className={`font-normal hidden sm:inline ${variant === 'outline' ? 'text-[#FF9933]/70' : 'text-white/80'}`}>{locateBenefit}</span>}</>}
      </button>

      {fix && (
        <button
          type="button"
          onClick={() => { onFix(null); setVerdict(null); setNote(null); }}
          className="mt-1.5 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-white transition-colors"
        >
          <X className="w-3 h-3" />clear this pin
        </button>
      )}

      {takesPinFrom && !fix && (
        <p className="text-xs text-gray-500 mt-1.5">
          You are in one place — pinning this moves the pin off {takesPinFrom}.
        </p>
      )}

      {blocked && !fix && (
        <p className="text-xs text-amber-400/90 mt-2 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          Location is blocked for this site. Allow it from the padlock in your browser bar, or use
          the pincode below.
        </p>
      )}

      {note && (
        <p className="text-xs text-gray-400 mt-2 flex items-start gap-1.5">
          <MapPin className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-gray-500" />{note}
        </p>
      )}

      {/* SECOND: the words a human needs to actually find the place. */}
      <input
        id={addressId} value={address} onChange={(e) => onAddress(e.target.value)}
        required={addressRequired} placeholder={addressPlaceholder}
        className="mt-3 w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50"
      />

      {/* THIRD, and not shrunken to make the point. Making the fallback tiny would punish exactly
          the people who have to use it — desktop, denied permission, a locked-down device. */}
      <div className="mt-2.5 flex items-center gap-3">
        <label htmlFor={pincodeId} className="text-sm text-gray-400">
          {fix ? 'Pincode (optional)' : 'Pincode'}
        </label>
        <div className="relative">
          <input
            id={pincodeId} value={pincode}
            onChange={(e) => { onPincode(e.target.value.replace(/\D/g, '')); setPinNote(null); }}
            onBlur={(e) => { void checkPincode(e.target.value); }}
            inputMode="numeric" maxLength={6} placeholder="400064" aria-label={pincodeAriaLabel}
            className="w-28 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-3 py-2 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50"
          />
          {resolving && <Loader2 className="w-4 h-4 animate-spin text-gray-500 absolute right-2.5 top-1/2 -translate-y-1/2" />}
        </div>
      </div>

      {pinNote && (
        <p className="text-xs text-amber-400/90 mt-2 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{pinNote}
        </p>
      )}
    </div>
  );
}

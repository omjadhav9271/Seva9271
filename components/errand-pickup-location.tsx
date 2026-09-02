'use client';

import { useEffect, useRef, useState } from 'react';
import { MapPin, Navigation, Loader2, X, Crosshair, AlertTriangle, ShieldCheck } from 'lucide-react';
import {
  accuracyVerdict, isPincode, requestBrowserLocation, resolvePincode,
  type AccuracyVerdict,
} from '@/lib/matching';

/* Where the errand STARTS — the position Saathi dispatches from.
 *
 * ── WHY THIS IS NOT <SearchLocation /> ──────────────────────────────────────────────────────
 * They look alike and they are not interchangeable, in two ways that matter:
 *
 *   1. The pincode is CONSUMED there and KEPT here. SearchLocation turns a pincode into
 *      coordinates and throws the string away — a search origin has no other job. An errand's
 *      pincode has a second life as the coarse public label a runner reads before accepting
 *      (errand_location, 20260829120000), so it has to survive as a submitted field even when
 *      GPS already gave us a better position.
 *   2. Its "we do cover: 560034 · Bengaluru (92)" suggestions count PROVIDERS of every category.
 *      Offering those here would answer "can a runner reach me?" with a tally of plumbers.
 *
 * What the two do share — the geolocation call, the accuracy verdict, the pincode resolver — is
 * shared properly, through lib/matching, rather than by making one component serve two contracts.
 *
 * ── THE DEVICE FIX IS PRIMARY, AND EARNS IT ─────────────────────────────────────────────────
 * Dispatch wave 1 reaches 5 km (20260830120000). A pincode is a 2-5 km locality, so ranking that
 * wave from one is close to ranking it from nothing; a device fix is typically 100-200 m. Hence
 * the full-width filled button on top and the pincode underneath.
 *
 * 🔴 The preference is still checked rather than assumed. A desktop browser geolocates by WiFi/IP
 * and a VPN can put that call tens of kilometres out — worse than the pincode it replaced — so
 * accuracyVerdict() grades every fix and a poor one is SAID OUT LOUD and nudged back to the
 * pincode. "Always prefer GPS" is only true while the GPS is actually better.
 */

export type PickupFix = { lat: number; lng: number; accuracyM: number | null };

export default function ErrandPickupLocation({ fix, onFix, pincode, onPincode }: {
  fix: PickupFix | null;
  onFix: (next: PickupFix | null) => void;
  pincode: string;
  onPincode: (next: string) => void;
}) {
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pinNote, setPinNote] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<AccuracyVerdict | null>(null);
  const [blocked, setBlocked] = useState(false);
  const prefilled = useRef(false);

  // Read the permission WITHOUT asking, so a blocked site can point at the browser control
  // instead of offering a button that fails silently every time it is pressed.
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

  /* Already granted? Take the fix silently. Never PROMPT from here: in Chrome a dismissed
     permission is sticky per-origin, and a prompt that appears before the customer has typed
     anything is the one people reflexively wave away — costing GPS for this site more or less
     permanently. You get one ask; spend it on a deliberate click. */
  useEffect(() => {
    if (prefilled.current || fix) return;
    prefilled.current = true;
    (async () => {
      try {
        const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
        if (status?.state !== 'granted') return;
      } catch { return; }
      const pos = await requestBrowserLocation();
      if ('error' in pos) return;              // silent: they never asked for this
      setVerdict(accuracyVerdict(pos.accuracyM));
      onFix({ lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    setNote(v.nudge);                          // a bad fix is reported, not buried
    onFix({ lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM });
  };

  /* Check the typed pincode against real supply BEFORE the form is submitted. post_errand refuses
     an errand it cannot place, and finding that out from a red box after pressing "Post" is a
     worse way to learn it than a grey line under the field you are still standing in. */
  const checkPincode = async (value: string) => {
    const pin = value.trim();
    setPinNote(null);
    if (!pin || !isPincode(pin)) return;
    setResolving(true);
    const hit = await resolvePincode(pin);
    setResolving(false);
    if (!hit) {
      setPinNote(`We can't place ${pin} yet — use your location above so runners can be matched to you.`);
      return;
    }
    if (hit.granularity === 'district') {
      setPinNote(`We can only place ${pin} to the wider ${pin.slice(0, 3)} area. Your location above would be far more exact.`);
    }
  };

  const toneClass = verdict?.tone === 'good' ? 'text-[#22c55e]'
    : verdict?.tone === 'poor' ? 'text-amber-400' : 'text-gray-400';

  return (
    <div className="mt-3">
      {/* PRIMARY. type="button" is load-bearing — this sits inside the post-errand form, and a
          bare <button> there defaults to submit and would post the errand on the first click. */}
      <button
        type="button"
        onClick={useMyLocation}
        disabled={locating}
        className="w-full flex items-center justify-center gap-2.5 rounded-xl px-4 py-3 text-sm font-semibold
                   bg-[#FF9933] text-white hover:bg-[#e8872e] transition-colors disabled:opacity-60
                   shadow-lg shadow-[#FF9933]/20"
      >
        {locating
          ? <><Loader2 className="w-4 h-4 animate-spin" />Finding you…</>
          : <><Navigation className="w-4 h-4" />Use my location<span className="font-normal text-white/80 hidden sm:inline">— reaches the runners closest to you</span></>}
      </button>

      {blocked && !fix && (
        <p className="text-xs text-amber-400/90 mt-2 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          Location is blocked for this site. Allow it from the padlock in your browser bar, or enter
          your pincode below.
        </p>
      )}

      {/* What is actually pinned, with the accuracy stated. "±120 m" is what turns "we use your
          location" from a claim into something the customer can check. */}
      {fix && (
        <p className="text-xs text-gray-400 mt-2 flex items-center gap-1.5 flex-wrap">
          <Crosshair className="w-3.5 h-3.5 text-[#FF9933]" />
          Pinned to <span className="text-white font-medium">your location</span>
          {verdict && <span className={toneClass}>· {verdict.label}</span>}
          <button
            type="button"
            onClick={() => { onFix(null); setVerdict(null); setNote(null); }}
            className="inline-flex items-center gap-1 text-gray-500 hover:text-white transition-colors"
          >
            <X className="w-3 h-3" />clear
          </button>
        </p>
      )}

      {note && (
        <p className="text-xs text-gray-400 mt-2 flex items-start gap-1.5">
          <MapPin className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-gray-500" />{note}
        </p>
      )}

      {/* SECOND, and not shrunken to make the point. Making the fallback tiny would punish exactly
          the people who have to use it — desktop, denied permission, a locked-down device — for a
          choice they never got to make. Order and the filled primary already say which we prefer.

          The aria-label stays "Pincode" alongside the visible label: ui-check-saathi locates this
          field by it, and both read the same, so there is nothing to conflict. */}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="errand-pincode" className="block text-sm font-medium text-gray-300 mb-1.5">
            {fix ? 'Pincode (optional)' : 'Or enter the pickup pincode'}
          </label>
          <div className="relative">
            <input
              id="errand-pincode" value={pincode}
              onChange={(e) => { onPincode(e.target.value.replace(/\D/g, '')); setPinNote(null); }}
              onBlur={(e) => { void checkPincode(e.target.value); }}
              inputMode="numeric" maxLength={6} placeholder="400064" aria-label="Pincode"
              className="w-32 bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-2.5 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50"
            />
            {resolving && <Loader2 className="w-4 h-4 animate-spin text-gray-500 absolute right-3 top-1/2 -translate-y-1/2" />}
          </div>
        </div>
      </div>

      {pinNote && (
        <p className="text-xs text-amber-400/90 mt-2 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{pinNote}
        </p>
      )}

      {/* The reveal rule, said where the address is being typed rather than in a policy page.
          Worth restating now that a precise fix is being collected: the coordinates are used to
          CHOOSE who hears, and are not shown to the people who hear. */}
      <p className="text-xs text-gray-500 mt-3 flex items-start gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-teal-400" />
        Runners are matched by distance, but see only the pincode — never your address or your
        exact location — until one of them takes the errand. It then goes to that person alone.
      </p>
    </div>
  );
}

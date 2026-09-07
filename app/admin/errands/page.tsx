'use client';

/* /admin/errands — the console could not see the only service that is live.
 *
 * WHY THIS PAGE EXISTS. Dispatch notified nobody for the entire life of the database, and no
 * screen anywhere would have shown it: the cron job reported success every minute while having no
 * effect, and the gap between "the job ran" and "a customer got a runner" had nothing watching it.
 * The number at the top left — errands nobody was ever told about — is the one that would have
 * read 100% on day one. It is first on the page for that reason.
 *
 * READ-ONLY. There is no reassign and no force-settle here, deliberately: those touch money Seva
 * does not hold and consent it does not have. See 20260911120000.
 */

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Footprints, Loader2, AlertTriangle, TrendingUp, Users, Wallet, Clock, ChevronRight,
  Receipt, Check,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAdminGuard } from '@/lib/admin';
import AdminNav from '@/components/admin-nav';
import {
  ERRAND_STATUS, rupees, fetchFeeLedger, settleRunnerFees,
  type ErrandStatus, type FeeLedgerRow,
} from '@/lib/errands';

type Health = {
  posted_total: number; open_now: number; in_flight: number; settled: number;
  expired_unfilled: number; cancelled_by_runner: number; cancelled_by_customer: number;
  fill_rate: number; median_accept_secs: number; never_told_anyone: number;
  fees_accrued: number; eligible_runners: number; runners_without_upi: number;
};

type Row = {
  id: string; title: string; status: ErrandStatus; errand_fee: number; goods_estimate: number;
  platform_fee: number | null; pickup_pincode: string | null;
  customer_name: string | null; runner_name: string | null;
  runners_told: number; waves_run: number; widest_radius_km: number;
  created_at: string; accepted_at: string | null; age_mins: number;
};

const FILTERS: { key: string | null; label: string }[] = [
  { key: null, label: 'All' },
  { key: 'posted', label: 'Looking' },
  { key: 'accepted', label: 'Assigned' },
  { key: 'in_progress', label: 'Under way' },
  { key: 'completed', label: 'Awaiting payment' },
  { key: 'settled', label: 'Settled' },
  { key: 'expired', label: 'Expired' },
  { key: 'cancelled', label: 'Cancelled' },
];

/** Seconds are the wrong unit for a human reading a dashboard; minutes with a floor are not. */
function duration(secs: number): string {
  if (!secs) return '—';
  if (secs < 90) return `${Math.round(secs)}s`;
  const m = Math.round(secs / 60);
  return m < 90 ? `${m} min` : `${(m / 60).toFixed(1)} hrs`;
}

export default function AdminErrandsPage() {
  const guard = useAdminGuard();
  const [health, setHealth] = useState<Health | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /* The collection half of accrue-and-settle. Seva is never in the payment path, so the fee is a
     debt the runner pays out of band — this is where an operator sees what is owed, sends the
     request to the UPI address beside it, and records what came back. */
  const [ledger, setLedger] = useState<FeeLedgerRow[]>([]);
  const [settling, setSettling] = useState<string | null>(null);
  const [refFor, setRefFor] = useState<string | null>(null);
  const [reference, setReference] = useState('');

  const load = useCallback(async (st: string | null, d: number) => {
    setLoading(true);
    const [h, l] = await Promise.all([
      supabase.rpc('admin_errand_health', { p_days: d }),
      supabase.rpc('admin_errand_list', { p_status: st, p_limit: 100, p_days: d }),
    ]);
    /* A failed read leaves the tile at "—" rather than 0. Telling an operator their fill rate is
       zero because a query died is worse than telling them nothing. */
    setHealth(h.error ? null : ((h.data?.[0] as Health) ?? null));
    setRows(l.error ? [] : ((l.data as Row[]) ?? []));
    setError(h.error?.message ?? l.error?.message ?? null);
    setLedger(await fetchFeeLedger());
    setLoading(false);
  }, []);

  useEffect(() => {
    if (guard !== 'ok') return;
    load(status, days);
  }, [guard, status, days, load]);

  if (guard !== 'ok') {
    return (
      <div className="min-h-screen bg-[#0d0d0d] pt-20 flex items-center justify-center text-gray-400">
        Checking access…
      </div>
    );
  }

  /* The silent-errand share is the headline, so it gets the severity treatment when it is bad.
     Everything else on this page is context for explaining it. */
  const silentPct = health && health.posted_total > 0
    ? Math.round((health.never_told_anyone / health.posted_total) * 100)
    : 0;
  const silentBad = silentPct >= 25;

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <div className="flex items-center gap-3 mb-2">
          <Footprints className="w-7 h-7 text-teal-400" />
          <h1 className="text-3xl font-black text-white">Errands</h1>
        </div>
        <p className="text-sm text-gray-400 mb-6">
          Saathi is the only live service, and this is whether it is working: are errands finding
          runners, and is anyone being told about them.
        </p>

        <AdminNav />

        <div className="flex flex-wrap items-center gap-2 mb-5">
          <span className="text-xs text-gray-500 mr-1">Last</span>
          {[1, 7, 30, 90].map((d) => (
            <button
              key={d} onClick={() => setDays(d)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full transition-colors ${
                days === d
                  ? 'bg-[#FF9933]/15 text-[#FF9933] ring-1 ring-[#FF9933]/30'
                  : 'bg-[#1a1a1a] text-gray-400 hover:text-white'
              }`}
            >
              {d === 1 ? '24 hrs' : `${d} days`}
            </button>
          ))}
        </div>

        {error && (
          <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 mb-5">
            {error}
          </p>
        )}

        {/* ── the two numbers that matter, then the supporting cast ───────────── */}
        <div className="grid sm:grid-cols-2 gap-3 mb-3">
          <div className={`rounded-2xl border p-5 ${
            silentBad ? 'border-red-500/40 bg-red-500/[0.06]' : 'border-[#2a2a2a] bg-[#161616]'
          }`}>
            <div className="flex items-start gap-3">
              <AlertTriangle className={`w-5 h-5 mt-0.5 flex-shrink-0 ${silentBad ? 'text-red-400' : 'text-gray-600'}`} />
              <div className="min-w-0">
                {/* "7" beside "78%" renders as 778% — two unrelated numbers touching. A ratio
                    says the same thing in one readable token, and the percentage moves into the
                    sentence where it has room to be labelled. */}
                <p className="text-3xl font-black text-white tabular-nums">
                  {health ? `${health.never_told_anyone} of ${health.posted_total}` : '—'}
                </p>
                <p className="text-sm font-semibold text-white mt-1">Nobody was ever told</p>
                <p className="text-xs text-gray-400 mt-1">
                  {health && health.posted_total > 0 && (
                    <strong className={silentBad ? 'text-red-300' : 'text-gray-300'}>
                      {silentPct}% of errands.{' '}
                    </strong>
                  )}
                  Every dispatch wave that ran reached zero runners. This is a supply or a matching
                  problem, never a fee problem — raising the price cannot help an errand nobody
                  heard about.
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5">
            <div className="flex items-start gap-3">
              <TrendingUp className="w-5 h-5 mt-0.5 flex-shrink-0 text-teal-400" />
              <div className="min-w-0">
                <p className="text-3xl font-black text-white">
                  {health ? `${health.fill_rate}%` : '—'}
                </p>
                <p className="text-sm font-semibold text-white mt-1">Fill rate</p>
                <p className="text-xs text-gray-400 mt-1">
                  Of {health?.posted_total ?? '—'} errands posted, the share that found a runner —
                  settled or still in flight. The number a marketplace lives or dies on.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#2a2a2a] border border-[#2a2a2a] rounded-2xl overflow-hidden mb-3">
          {[
            { icon: Clock, label: 'Median time to accept', value: health ? duration(health.median_accept_secs) : '—' },
            { icon: Users, label: 'Runners available', value: health ? String(health.eligible_runners) : '—',
              note: health && health.runners_without_upi > 0 ? `${health.runners_without_upi} cannot be paid yet` : null },
            { icon: Wallet, label: 'Fees accrued from runners', value: health ? rupees(health.fees_accrued) : '—',
              note: 'uncollected' },
            { icon: Footprints, label: 'Open right now', value: health ? String(health.open_now) : '—',
              note: health ? `${health.in_flight} in flight` : null },
          ].map(({ icon: Icon, label, value, note }) => (
            <div key={label} className="bg-[#161616] p-4">
              <Icon className="w-4 h-4 text-gray-600 mb-2" />
              <p className="text-xl font-black text-white tabular-nums">{value}</p>
              <p className="text-[11px] text-gray-500 mt-0.5 leading-tight">{label}</p>
              {note && <p className="text-[11px] text-[#FF9933] mt-1">{note}</p>}
            </div>
          ))}
        </div>

        {/* Cancellations told apart by who, because they mean opposite things: a runner dropping
            out is a supply-reliability signal, a customer calling off is demand changing its mind. */}
        {health && (health.cancelled_by_runner > 0 || health.cancelled_by_customer > 0 || health.expired_unfilled > 0) && (
          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-4 mb-8 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <span className="text-gray-400">
              <strong className="text-white">{health.cancelled_by_runner}</strong> handed back by runners
            </span>
            <span className="text-gray-400">
              <strong className="text-white">{health.cancelled_by_customer}</strong> called off by customers
            </span>
            <span className="text-gray-400">
              <strong className="text-white">{health.expired_unfilled}</strong> expired unclaimed
            </span>
          </div>
        )}

        {/* ── what Seva is owed ───────────────────────────────────────────────
            The revenue for the only live category, which until now existed solely as a column in
            `errands` that nothing read. A settlement covers EVERYTHING outstanding for that runner
            at that moment — partial settlement invites "which errands did this cover?", which
            nobody can answer later. Waiving is a recorded decision with a reason, not a missing
            row: a silent unbilled balance surfacing months later is worse than free. */}
        {ledger.length > 0 && (
          <section className="mb-8">
            <h2 className="text-sm font-bold text-white uppercase tracking-wide mb-1 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-[#FF9933]" /> Fees owed by runners
            </h2>
            <p className="text-xs text-gray-500 mb-4">
              Charged on the errand fee only, on settlement only. Seva is never in the payment path,
              so this is collected by sending a request to the runner&apos;s UPI address and
              recording what comes back.
            </p>
            <div className="space-y-2">
              {ledger.map((r) => {
                const owed = Number(r.outstanding);
                return (
                  <div key={r.runner_id} className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white">{r.business_name ?? 'A runner'}</p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {owed > 0
                            ? `${r.errand_count} errand${r.errand_count === 1 ? '' : 's'} outstanding`
                            : 'nothing outstanding'}
                          {' · '}{rupees(r.lifetime_settled)} collected of {rupees(r.lifetime_charged)} charged
                          {r.upi_vpa && <> · <span className="font-mono">{r.upi_vpa}</span></>}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 flex-shrink-0">
                        <span className={`text-lg font-black tabular-nums ${owed > 0 ? 'text-white' : 'text-gray-600'}`}>
                          {rupees(owed)}
                        </span>
                        {owed > 0 && refFor !== r.runner_id && (
                          <button
                            onClick={() => { setReference(''); setRefFor(r.runner_id); }}
                            className="rounded-xl px-4 py-2 text-xs font-semibold border border-[#2a2a2a] text-white hover:border-[#FF9933]/50 transition-colors"
                          >
                            Record payment
                          </button>
                        )}
                      </div>
                    </div>

                    {refFor === r.runner_id && (
                      <div className="mt-4 rounded-xl border border-[#2a2a2a] bg-[#111111] p-4 space-y-3">
                        <label htmlFor={`ref-${r.runner_id}`} className="block text-sm font-medium text-white">
                          UPI reference — or, if you are waiving it, why
                        </label>
                        <input
                          id={`ref-${r.runner_id}`} value={reference} autoFocus maxLength={140}
                          onChange={(e) => setReference(e.target.value)}
                          placeholder="e.g. UPI 4471203388, or: first month waived"
                          className="w-full rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] px-4 py-2.5 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]"
                        />
                        <p className="text-xs text-gray-500">
                          This marks all {rupees(owed)} across {r.errand_count} errand
                          {r.errand_count === 1 ? '' : 's'} as settled, and tells the runner.
                        </p>
                        <div className="flex flex-wrap gap-3">
                          <button
                            onClick={async () => {
                              setSettling(r.runner_id); setError(null);
                              const { error: err } = await settleRunnerFees(r.runner_id, 'collected', reference.trim() || undefined);
                              setSettling(null);
                              if (err) { setError(err); return; }
                              setRefFor(null); await load(status, days);
                            }}
                            disabled={settling === r.runner_id}
                            className="inline-flex items-center gap-2 saffron-btn rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                          >
                            {settling === r.runner_id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                            They paid it
                          </button>
                          <button
                            onClick={async () => {
                              if (!reference.trim()) { setError('A waiver needs a reason — it is a hole in the ledger otherwise.'); return; }
                              setSettling(r.runner_id); setError(null);
                              const { error: err } = await settleRunnerFees(r.runner_id, 'waived', reference.trim());
                              setSettling(null);
                              if (err) { setError(err); return; }
                              setRefFor(null); await load(status, days);
                            }}
                            disabled={settling === r.runner_id}
                            className="rounded-xl px-4 py-2 text-xs font-semibold border border-[#2a2a2a] text-gray-300 hover:text-white transition-colors disabled:opacity-60"
                          >
                            Waive it
                          </button>
                          <button
                            onClick={() => { setRefFor(null); setError(null); }}
                            className="text-xs font-medium text-gray-500 hover:text-white transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* ── the errands themselves ──────────────────────────────────────────── */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {FILTERS.map((f) => (
            <button
              key={f.label} onClick={() => setStatus(f.key)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full transition-colors ${
                status === f.key
                  ? 'bg-[#FF9933]/15 text-[#FF9933] ring-1 ring-[#FF9933]/30'
                  : 'bg-[#1a1a1a] text-gray-400 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="flex justify-center py-16">
            <Loader2 className="w-6 h-6 text-[#FF9933] animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-10 text-center text-gray-400">
            No errands in this view.
          </div>
        ) : (
          <div className="space-y-2">
            {rows.map((r) => {
              const s = ERRAND_STATUS[r.status];
              /* An open errand nobody was told about is the actionable row on this page, so it is
                 marked in the list too — a number at the top nobody can act on is a poster. */
              const silent = r.status === 'posted' && r.runners_told === 0;
              return (
                <Link
                  key={r.id} href={`/services/saathi/${r.id}`}
                  className={`flex items-center gap-4 rounded-2xl border p-4 transition-all group ${
                    silent ? 'border-red-500/30 bg-red-500/[0.04] hover:border-red-500/50'
                           : 'border-[#2a2a2a] bg-[#161616] hover:border-[#FF9933]/40'
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-white truncate">{r.title}</p>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${s.bg} ${s.text} whitespace-nowrap`}>
                        {s.label}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {r.customer_name ?? 'a customer'}
                      {r.runner_name ? ` → ${r.runner_name}` : ''}
                      {r.pickup_pincode ? ` · ${r.pickup_pincode}` : ''}
                      {' · '}{rupees(r.errand_fee)} fee
                      {Number(r.goods_estimate) > 0 ? ` · ${rupees(r.goods_estimate)} goods` : ''}
                    </p>
                    <p className={`text-xs mt-1 ${silent ? 'text-red-300' : 'text-gray-600'}`}>
                      {r.waves_run === 0
                        ? 'no dispatch wave has run'
                        : `${r.runners_told} told across ${r.waves_run} wave${r.waves_run === 1 ? '' : 's'}, out to ${r.widest_radius_km} km`}
                      {' · '}
                      {r.age_mins < 60 ? `${r.age_mins} min old` : `${Math.round(r.age_mins / 60)} hrs old`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-600 group-hover:text-[#FF9933] transition-colors flex-shrink-0" />
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

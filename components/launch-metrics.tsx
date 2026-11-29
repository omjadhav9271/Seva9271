'use client';

/* The five Saathi launch numbers on /admin (backlog F1). Definitions live in lib/metrics.ts. */

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { fetchLaunchMetrics } from '@/lib/admin';
import type { LaunchMetrics } from '@/lib/metrics';

const WINDOWS = [7, 30, 90, 365];

const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);

function duration(secs: number | null): string {
  if (secs === null) return '—';
  if (secs < 90) return `${Math.round(secs)} s`;
  if (secs < 5400) return `${Math.round(secs / 60)} min`;
  return `${(secs / 3600).toFixed(1)} h`;
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3">
      <p className="text-xs text-gray-500 mb-1">{label}</p>
      <p className="text-2xl font-black text-white">{value}</p>
      <p className="text-[11px] text-gray-500 mt-0.5">{sub}</p>
    </div>
  );
}

export default function LaunchMetricsPanel() {
  const [days, setDays] = useState(30);
  const [m, setM] = useState<LaunchMetrics | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let on = true;
    setM(null);
    setErr(null);
    fetchLaunchMetrics(days).then((r) => {
      if (!on) return;
      if ('error' in r) setErr(r.error); else setM(r.data);
    });
    return () => { on = false; };
  }, [days]);

  const peak = m ? Math.max(1, ...m.weekly.map((w) => w.posted)) : 1;
  const thisWeek = m?.weekly[m.weekly.length - 1];

  return (
    <section className="bg-[#161616] border border-[#2a2a2a] rounded-2xl p-5 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="font-semibold text-white">Launch numbers</h2>
          <p className="text-xs text-gray-500">Saathi only. Lab and test errands left out.</p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Time window">
          {WINDOWS.map((d) => (
            <button
              key={d} type="button" onClick={() => setDays(d)}
              className={`text-xs px-2.5 py-1 rounded-lg ${d === days ? 'bg-[#FF9933] text-white' : 'bg-[#1e1e1e] text-gray-400 hover:text-white'}`}
            >
              {d === 365 ? '1 year' : `${d} days`}
            </button>
          ))}
        </div>
      </div>

      {err ? (
        <p className="text-sm text-red-400">{err}</p>
      ) : !m ? (
        <Loader2 className="w-5 h-5 text-[#FF9933] animate-spin" />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-5">
            <Tile label="Errands this week" value={String(thisWeek?.posted ?? 0)} sub={`${m.errandsInWindow} in the last ${m.windowDays} days`} />
            <Tile label="Came back in 30 days" value={pct(m.repeat.rate)} sub={`${m.repeat.returned} of ${m.repeat.eligible} first-time customers`} />
            <Tile label="Runners active this week" value={pct(m.runners.rate)} sub={`${m.runners.activeThisWeek} of ${m.runners.approved} approved`} />
            <Tile label="Time until a runner accepts" value={duration(m.accept.medianSecs)} sub={`median of ${m.accept.samples}`} />
            <Tile label="Finished on Seva" value={pct(m.finished.rate)} sub={`${m.finished.settled} of ${m.finished.closed} accepted errands settled`} />
          </div>

          <p className="text-xs text-gray-500 mb-2">Errands posted per week (last 8 weeks) · settled in green</p>
          <div className="flex items-end gap-2 h-24" aria-label="Errands per week">
            {m.weekly.map((w) => (
              <div key={w.weekStart} className="flex-1 flex flex-col items-center gap-1 min-w-0" title={`Week from ${w.weekStart}: ${w.posted} posted, ${w.settled} settled`}>
                <div className="w-full flex items-end gap-0.5 h-16">
                  <div className="flex-1 bg-[#FF9933]/70 rounded-t" style={{ height: `${(w.posted / peak) * 100}%` }} />
                  <div className="flex-1 bg-[#22c55e]/70 rounded-t" style={{ height: `${(w.settled / peak) * 100}%` }} />
                </div>
                <span className="text-[10px] text-gray-500 truncate">{w.weekStart.slice(5)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

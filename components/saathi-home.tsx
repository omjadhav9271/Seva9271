'use client';

/* The signed-in home while Saathi is the only live service (lib/surface.ts).
 *
 * One job per person, in the order it matters to them:
 *   · everyone: post an errand, see the ones in flight and what happens next;
 *   · a runner: jobs they are on, errands waiting nearby, what they owe Seva;
 *   · an admin: the queues that need a person.
 * Every figure comes from an existing RLS-scoped read or RPC — nothing is computed or invented here.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import {
  fetchMyErrands, fetchMyRunnerId, fetchOpenErrands, fetchMyFeeBalance,
  ERRAND_STATUS, rupees, type ErrandRow, type FeeBalance,
} from '@/lib/errands';
import { fetchAdminBand, type AdminBand } from '@/lib/home';
import {
  Plus, ChevronRight, Bike, Footprints, FileCheck, AlertTriangle, ClipboardList,
  MessageSquareText, UserCheck, IndianRupee, Loader2,
} from 'lucide-react';

const PROMPTS = [
  'Collect a parcel',
  'Pick up medicines',
  'Pay a bill',
  'Stand in a queue',
  'Drop something off',
];

const OPEN: ErrandRow['status'][] = ['posted', 'accepted', 'in_progress', 'completed', 'disputed'];
const BAND = 4;

const firstName = (full: string | null | undefined) => (full ?? '').trim().split(/\s+/)[0] || 'there';
const newErrandHref = (title?: string) =>
  `/services/saathi?new=1${title ? `&title=${encodeURIComponent(title)}` : ''}`;

function Card({ children }: { children: React.ReactNode }) {
  return <div className="bg-[#161616] border border-[#2a2a2a] rounded-2xl p-5">{children}</div>;
}

function CardHead({ title, href, cta }: { title: string; href?: string; cta?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 mb-4">
      <h2 className="font-semibold text-white">{title}</h2>
      {href && cta && (
        <Link href={href} className="text-sm font-medium text-[#FF9933] hover:text-[#e8872e] flex items-center gap-1 whitespace-nowrap">
          {cta} <ChevronRight className="w-4 h-4" />
        </Link>
      )}
    </div>
  );
}

function ErrandLine({ e }: { e: ErrandRow }) {
  const s = ERRAND_STATUS[e.status];
  return (
    <Link
      href={`/services/saathi/${e.id}`}
      className="flex items-center justify-between gap-3 rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 hover:border-[#FF9933]/40 transition-colors"
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white truncate">{e.title}</p>
        <p className="text-xs text-gray-500 truncate">{s.hint}</p>
      </div>
      <div className="text-right flex-shrink-0">
        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${s.bg} ${s.text}`}>{s.label}</span>
        <p className="text-xs text-gray-500 mt-1">{rupees(e.errand_fee)} fee</p>
      </div>
    </Link>
  );
}

export default function SaathiHome() {
  const { user, profile } = useAuth();
  const isAdmin = profile?.role === 'admin';

  const [loading, setLoading] = useState(true);
  const [mine, setMine] = useState<ErrandRow[]>([]);
  const [runs, setRuns] = useState<ErrandRow[]>([]);
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [nearby, setNearby] = useState<number | null>(null);
  const [fees, setFees] = useState<FeeBalance | null>(null);
  const [admin, setAdmin] = useState<AdminBand | null>(null);

  useEffect(() => {
    if (!user) return;
    let on = true;
    (async () => {
      const [rows, rid] = await Promise.all([fetchMyErrands(), fetchMyRunnerId()]);
      if (!on) return;
      const open = rows.filter((e) => OPEN.includes(e.status));
      setMine(open.filter((e) => e.customer_id === user.id));
      setRuns(rid ? open.filter((e) => e.runner_id === rid) : []);
      setRunnerId(rid);
      setLoading(false);
      if (rid) {
        const [feed, bal] = await Promise.all([fetchOpenErrands(15, 30), fetchMyFeeBalance()]);
        if (!on) return;
        setNearby(feed.length);
        setFees(bal);
      }
    })();
    if (isAdmin) fetchAdminBand().then((b) => { if (on) setAdmin(b); });
    return () => { on = false; };
  }, [user, isAdmin]);

  const owed = Number(fees?.outstanding ?? 0);

  return (
    <div className="min-h-screen bg-[#0d0d0d]">
      <section className="relative pt-24 pb-8 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-0 left-0 w-[600px] h-[600px] bg-[#FF9933]/8 rounded-full blur-[120px]" />
          <div className="absolute bottom-0 right-0 w-[500px] h-[500px] bg-[#138808]/8 rounded-full blur-[120px]" />
        </div>
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 relative">
          <h1 className="text-3xl sm:text-4xl font-black text-white mb-2">
            Hi, <span className="text-[#138808]">{firstName(profile?.full_name)}</span>
          </h1>
          <p className="text-gray-400 mb-6">
            {isAdmin ? 'Here is what needs a person today.' : 'What do you need done today? Someone nearby can do it for you.'}
          </p>

          {!isAdmin && (
            <>
              <Link
                href={newErrandHref()}
                className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3.5 text-base font-semibold"
              >
                <Plus className="w-5 h-5" /> Post an errand
              </Link>
              <div className="flex items-center gap-2 flex-wrap mt-5">
                <span className="text-sm text-gray-500">Try:</span>
                {PROMPTS.map((p) => (
                  <Link
                    key={p}
                    href={newErrandHref(p)}
                    className="text-sm px-3 py-1.5 border border-[#2a2a2a] rounded-lg text-gray-300 hover:border-[#FF9933]/50 hover:text-[#FF9933] transition-colors"
                  >
                    {p}
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pb-16 space-y-5">
        {isAdmin && admin && (
          <Card>
            <CardHead title="Needs you" href="/admin" cta="Open admin" />
            <div className="grid sm:grid-cols-3 gap-3">
              <Link href="/admin/errands" className="flex items-center justify-between rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 hover:border-[#FF9933]/40">
                <span className="flex items-center gap-2 text-sm text-gray-300"><ClipboardList className="w-4 h-4 text-sky-400" /> Errands board</span>
                <ChevronRight className="w-4 h-4 text-gray-500" />
              </Link>
              <Link href="/admin/providers" className="flex items-center justify-between rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 hover:border-[#FF9933]/40">
                <span className="flex items-center gap-2 text-sm text-gray-300"><FileCheck className="w-4 h-4 text-[#FF9933]" /> Runner applications</span>
                <span className="text-lg font-black text-white">{admin.pendingApplications}</span>
              </Link>
              <Link href="/admin/disputes" className="flex items-center justify-between rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 hover:border-[#FF9933]/40">
                <span className="flex items-center gap-2 text-sm text-gray-300"><AlertTriangle className="w-4 h-4 text-[#ef4444]" /> Open disputes</span>
                <span className="text-lg font-black text-white">{admin.openDisputes}</span>
              </Link>
            </div>
          </Card>
        )}

        {!isAdmin && (
          <Card>
            <CardHead title="Your errands" href="/services/saathi" cta="See all" />
            {loading ? (
              <Loader2 className="w-5 h-5 text-[#FF9933] animate-spin" />
            ) : mine.length ? (
              <div className="space-y-2">{mine.slice(0, BAND).map((e) => <ErrandLine key={e.id} e={e} />)}</div>
            ) : (
              <p className="text-sm text-gray-400">
                Nothing in progress. Post an errand and runners near you hear about it within seconds.
              </p>
            )}
          </Card>
        )}

        {runnerId && (
          <Card>
            <CardHead title="Your runs" href="/services/saathi/runner" cta="Find errands" />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
              <div className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3">
                <p className="text-xs text-gray-500 mb-1">On now</p>
                <p className="text-lg font-black text-white">{runs.length}</p>
              </div>
              <Link href="/services/saathi/runner" className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 hover:border-teal-500/40">
                <p className="text-xs text-gray-500 mb-1">Waiting nearby</p>
                <p className="text-lg font-black text-white">{nearby ?? '—'}</p>
              </Link>
              <div className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3 col-span-2 sm:col-span-1">
                <p className="text-xs text-gray-500 mb-1">Seva fee due</p>
                <p className={`text-lg font-black ${owed > 0 ? 'text-[#FF9933]' : 'text-white'}`}>{fees ? rupees(owed) : '—'}</p>
              </div>
            </div>
            {runs.length > 0 && (
              <div className="space-y-2">{runs.slice(0, BAND).map((e) => <ErrandLine key={e.id} e={e} />)}</div>
            )}
          </Card>
        )}

        {!isAdmin && !runnerId && !loading && (
          <Link href="/become-provider" className="flex items-center justify-between gap-4 rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5 seva-card-hover">
            <span className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-full bg-teal-500/15 flex items-center justify-center"><Bike className="w-5 h-5 text-teal-400" /></span>
              <span>
                <span className="block font-semibold text-white">Earn by running errands</span>
                <span className="block text-sm text-gray-400">Pick the jobs you want, near where you are. Get paid directly by UPI.</span>
              </span>
            </span>
            <ChevronRight className="w-5 h-5 text-gray-500 flex-shrink-0" />
          </Link>
        )}

        {!isAdmin && (
          <Card>
            <CardHead title="How it works" />
            <ol className="grid sm:grid-cols-3 gap-4">
              {[
                { icon: MessageSquareText, t: 'Say what you need', d: 'Write the job, the fee you offer and a rough cost of anything to buy. Nothing is charged now.' },
                { icon: UserCheck, t: 'A runner nearby takes it', d: 'You see who they are and their record before they set off. Only they get your address.' },
                { icon: IndianRupee, t: 'Pay them by UPI, then rate', d: 'Pay what they spent plus the fee straight to them. Your rating follows them everywhere.' },
              ].map((s, i) => (
                <li key={s.t} className="rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="w-6 h-6 rounded-full bg-[#FF9933]/15 text-[#FF9933] text-xs font-bold flex items-center justify-center">{i + 1}</span>
                    <s.icon className="w-4 h-4 text-gray-400" />
                  </div>
                  <p className="text-sm font-semibold text-white mb-1">{s.t}</p>
                  <p className="text-xs text-gray-400 leading-relaxed">{s.d}</p>
                </li>
              ))}
            </ol>
            <Link href="/trust" className="mt-4 inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white">
              <Footprints className="w-3.5 h-3.5" /> How we check runners
            </Link>
          </Card>
        )}
      </section>
    </div>
  );
}

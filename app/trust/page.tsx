'use client';

/* /trust — the public "how trust works" page.
 *
 * WHY IT IS PUBLIC AND WHY IT IS NOT STATIC. Most of its readers have not signed up: somebody
 * deciding whether to run errands wants to know what they will be judged on and what it takes to
 * be trusted with ₹3,000 of a stranger's money, and a page behind sign-in cannot answer that. So
 * it reads `errand_review_dimensions` and `runner_tier_levels` — both anon-readable, neither
 * carrying a weight — rather than restating them in prose that drifts the first time a help text
 * is edited. See 20260901120000.
 *
 * 🔴 WHAT THIS PAGE DELIBERATELY DOES NOT SAY. It never publishes what each answer is worth, how
 * the review and operational halves are blended, the shrinkage prior, or the decay constant. That
 * is not coyness: a published weight stops being a measurement and becomes a target — a runner
 * optimises the number instead of the job, and a customer learns which complaint moves it most.
 * The page says what is measured and what the thresholds are, because those are the rules of the
 * game and people are entitled to them. The arithmetic behind the number stays ours, and the
 * `weight` column has no SELECT grant to any client role, so this page could not print it if it
 * tried.
 */

import { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  ShieldCheck, Star, TrendingUp, Lock, Users, Scale, EyeOff, ArrowRight, Wallet,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import {
  fetchReviewDimensions, fetchTierLadder, rupees, tierStyle,
  type ReviewDimension, type TierLevel,
} from '@/lib/errands';

const RULES: [string, string][] = [
  ['A rating needs a finished job',
   'You can only rate somebody you actually dealt with, after the errand is settled and the money has been confirmed. There is no way to buy, gift or farm a review.'],
  ['Neither of you sees the other first',
   'Both ratings unlock together, once you have both written one — so nobody can wait to see what you said and answer it. If one side never writes, the other appears after fourteen days.'],
  ['One rating per errand, per side',
   'You cannot rate somebody twice for the same job, up or down.'],
  ['It is the same reputation everywhere',
   'Errands feed the same engine as every other kind of work on Seva. Build a record running errands and it counts when you offer something else — it is your reputation, not a per-category badge.'],
  ['Recent work counts for more',
   'A bad month two years ago should not follow you forever, and a good year long past should not carry a bad one now.'],
  ['Volume is not the same as trust',
   'A handful of glowing ratings does not outrank a long, steady record. Early scores are held closer to the middle until there is enough evidence to be sure.'],
];

export default function TrustPage() {
  /* This is the one page AuthGate lets through, so it is the one page whose links have to think
     about it. Sending a signed-out reader to /services/saathi would bounce them straight back to
     sign-in — the dishonest signposting the navbar and footer already refuse to do. Signed out the
     invitation is to join; signed in it is to act. */
  const { user } = useAuth();
  const [dims, setDims] = useState<ReviewDimension[]>([]);
  const [ladder, setLadder] = useState<TierLevel[]>([]);

  useEffect(() => {
    fetchReviewDimensions().then(setDims);
    fetchTierLadder().then(setLadder);
  }, []);

  const forRunner = dims.filter((d) => d.direction === 'customer_to_provider');
  const forCustomer = dims.filter((d) => d.direction === 'provider_to_customer');

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      {/* Hero */}
      <section className="py-16 sm:py-20 bg-[#0a0a0a] border-b border-[#1e1e1e]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <ShieldCheck className="w-10 h-10 text-teal-400 mx-auto mb-4" />
          <h1 className="text-4xl sm:text-5xl font-black text-white mb-4">
            How trust works on <span className="text-[#138808]">Seva</span>
          </h1>
          <p className="text-gray-400 text-lg">
            Your reputation belongs to you, not to us. It is built from work you actually did, and
            it follows you across everything you do here.
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-16">
        {/* ── two different things ─────────────────────────────────────────── */}
        <section>
          <h2 className="text-2xl font-black text-white mb-2">Two things, not one</h2>
          <p className="text-gray-400 mb-6">
            People often mix these up. They measure different things and they move differently.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
              <Star className="w-5 h-5 text-[#FF9933] mb-3" />
              <h3 className="font-semibold text-white mb-2">Your score, 1 to 5</h3>
              <p className="text-sm text-gray-400">
                How well you did the work. It comes from what the people you worked with said, and
                from what actually happened — jobs finished, jobs cancelled, bills shown, disputes
                that went against you. Recent work counts for more than old work, so it can move
                both ways.
              </p>
            </div>
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
              <TrendingUp className="w-5 h-5 text-teal-400 mb-3" />
              <h3 className="font-semibold text-white mb-2">Your tier</h3>
              <p className="text-sm text-gray-400">
                How much of a stranger&apos;s money you can be trusted with. It needs a number of
                finished errands <em>and</em> a score above a floor — so a perfect score on two
                errands is not yet a track record, and a long track record with a sliding score
                does not hold.
              </p>
            </div>
          </div>
        </section>

        {/* ── what is measured ─────────────────────────────────────────────── */}
        <section>
          <h2 className="text-2xl font-black text-white mb-2">What you are rated on</h2>
          <p className="text-gray-400 mb-6">
            After a settled errand, both sides answer the same short set of questions. Nobody types
            an overall score — it is worked out from these answers.
          </p>

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
              <h3 className="font-semibold text-white mb-4 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#FF9933]" /> Customers rate runners on
              </h3>
              <dl className="space-y-4">
                {forRunner.map((d) => (
                  <div key={d.code}>
                    <dt className="text-sm font-medium text-gray-200">{d.label}</dt>
                    <dd className="text-xs text-gray-500 mt-0.5">{d.help}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
              <h3 className="font-semibold text-white mb-4 flex items-center gap-2">
                <Scale className="w-4 h-4 text-teal-400" /> Runners rate customers on
              </h3>
              <dl className="space-y-4">
                {forCustomer.map((d) => (
                  <div key={d.code}>
                    <dt className="text-sm font-medium text-gray-200">{d.label}</dt>
                    <dd className="text-xs text-gray-500 mt-0.5">{d.help}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-gray-500 mt-5 pt-4 border-t border-[#2a2a2a]">
                Yes, both ways. A customer who is unreachable, vague or slow to pay is a real cost
                to somebody&apos;s working day, and it shows.
              </p>
            </div>
          </div>
        </section>

        {/* ── the ladder ───────────────────────────────────────────────────── */}
        <section>
          <h2 className="text-2xl font-black text-white mb-2">The ladder</h2>
          <p className="text-gray-400 mb-6">
            On a Saathi errand the runner spends their own money and is paid back. The tier is how
            much they can be asked to lay out — earned, never bought.
          </p>

          <div className="overflow-x-auto rounded-2xl border border-[#2a2a2a] bg-[#161616]">
            <table className="w-full text-sm min-w-[34rem]">
              <thead>
                <tr className="border-b border-[#2a2a2a] text-left">
                  <th className="px-5 py-3 font-semibold text-gray-400">Tier</th>
                  <th className="px-5 py-3 font-semibold text-gray-400">Errands settled</th>
                  <th className="px-5 py-3 font-semibold text-gray-400">Score at least</th>
                  <th className="px-5 py-3 font-semibold text-gray-400">Can be trusted with</th>
                </tr>
              </thead>
              <tbody>
                {ladder.map((t) => {
                  const st = tierStyle(t.code);
                  return (
                    <tr key={t.code} className="border-b border-[#1e1e1e] last:border-0">
                      <td className="px-5 py-3">
                        <span className={`text-xs font-bold uppercase tracking-wide px-2.5 py-1 rounded-full ring-1 ${st.bg} ${st.text} ${st.ring}`}>
                          {t.label}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-gray-300">
                        {t.min_errands === 0 ? 'verified profile' : t.min_errands}
                      </td>
                      <td className="px-5 py-3 text-gray-300">
                        {Number(t.min_trust) === 0 ? '—' : Number(t.min_trust).toFixed(1)}
                      </td>
                      <td className="px-5 py-3 text-white font-medium">
                        {t.goods_limit === null ? 'no limit' : `up to ${rupees(t.goods_limit)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex items-start gap-3 rounded-2xl border border-[#2a2a2a] bg-[#161616] px-5 py-4">
            <Wallet className="w-4 h-4 text-teal-400 mt-0.5 flex-shrink-0" />
            <p className="text-sm text-gray-400">
              <strong className="text-white">Errands with nothing to buy have no limit at all.</strong>{' '}
              Dropping keys across town, standing in a queue, collecting a parcel — no money changes
              hands, so no tier is required. A new runner can start on those from day one.
            </p>
          </div>

          <p className="text-sm text-gray-500 mt-4">
            An errand above your limit is still shown to you, marked with what it would take —
            never quietly hidden.
          </p>
        </section>

        {/* ── the rules ────────────────────────────────────────────────────── */}
        <section>
          <h2 className="text-2xl font-black text-white mb-2">The rules we hold ourselves to</h2>
          <div className="space-y-3">
            {RULES.map(([title, body]) => (
              <div key={title} className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5">
                <h3 className="font-semibold text-white text-sm mb-1">{title}</h3>
                <p className="text-sm text-gray-400">{body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ── what we do not publish ───────────────────────────────────────── */}
        <section>
          <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            <h2 className="text-xl font-black text-white mb-3 flex items-center gap-2">
              <EyeOff className="w-5 h-5 text-gray-500" /> One thing we don&apos;t publish
            </h2>
            <p className="text-sm text-gray-400 mb-3">
              We tell you everything you are measured on, and every threshold you have to clear. We
              do not tell you how much each answer is worth in the arithmetic.
            </p>
            <p className="text-sm text-gray-400">
              That is deliberate, and it is not secrecy for its own sake. A published weight stops
              being a measurement and becomes a target: a runner would work the number instead of
              the job, and anyone with a grudge would learn exactly which answer moves it most. The
              people who lose from that are the ones doing the work properly. So the questions are
              yours to see; the formula behind the number is ours to keep.
            </p>
            <p className="text-sm text-gray-500 mt-3 flex items-start gap-2">
              <Lock className="w-4 h-4 mt-0.5 flex-shrink-0" />
              Nobody at Seva can hand-set a score either. It is computed from evidence, on a
              schedule — there is no button for it.
            </p>
          </div>
        </section>

        <div className="flex flex-wrap gap-4 justify-center pt-4">
          <Link
            href={user ? '/services/saathi' : '/auth/signup'}
            className="saffron-btn rounded-xl px-6 py-3 font-semibold text-sm"
          >
            {user ? 'Post an errand' : 'Join Seva'}
          </Link>
          <Link
            href={user ? '/become-provider' : '/auth/signin'}
            className="inline-flex items-center gap-2 border border-[#138808]/50 text-[#138808] hover:bg-[#138808]/10 rounded-xl px-6 py-3 font-semibold text-sm transition-all"
          >
            {user ? 'Run errands' : 'Sign in'} <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}

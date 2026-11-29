'use client';

/* The public front door (backlog C2): what a signed-out visitor sees at `/`.
 *
 * Every claim here is one the product already makes elsewhere and enforces in the database:
 * ID + live selfie checked by a person (/trust, /how-it-works), address revealed only on accept
 * (errand_location), money paid directly by UPI with Seva never holding it, a tier cap on how much
 * of a customer's money a runner can handle, and ratings both ways after a settled errand.
 * No city, no counts, no testimonials — nothing that is not true for the first visitor.
 */

import Link from 'next/link';
import {
  ArrowRight, BadgeCheck, Lock, IndianRupee, Star, Package, Pill, Receipt, Clock, Truck,
  MessageSquareText, UserCheck, Bike,
} from 'lucide-react';

const signupThen = (next: string) => `/auth/signup?next=${encodeURIComponent(next)}`;

const JOBS = [
  { icon: Package, label: 'Collect a parcel' },
  { icon: Pill, label: 'Pick up medicines' },
  { icon: Receipt, label: 'Pay a bill' },
  { icon: Clock, label: 'Stand in a queue' },
  { icon: Truck, label: 'Drop something off' },
];

const TRUST = [
  { icon: BadgeCheck, title: 'Checked by a person', body: 'Every runner shows a government photo ID and takes a live selfie. Someone on our team checks both before they can take anything.' },
  { icon: Lock, title: 'Your address stays private', body: 'Runners see the area and the distance. Only the one who takes your errand gets the address.' },
  { icon: IndianRupee, title: 'Your money never sits with us', body: 'You pay the runner directly by UPI. New runners can only be trusted with small amounts until they earn more.' },
  { icon: Star, title: 'Ratings that can’t be bought', body: 'Only someone you actually dealt with can rate you, and only after the errand is settled.' },
];

export default function Landing() {
  return (
    <div className="min-h-screen bg-[#0d0d0d]">
      <section className="relative pt-28 pb-16 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-0 left-0 w-[600px] h-[600px] bg-[#FF9933]/8 rounded-full blur-[120px]" />
          <div className="absolute bottom-0 right-0 w-[500px] h-[500px] bg-[#138808]/8 rounded-full blur-[120px]" />
        </div>
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 relative">
          <h1 className="text-4xl sm:text-6xl font-black text-white leading-tight max-w-3xl">
            Send someone <span className="text-[#FF9933]">you can trust</span>.
          </h1>
          <p className="text-lg text-gray-300 mt-5 max-w-2xl">
            Post an errand: a parcel, medicines, a bill, a queue. A verified runner near you picks it up,
            and you pay them directly by UPI.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 mt-8">
            <Link href={signupThen('/services/saathi?new=1')} className="inline-flex items-center justify-center gap-2 saffron-btn rounded-xl px-7 py-4 text-base font-semibold">
              Post an errand <ArrowRight className="w-5 h-5" />
            </Link>
            <Link href={signupThen('/become-provider')} className="inline-flex items-center justify-center gap-2 rounded-xl px-7 py-4 text-base font-semibold border border-[#138808]/50 text-[#22c55e] hover:bg-[#138808]/10 transition-colors">
              <Bike className="w-5 h-5" /> Earn as a runner
            </Link>
          </div>
          <p className="text-sm text-gray-500 mt-4">
            Free to join. Already have an account? <Link href="/auth/signin" className="text-[#FF9933] hover:underline">Sign in</Link>
          </p>

          <div className="flex flex-wrap gap-2 mt-10">
            {JOBS.map(({ icon: Icon, label }) => (
              <span key={label} className="inline-flex items-center gap-2 text-sm px-3 py-2 rounded-lg border border-[#2a2a2a] bg-[#161616] text-gray-300">
                <Icon className="w-4 h-4 text-[#FF9933]" /> {label}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pb-14">
        <h2 className="text-2xl font-black text-white mb-5">How it works</h2>
        <ol className="grid sm:grid-cols-3 gap-4">
          {[
            { icon: MessageSquareText, t: 'Say what you need', d: 'The job, the fee you offer, and roughly what anything will cost. Nothing is charged when you post.' },
            { icon: UserCheck, t: 'A runner nearby takes it', d: 'Runners closest to you hear first. You see who took it and their record before they set off.' },
            { icon: IndianRupee, t: 'Pay them, then rate', d: 'Pay what they spent plus the fee, straight to their UPI. Then you rate each other.' },
          ].map((s, i) => (
            <li key={s.t} className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#FF9933]/15 text-[#FF9933] text-sm font-bold flex items-center justify-center">{i + 1}</span>
                <s.icon className="w-5 h-5 text-gray-400" />
              </div>
              <p className="font-semibold text-white mb-1">{s.t}</p>
              <p className="text-sm text-gray-400 leading-relaxed">{s.d}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="bg-[#0a0a0a] border-y border-[#1e1e1e] py-14">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-2xl font-black text-white mb-2">Why you can trust a stranger</h2>
          <p className="text-gray-400 mb-6">Because the rules make trust something a runner has to earn.</p>
          <div className="grid sm:grid-cols-2 gap-4">
            {TRUST.map(({ icon: Icon, title, body }) => (
              <div key={title} className="flex gap-4 rounded-2xl border border-[#2a2a2a] bg-[#161616] p-5">
                <div className="w-10 h-10 rounded-xl bg-[#138808]/15 flex items-center justify-center flex-shrink-0">
                  <Icon className="w-5 h-5 text-[#22c55e]" />
                </div>
                <div>
                  <p className="font-semibold text-white mb-1">{title}</p>
                  <p className="text-sm text-gray-400 leading-relaxed">{body}</p>
                </div>
              </div>
            ))}
          </div>
          <Link href="/trust" className="inline-flex items-center gap-1.5 text-sm text-[#FF9933] hover:underline mt-5">
            The full rules <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </section>

      <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-14 grid sm:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <p className="text-xl font-black text-white mb-2">Need something done?</p>
          <p className="text-sm text-gray-400 mb-5">Post it in a minute. You only pay when it is done, and only the person who did it.</p>
          <Link href={signupThen('/services/saathi?new=1')} className="inline-flex items-center gap-2 saffron-btn rounded-xl px-5 py-3 text-sm font-semibold">
            Post an errand <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
        <div className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
          <p className="text-xl font-black text-white mb-2">Have a bike and spare hours?</p>
          <p className="text-sm text-gray-400 mb-5">Pick the errands you want near where you are. Customers pay you directly; your record goes with you.</p>
          <Link href={signupThen('/become-provider')} className="inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold border border-[#138808]/50 text-[#22c55e] hover:bg-[#138808]/10 transition-colors">
            Become a runner <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </section>
    </div>
  );
}

/* The shell every legal page shares.
 *
 * These pages are PUBLIC (see components/auth-gate.tsx) and that is not a detail: a person
 * deciding whether to sign up, an app store reviewer, and a payment partner all need to read them
 * without an account. A terms page behind a login is a terms page nobody agreed to.
 *
 * They are also written to be READ, not to be survived. Short sentences, the plain word rather
 * than the defined term, and the awkward parts said early rather than buried — on Saathi the
 * awkward part is that Seva never touches the money and therefore cannot refund it, which is
 * exactly the thing a customer must understand before they use it, not after.
 */

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

export const LEGAL_ENTITY = 'Seva Marketplace';
export const LEGAL_CONTACT = 'omjadhav9271@gmail.com';
/* Effective date is stamped in the page, not computed, so it does not silently claim to have been
   updated on a day nobody changed anything. */
export const LEGAL_UPDATED = '7 September 2026';

export function LegalPage({
  title, standfirst, children,
}: {
  title: string;
  standfirst: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <Link href="/" className="inline-flex items-center gap-2 text-sm text-gray-400 hover:text-white transition-colors mb-8">
          <ArrowLeft className="w-4 h-4" /> Back to Seva
        </Link>

        <h1 className="text-3xl sm:text-4xl font-black text-white mb-3">{title}</h1>
        <p className="text-gray-400 mb-2 max-w-2xl">{standfirst}</p>
        <p className="text-xs text-gray-600 mb-10">Last updated {LEGAL_UPDATED}</p>

        <div className="legal-body space-y-8">{children}</div>

        <div className="mt-14 pt-8 border-t border-[#2a2a2a]">
          <p className="text-sm text-gray-400">
            Questions about any of this, or a complaint about how we have handled your information:{' '}
            <a href={`mailto:${LEGAL_CONTACT}`} className="text-[#FF9933] hover:text-[#e8872e]">
              {LEGAL_CONTACT}
            </a>. We answer within 30 days, and usually much sooner.
          </p>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <Link href="/legal/terms" className="text-gray-400 hover:text-white transition-colors">Terms of Service</Link>
            <Link href="/legal/privacy" className="text-gray-400 hover:text-white transition-colors">Privacy Policy</Link>
            <Link href="/legal/safety" className="text-gray-400 hover:text-white transition-colors">Safety Guidelines</Link>
            <Link href="/trust" className="text-gray-400 hover:text-white transition-colors">How trust works</Link>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One numbered section. The heading carries the number so it can be cited in an email. */
export function Section({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-bold text-white mb-3">
        <span className="text-gray-600 font-mono text-sm mr-2">{n}</span>{title}
      </h2>
      <div className="space-y-3 text-[15px] leading-relaxed text-gray-300">{children}</div>
    </section>
  );
}

/** The parts people skim past and should not. */
export function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[#FF9933]/30 bg-[#FF9933]/[0.06] px-4 py-3 text-[15px] text-gray-200">
      {children}
    </div>
  );
}

export function Bullets({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="space-y-2 pl-1">
      {items.map((t, i) => (
        <li key={i} className="flex gap-2.5">
          <span className="text-[#FF9933] flex-shrink-0 mt-1.5 w-1 h-1 rounded-full bg-[#FF9933]" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

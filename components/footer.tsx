'use client';

/* Client-side only so it can read the signed-in role. The footer is otherwise static, and it was
   a server component until an admin browsing the site kept being invited to "Become a Provider"
   in the sitemap — item 17 fixed the navbar and missed this. Same rule as the navbar, applied in
   one place instead of two: an admin never books, never holds a balance and never applies.

   Presentation only. `role` is server-controlled and every admin surface re-checks it in RLS;
   hiding a link has never been the boundary. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { MapPin, Phone, Mail } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { fetchLiveCategories, categoryHref, type CategoryRow } from '@/lib/categories';
import { SAATHI_ONLY } from '@/lib/surface';

/* The services column is READ FROM THE DB, not written here (20260905120000).
   It used to be five hardcoded entries — Electrician, Plumbing, Home Cleaning, Tiffin, Tutoring —
   each pointing at `/services?category=<slug>`, a parameter /services has never read. So it was
   five links to the same page, advertising five trades that are not launched. Now it lists exactly the live categories and routes them through categoryHref(), the
   same function the directory tiles use, so a lead category lands on its own flow rather than a
   checkout. Switching the next service on from /admin/categories updates this column too. */

/* Item 22 — a link that goes somewhere unrelated is worse than one that admits it isn't built.
   Seven of these nine pointed at /how-it-works, so "Privacy Policy" quietly delivered the
   how-it-works page: the user cannot tell whether they misread the link or the site is broken,
   and there is nothing to signal which. Unbuilt destinations are now rendered as plain text with
   a "Soon" chip instead of links that misroute.

   ⚠️ Privacy Policy and Terms of Service are marked the same way, but they are NOT the same kind
   of gap: they are a legal requirement before public launch, not a nice-to-have. Flagged in
   /docs/Seva-Decisions-Log.md so the honest label here doesn't become a way to forget them. */

// 'Become a Provider' is split out rather than filtered by label — a string comparison against
// display copy silently stops working the day someone rewords the link.
/* Unbuilt pages (About, Careers, Press, Help Center) are left out rather than shown with a
   "Soon" chip: a list of things that don't exist yet tells a new user nothing useful. */
const company: FooterLink[] = [
  { label: 'How It Works', href: '/how-it-works' },
  /* A real destination, so it belongs here rather than under a "Soon" chip — and `public` because
     /trust is on AuthGate's list, so unlike every other link in this footer it still WORKS with no
     session. That flag is why it survives the signed-out filter below. */
  { label: 'How Trust Works', href: '/trust', public: true },
];

const becomeProvider: FooterLink = { label: SAATHI_ONLY ? 'Become a runner' : 'Become a Provider', href: '/become-provider' };

const support: FooterLink[] = [
  /* `public: true` matters as much as the href — these have to be readable WITHOUT an account.
     A terms page behind a login is a terms page nobody agreed to, and an app-store or
     payment-partner reviewer will not have credentials. Mirrored in components/auth-gate.tsx. */
  { label: 'Safety Guidelines', href: '/legal/safety', public: true },
  { label: 'Privacy Policy', href: '/legal/privacy', public: true },
  { label: 'Terms of Service', href: '/legal/terms', public: true },
];

type FooterLink = { label: string; href?: string; soon?: boolean; public?: boolean };

function FooterItem({ item }: { item: FooterLink }) {
  if (item.href) {
    return (
      <Link href={item.href} className="text-sm text-blue-200/70 hover:text-white transition-colors">
        {item.label}
      </Link>
    );
  }
  return (
    <span className="text-sm text-blue-200/40 inline-flex items-center gap-1.5 cursor-default" title={`${item.label} — coming soon`}>
      {item.label}
      <span className="text-[9px] font-semibold uppercase tracking-wide px-1 py-0.5 rounded bg-white/10 text-blue-200/50">
        Soon
      </span>
    </span>
  );
}

export default function Footer() {
  const { user, profile } = useAuth();
  const isAdmin = profile?.role === 'admin';
  const [services, setServices] = useState<CategoryRow[]>([]);

  /* Signed out this column is not rendered at all (see `signedOut` below), so there is nothing to
     fetch for. Skipping the request there also keeps the sign-in page from firing a query it will
     throw away on every load. */
  useEffect(() => {
    if (!user || isAdmin) return;
    let on = true;
    fetchLiveCategories().then((list) => { if (on) setServices(list); });
    return () => { on = false; };
  }, [user, isAdmin]);
  /* Signed out, every real link in this footer is gated — the five service links, How It Works,
     and Become a Provider — so each one would land the visitor back on the sign-in page they came
     from. Same rule as the navbar: drop them rather than signpost dishonestly.

     What survives is everything that is still TRUE without an account: who we are, where we are,
     how to contact us, the "Soon" entries — which are already plain text with a chip, not links,
     so they promise nothing they can't deliver — and any link explicitly marked `public`, which
     means AuthGate lets it through and it will render rather than bounce. */
  const signedOut = !user;
  const showServices = !signedOut && services.length > 0;
  // Insert it where it has always been (third), so the ordering doesn't shuffle for everyone else.
  const companyLinks = (isAdmin ? company : [...company.slice(0, 2), becomeProvider, ...company.slice(2)])
    .filter((c) => !signedOut || !c.href || c.public);

  return (
    <footer style={{ backgroundColor: '#0d1b4b' }}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        {/* Three columns without the services list, four with it — dropping that column without
            this would leave a hole in the grid rather than a tighter footer. Keyed on what is
            actually rendered, not just on `signedOut`: an admin never fetches the catalogue, and
            the list is empty for a beat on first paint. */}
        <div className={`grid grid-cols-1 md:grid-cols-2 gap-10 ${showServices ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
          {/* Brand */}
          <div>
            <Link href={user ? '/' : '/auth/signin'} className="flex items-center gap-2 mb-4">
              <span className="text-2xl">🙏</span>
              <span className="text-2xl font-bold text-white">Seva</span>
              <span className="text-2xl">🙏</span>
            </Link>
            <p className="text-blue-200/70 text-sm leading-relaxed mb-5">
              {SAATHI_ONLY
                ? 'Send a trusted person nearby to fetch, queue, pay or drop off for you. You pay them directly by UPI.'
                : 'Trusted local people for the jobs you need done, each with a reputation you can check.'}
            </p>
            {/* "Based in" is doing real work. An unlabelled pin reading "Bengaluru, Karnataka,
                India" is ambiguous about WHOSE location it is — a visitor in Pune reasonably reads
                it as the site's guess at where THEY are, which is exactly what the (now deleted)
                navbar location chip was pretending to know. This is the company's base, so say
                which one it is. "Bengaluru" is the city's official name (renamed 2014), not
                "Bangalore". */}
            <div className="flex items-center gap-2 text-sm text-blue-200/60">
              <MapPin className="w-4 h-4 text-blue-300 flex-shrink-0" />
              <span>Based in Bengaluru, Karnataka</span>
            </div>
          </div>

          {/* Services — the live catalogue, deep-linked. The whole column goes when there is no
              session to reach it with, and when the catalogue is empty or has not loaded: a
              heading over nothing is worse than a tighter footer. */}
          {showServices && (
            <div>
              <h3 className="text-white font-semibold mb-5">Services</h3>
              <ul className="space-y-3">
                {services.map((c) => (
                  <li key={c.slug}>
                    <Link href={categoryHref(c)} className="text-sm text-blue-200/70 hover:text-white transition-colors">
                      {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Company */}
          <div>
            <h3 className="text-white font-semibold mb-5">Company</h3>
            <ul className="space-y-3">
              {companyLinks.map((c) => (
                <li key={c.label}><FooterItem item={c} /></li>
              ))}
            </ul>
          </div>

          {/* Support */}
          <div>
            <h3 className="text-white font-semibold mb-5">Support</h3>
            <ul className="space-y-3 mb-5">
              {support.map((s) => (
                <li key={s.label}><FooterItem item={s} /></li>
              ))}
            </ul>
            {/* Real, reachable contact details. What was here before was neither: "+91 98765
                43210" is the stock placeholder number every Indian mockup uses, and
                "support@seva.com" is a domain this project does not own — so the one column
                promising help offered two ways to reach nobody.

                They are also LINKS now rather than plain text. On a phone, a support number you
                cannot tap is a number you have to memorise and retype. tel: and mailto: are not
                routes, so the auth gate never sees them and they work signed out — which is when
                someone locked out of their account most needs them.

                ⚠️ These are the owner's PERSONAL number and inbox, used deliberately as a stopgap
                so the footer stops lying. Swap them for a support desk before any public launch —
                they are in the git history from this commit on. */}
            <div className="space-y-2">
              <a href="tel:+918104996891" className="flex items-center gap-2 text-sm text-blue-200/70 hover:text-white transition-colors">
                <Phone className="w-4 h-4 text-blue-300 flex-shrink-0" />
                <span>+91 81049 96891</span>
              </a>
              <a href="mailto:omjadhav9271@gmail.com" className="flex items-center gap-2 text-sm text-blue-200/70 hover:text-white transition-colors break-all">
                <Mail className="w-4 h-4 text-blue-300 flex-shrink-0" />
                <span>omjadhav9271@gmail.com</span>
              </a>
            </div>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="mt-10 pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-sm text-blue-200/50">
            © {new Date().getFullYear()} Seva Marketplace Pvt. Ltd. All rights reserved.
          </p>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-[#FF9933]" />
            <span className="w-3 h-3 rounded-full bg-white" />
            <span className="w-3 h-3 rounded-full bg-[#138808]" />
            <span className="ml-2 text-xs text-blue-200/40">Proudly Indian</span>
          </div>
        </div>
      </div>
    </footer>
  );
}

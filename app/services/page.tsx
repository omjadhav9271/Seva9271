'use client';

/* /services — the catalogue of what Seva actually sells.
 *
 * WHAT THIS PAGE USED TO BE, AND WHY IT ISN'T. Until now /services and /providers were the same
 * page twice: both ranked providers through searchProvidersWidening(), both mounted SearchLocation
 * and SearchControls, both rendered the same card off the same fields, ~450 lines apart. Two tabs
 * that answer one question is a navigation that has to be guessed at rather than read.
 *
 * So the two questions are now split across the two routes. This one answers "what can I get?" —
 * the services on sale. /providers answers "who is near me?" and keeps every ranking control.
 *
 * ONE SERVICE AT A TIME (20260905120000). This grid then showed all 26 rows of
 * service_categories, of which exactly one — Saathi / Errand Runner — has a decided engagement
 * model and a built flow. The other 25 were a catalogue of intentions: a customer could click
 * "Water Tanker" and land in a booking flow for a trade Seva has not decided how to charge for.
 * The grid now shows only categories with `is_live`, and that column lives in the DB precisely so
 * the second service is an admin toggle on /admin/categories rather than an edit here.
 *
 * Everything on this page is therefore sized by the LIVE count, not written for one service: the
 * filter box appears when there is enough to filter, the aggregate line appears when there is an
 * aggregate worth stating, and the closing panel changes what it offers. Adding service #2 should
 * cost one toggle and no edits to this file.
 *
 * NOTE what hiding does NOT do: the 1,085 providers in unlaunched trades stay listed, searchable
 * and bookable on /providers, and every in-flight booking is untouched. This is a shop window,
 * not a switch.
 */

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { Search, Layers, ArrowRight, Users, Sparkles } from 'lucide-react';
import {
  fetchLiveCategories, fetchCategoryCounts, styleFor, categoryHref, providerCountLabel,
  type CategoryRow,
} from '@/lib/categories';

/* Below this many services, a search box is a control that can only ever filter a list you can
   already see whole — the dead-control problem this codebase keeps deleting. It comes back on its
   own when the catalogue grows. */
const FILTER_THRESHOLD = 7;

export default function ServicesPage() {
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let on = true;
    (async () => {
      const list = await fetchLiveCategories();
      if (!on) return;
      setCategories(list);
      setLoading(false);
      // Counts arrive after the grid so the page paints immediately; tiles show "—" until they land.
      const c = await fetchCategoryCounts();
      if (on) setCounts(c);
    })();
    return () => { on = false; };
  }, []);

  const showFilter = categories.length >= FILTER_THRESHOLD;

  /* Filtering rows already in memory — no query, no round trip. Matches the slug too, so typing
     "errand" finds Saathi / Errand Runner whichever half of the name someone remembers. */
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q || !showFilter) return categories;
    return categories.filter((c) => c.name.toLowerCase().includes(q) || c.slug.includes(q));
  }, [categories, filter, showFilter]);

  const totalProviders = useMemo(
    () => categories.reduce((sum, c) => sum + (counts[c.slug] ?? 0), 0),
    [categories, counts],
  );

  /* One service reads as a promise kept, not a thin catalogue — so say which one it is and why
     there is only one. Several read as a directory. The copy follows the data. */
  const subtitle = loading ? 'Loading the catalogue…'
    : categories.length === 0
      ? 'No service is open for booking just yet. Check back shortly.'
      : categories.length === 1
        ? `${categories[0].name} is Seva’s first service — live in Bengaluru today. We are adding one at a time, and each one only opens when it works end to end.`
        : `Every service on Seva${totalProviders > 0 ? ` — ${totalProviders.toLocaleString('en-IN')} verified people across ${categories.length} services` : ''}. Pick one to see who is near you.`;

  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      <div className="bg-[#0a0a0a] border-b border-[#1e1e1e] py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 mb-2">
            <Layers className="w-8 h-8 text-[#FF9933]" />
            <h1 className="text-3xl font-black text-white">Browse Services</h1>
          </div>
          <p className="text-gray-400 mb-6 max-w-3xl">{subtitle}</p>

          {showFilter && (
            <div className="max-w-md flex items-center gap-3 bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl px-4 py-3 focus-within:border-[#FF9933]/50 transition-colors">
              <Search className="w-5 h-5 text-gray-500 flex-shrink-0" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find a service — errands, plumber, tiffin…"
                aria-label="Filter services"
                className="flex-1 min-w-0 bg-transparent text-white placeholder-gray-500 text-sm focus:outline-none"
              />
            </div>
          )}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6 animate-pulse">
                <div className="w-14 h-14 rounded-full bg-[#1e1e1e] mb-4" />
                <div className="h-4 w-2/3 bg-[#1e1e1e] rounded mb-2" />
                <div className="h-3 w-1/3 bg-[#1e1e1e] rounded" />
              </div>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="text-center py-20">
            {filter ? (
              <>
                <p className="text-gray-400 mb-2">No service matches “{filter}”.</p>
                <button onClick={() => setFilter('')} className="text-sm font-medium text-[#FF9933] hover:text-[#e8872e] transition-colors">
                  Clear the filter
                </button>
              </>
            ) : (
              /* Not a decoration: if the catalogue read fails, fetchLiveCategories returns [] rather
                 than falling back to every category, so this is what a broken read looks like. It
                 has to say something true either way. */
              <p className="text-gray-400">Nothing is open for booking right now.</p>
            )}
          </div>
        ) : (
          /* Sized so ONE tile does not sit lost in a four-up grid it cannot fill. */
          <div className={`grid gap-4 ${
            shown.length === 1 ? 'grid-cols-1 max-w-md'
              : shown.length <= 3 ? 'grid-cols-2 sm:grid-cols-3'
                : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
          }`}>
            {shown.map((cat) => {
              const style = styleFor(cat.slug);
              const Icon = style.icon;
              return (
                <Link
                  key={cat.slug}
                  href={categoryHref(cat)}
                  className="group rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6 seva-card-hover flex flex-col"
                >
                  <div
                    className={`w-14 h-14 rounded-full bg-gradient-to-br ${style.gradient} flex items-center justify-center mb-4 transition-transform duration-300 group-hover:scale-110`}
                  >
                    <Icon className="w-7 h-7 text-white" />
                  </div>
                  <h2 className="font-semibold text-white text-sm mb-1 group-hover:text-[#FF9933] transition-colors">
                    {cat.name}
                  </h2>
                  <p className="text-xs text-gray-500 flex items-center gap-1.5 mt-auto pt-2">
                    <Users className="w-3.5 h-3.5" />
                    {providerCountLabel(cat.slug, counts[cat.slug])}
                  </p>
                </Link>
              );
            })}
          </div>
        )}

        {/* The closing panel follows the catalogue too. With one service, "not sure which trade you
            need?" is a question nobody is asking — so say what is coming instead. With several, the
            ranked list is the right onward step. */}
        {!loading && categories.length > 0 && (
          <div className="mt-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
            {categories.length === 1 ? (
              <>
                <div className="flex items-start gap-4">
                  <div className="w-10 h-10 rounded-full bg-[#FF9933]/15 flex items-center justify-center flex-shrink-0">
                    <Sparkles className="w-5 h-5 text-[#FF9933]" />
                  </div>
                  <div>
                    <p className="font-semibold text-white">More services are on the way</p>
                    <p className="text-sm text-gray-400">
                      We open one trade at a time so the people in it are properly verified before you meet them.
                    </p>
                  </div>
                </div>
                <Link href="/how-it-works" className="inline-flex items-center gap-2 rounded-xl border border-[#2a2a2a] px-6 py-3 text-sm font-semibold text-gray-300 hover:text-white hover:border-[#FF9933]/50 transition-colors self-start sm:self-auto whitespace-nowrap">
                  How Seva works <ArrowRight className="w-4 h-4" />
                </Link>
              </>
            ) : (
              <>
                <div>
                  <p className="font-semibold text-white">Not sure which trade you need?</p>
                  <p className="text-sm text-gray-400">See everyone near you and filter by distance, rating and availability.</p>
                </div>
                <Link href="/providers" className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3 text-sm font-semibold self-start sm:self-auto whitespace-nowrap">
                  Browse all providers <ArrowRight className="w-4 h-4" />
                </Link>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

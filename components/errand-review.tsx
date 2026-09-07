'use client';

/* Rating the other side of an errand.
 *
 * TWO THINGS THIS COMPONENT IS CAREFUL ABOUT.
 *
 * 1) IT ASKS ONLY ABOUT DIMENSIONS, NEVER FOR AN OVERALL SCORE. The star that ends up on the
 *    profile is computed server-side from these answers, weighted. Offering a fifth "overall"
 *    slider would let it disagree with its own components, and would put the number that actually
 *    matters in the hands of whoever is annoyed today.
 *
 * 2) EVERY DIMENSION CARRIES ITS QUESTION. "Honesty: 3/5" means nothing on its own; "Did they
 *    charge you what the bill said, and show it to you?" is a question a person can answer
 *    accurately. The labels and help text come from the DB, which is also where the WEIGHTS live —
 *    and those have no SELECT grant, so this component cannot render them even by accident.
 */

import { useState, useEffect } from 'react';
import { Star, Loader2, CheckCircle2 } from 'lucide-react';
import {
  fetchErrandReviewForm, submitErrandReview,
  type ReviewDimension,
} from '@/lib/errands';

export function ErrandReview({
  errandId, direction, onDone,
}: {
  errandId: string;
  direction: ReviewDimension['direction'];
  onDone: () => void;
}) {
  const [dims, setDims] = useState<ReviewDimension[]>([]);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Per ERRAND, not per direction: which questions apply depends on whether this runner actually
     handled the customer's money. The server owns that call — see fetchErrandReviewForm. */
  useEffect(() => { fetchErrandReviewForm(errandId).then(setDims); }, [errandId]);

  const complete = dims.length > 0 && dims.every((d) => scores[d.code] > 0);

  const submit = async () => {
    setBusy(true); setError(null);
    const { error: err } = await submitErrandReview(errandId, scores, comment.trim() || undefined);
    setBusy(false);
    if (err) { setError(err); return; }
    onDone();
  };

  if (dims.length === 0) return null;

  return (
    <section className="rounded-2xl border border-[#2a2a2a] bg-[#161616] p-6">
      <h2 className="font-semibold text-white mb-1">
        {direction === 'customer_to_provider' ? 'Rate your runner' : 'Rate your customer'}
      </h2>
      <p className="text-xs text-gray-500 mb-5">
        Neither of you sees the other&apos;s rating until you have both written one.
      </p>

      <div className="space-y-5">
        {dims.map((d) => (
          <div key={d.code}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label className="text-sm font-medium text-gray-200">{d.label}</label>
              {scores[d.code] ? (
                <span className="text-xs text-gray-500">{scores[d.code]} / 5</span>
              ) : null}
            </div>
            {/* the question, not just the noun */}
            <p className="text-xs text-gray-500 mt-0.5 mb-2">{d.help}</p>
            <div className="flex items-center gap-1.5" role="group" aria-label={d.label}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n} type="button"
                  aria-label={`${d.label}: ${n} out of 5`}
                  aria-pressed={scores[d.code] === n}
                  onClick={() => setScores((s) => ({ ...s, [d.code]: n }))}
                  className="p-1 rounded-md hover:bg-[#1e1e1e] transition-colors"
                >
                  <Star
                    className={`w-6 h-6 transition-colors ${
                      (scores[d.code] ?? 0) >= n ? 'text-[#FF9933] fill-[#FF9933]' : 'text-gray-700'
                    }`}
                  />
                </button>
              ))}
            </div>
          </div>
        ))}

        <div>
          <label htmlFor="errand-review-comment" className="block text-sm font-medium text-gray-200 mb-1.5">
            Anything to add? <span className="text-gray-500 font-normal">(optional)</span>
          </label>
          <textarea
            id="errand-review-comment" rows={3} value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={direction === 'customer_to_provider'
              ? 'What would you want the next person to know?'
              : 'What would you want the next runner to know?'}
            className="w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-xl px-4 py-3 text-white text-sm placeholder-gray-600 focus:outline-none focus:border-[#FF9933]/50 resize-none"
          />
        </div>

        {error && (
          <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">{error}</p>
        )}

        <button
          onClick={submit} disabled={!complete || busy}
          className="inline-flex items-center gap-2 saffron-btn rounded-xl px-6 py-3 text-sm font-semibold disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
          {complete ? 'Submit rating' : `Rate all ${dims.length} to submit`}
        </button>
      </div>
    </section>
  );
}

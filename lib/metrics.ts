/* The five Saathi launch numbers (backlog F1), computed from plain rows so the same function can
 * run on the server today and be checked against SQL by hand. Pure: no I/O, `now` is passed in.
 *
 *  1. errandsPerWeek       errands posted in each of the last N weeks (newest last)
 *  2. repeatRate30d        of customers whose FIRST errand is at least 30 days old and inside
 *                          the window, the share who posted another within 30 days of it
 *  3. activeRunnersRate    approved runners who accepted at least one errand in the last 7 days,
 *                          over all approved runners
 *  4. medianAcceptSecs     posted → accepted, for errands posted in the window that were accepted
 *  5. finishedOnSeva       of errands accepted in the window that are no longer in flight, the
 *                          share that reached `settled` (rather than cancelled / disputed)
 *
 * Lab and automated test errands are excluded by title (see isTestErrand).
 */

export type MetricErrand = {
  id: string;
  customer_id: string;
  runner_id: string | null;
  status: string;
  title: string;
  created_at: string;
  accepted_at: string | null;
};

export type LaunchMetrics = {
  windowDays: number;
  errandsInWindow: number;
  weekly: { weekStart: string; posted: number; settled: number }[];
  repeat: { eligible: number; returned: number; rate: number | null };
  runners: { approved: number; activeThisWeek: number; rate: number | null };
  accept: { samples: number; medianSecs: number | null };
  finished: { closed: number; settled: number; rate: number | null };
};

const DAY = 86_400_000;
const IN_FLIGHT = new Set(['accepted', 'in_progress', 'completed']);

/** Rows made by the location lab or by scripted checks — never real demand. */
export function isTestErrand(title: string): boolean {
  return /^\[LAB\]|GPS-CHECK|ATOB-CHECK|^Verify errand$/i.test(title.trim());
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

export function computeLaunchMetrics(args: {
  errands: MetricErrand[];
  settledAt: Record<string, string>;   // errand id → settled_at, for the weekly "settled" bar
  approvedRunnerIds: string[];
  now: Date;
  windowDays: number;
  weeks?: number;
}): LaunchMetrics {
  const { settledAt, approvedRunnerIds, now, windowDays } = args;
  const weeks = args.weeks ?? 8;
  const t = now.getTime();
  const since = t - windowDays * DAY;
  const errands = args.errands.filter((e) => !isTestErrand(e.title));
  const ts = (iso: string) => new Date(iso).getTime();

  // 1. weekly volume — fixed 7-day buckets ending now
  const weekly = Array.from({ length: weeks }, (_, i) => {
    const end = t - (weeks - 1 - i) * 7 * DAY;
    const start = end - 7 * DAY;
    const inBucket = (iso: string | undefined) => !!iso && ts(iso) > start && ts(iso) <= end;
    return {
      weekStart: new Date(start).toISOString().slice(0, 10),
      posted: errands.filter((e) => inBucket(e.created_at)).length,
      settled: errands.filter((e) => inBucket(settledAt[e.id])).length,
    };
  });

  const inWindow = errands.filter((e) => ts(e.created_at) >= since);

  // 2. 30-day repeat
  const byCustomer = new Map<string, number[]>();
  for (const e of errands) {
    const list = byCustomer.get(e.customer_id) ?? [];
    list.push(ts(e.created_at));
    byCustomer.set(e.customer_id, list);
  }
  let eligible = 0;
  let returned = 0;
  byCustomer.forEach((times) => {
    times.sort((a, b) => a - b);
    const first = times[0];
    if (first < since || first > t - 30 * DAY) return; // first errand must be in window and 30 days old
    eligible += 1;
    if (times.some((x) => x > first && x <= first + 30 * DAY)) returned += 1;
  });

  // 3. weekly active runners
  const approved = new Set(approvedRunnerIds);
  const active = new Set(
    errands
      .filter((e) => e.runner_id && approved.has(e.runner_id) && e.accepted_at && ts(e.accepted_at) >= t - 7 * DAY)
      .map((e) => e.runner_id as string),
  );

  // 4. time to accept
  const waits = inWindow
    .filter((e) => e.accepted_at)
    .map((e) => (ts(e.accepted_at as string) - ts(e.created_at)) / 1000)
    .filter((s) => s >= 0);

  // 5. finished on Seva
  const closed = inWindow.filter((e) => e.accepted_at && !IN_FLIGHT.has(e.status));
  const settled = closed.filter((e) => e.status === 'settled').length;

  return {
    windowDays,
    errandsInWindow: inWindow.length,
    weekly,
    repeat: { eligible, returned, rate: ratio(returned, eligible) },
    runners: { approved: approved.size, activeThisWeek: active.size, rate: ratio(active.size, approved.size) },
    accept: { samples: waits.length, medianSecs: median(waits) },
    finished: { closed: closed.length, settled, rate: ratio(settled, closed.length) },
  };
}

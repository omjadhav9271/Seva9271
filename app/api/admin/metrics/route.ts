/* GET /api/admin/metrics?days=30 — ADMIN ONLY. The five Saathi launch numbers (lib/metrics.ts).
 *
 * Server-side with the service role because a client cannot see every errand (RLS), and a count
 * of what one viewer can see is not a platform number. Admin is re-checked from `profiles.role`.
 * Reads whole tables: fine at launch scale (tens of thousands of rows); move to a SQL view when
 * errands pass ~50k.
 */
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase-admin';
import { getUserIdFromRequest } from '@/lib/api-auth';
import { computeLaunchMetrics, type MetricErrand } from '@/lib/metrics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PAGE = 1000;

export async function GET(req: Request) {
  const userId = await getUserIdFromRequest(req);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const admin = getSupabaseAdmin();
  const { data: prof } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle();
  if (prof?.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const raw = Number(new URL(req.url).searchParams.get('days') ?? 30);
  const days = Number.isFinite(raw) ? Math.min(3650, Math.max(1, Math.round(raw))) : 30;

  // Errands, paged past PostgREST's 1000-row cap.
  const errands: (MetricErrand & { settled_at: string | null })[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from('errands')
      .select('id, customer_id, runner_id, status, title, created_at, accepted_at, settled_at')
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    errands.push(...((data ?? []) as typeof errands));
    if (!data || data.length < PAGE) break;
  }

  /* A runner is an approved provider whose main category is Saathi OR who added Saathi as an
     extra service — the same rule as my_runner_id() (20260829120000). */
  const { data: cat } = await admin.from('service_categories').select('id').eq('slug', 'saathi').maybeSingle();
  const runnerIds = new Set<string>();
  if (cat) {
    const [main, extra] = await Promise.all([
      admin.from('service_providers').select('id').eq('category_id', cat.id).eq('status', 'approved'),
      admin.from('provider_services').select('provider_id, service_providers!inner(status)')
        .eq('category_id', cat.id).eq('service_providers.status', 'approved'),
    ]);
    if (main.error || extra.error) {
      return NextResponse.json({ error: (main.error ?? extra.error)!.message }, { status: 500 });
    }
    (main.data ?? []).forEach((r: { id: string }) => runnerIds.add(r.id));
    (extra.data ?? []).forEach((r: { provider_id: string }) => runnerIds.add(r.provider_id));
  }

  const settledAt: Record<string, string> = {};
  for (const e of errands) if (e.settled_at) settledAt[e.id] = e.settled_at;

  return NextResponse.json(computeLaunchMetrics({
    errands,
    settledAt,
    approvedRunnerIds: Array.from(runnerIds),
    now: new Date(),
    windowDays: days,
  }));
}

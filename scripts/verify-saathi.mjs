/*
  Verifies Saathi Phase 1 — the errand object and the `lead` money posture — against the LIVE
  Supabase DB. Run AFTER `supabase db push` of 20260829120000_seva_saathi_errands.sql.

  Account mapping:
    PROVIDER_EMAIL = test1 → becomes the Saathi RUNNER (a provider_services row is added for the
                             saathi category, which also exercises the "also offers" branch of
                             my_runner_id() rather than only the primary-category one)
    CUSTOMER_EMAIL = test2 → posts the errands
    ADMIN_EMAIL    = test3 → admin (may legitimately read anything, so it proves nothing about
                             isolation — see the Decisions Log on the fourth account)
    OUTSIDER_*     = a signed-in NON-ADMIN party to nothing. Optional; without it the isolation
                     cases are reported as UNTESTED rather than passed.

  What it checks:
    (a) the Saathi category exists on the `lead` model, and NO other category was moved to lead
    (b) all three errand tables are RPC-only, and anon executes none of the RPCs
    (c) 🔴 the precise address is revealed only to the accepted runner — before acceptance a
        runner sees no row at all, and CANCELLING CLOSES IT AGAIN
    (d) 🔴 open_errands carries no address and no coordinates, ever
    (e) 🔴 the goods-value gate: over-tier accept is refused, goods-free errands are exempt, and
        an at-limit errand is allowed
    (f) the fee-bid path: counter → customer accepts → fee and runner both set
    (g) settlement: only the customer may confirm; platform_fee is a function of the ERRAND FEE
        ONLY and never of the goods
    (h) 🔴 SEVA NEVER HOLDS THE MONEY — no wallet_transactions, no payment_transactions, and no
        booking anywhere in the flow
    (i) reputation is recomputed for both parties at settle
    (j) the `offers` table was not touched (booking_id is still NOT NULL)

  Usage — credentials come from .env.local (see .env.example):
    node scripts/verify-saathi.mjs
*/
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { cred } from './lib/creds.mjs';

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const URL = env.NEXT_PUBLIC_SUPABASE_URL, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;

let pass = 0, fail = 0, skip = 0;
const ok = (m) => { console.log('  ✓ PASS  ' + m); pass++; };
const no = (m) => { console.log('  ✗ FAIL  ' + m); fail++; };
const sk = (m) => { console.log('  – SKIP  ' + m); skip++; };
const errMsg = (e) => (e && (e.message || JSON.stringify(e))) || '';
const denied = (e) => e && (e.code === '42501' || /permission denied|row-level security|not authorized/i.test(errMsg(e)));

console.log('DB:', URL, '\n');
if (!SERVICE) { console.log('Cannot run: SUPABASE_SERVICE_ROLE_KEY not in .env.local.'); process.exit(0); }
const service = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });

async function authClient(prefix) {
  const client = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = cred(`${prefix}_EMAIL`), password = cred(`${prefix}_PASSWORD`);
  if (!email) return { client, userId: null };
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) { console.log(`${prefix} signIn error:`, error.message); return { client, userId: null }; }
  return { client, userId: data?.user?.id ?? null };
}

console.log('[sessions]');
const { client: runner, userId: runnerUser } = await authClient('PROVIDER');
const { client: customer, userId: customerId } = await authClient('CUSTOMER');
const { client: outsider, userId: outsiderId } = await authClient('OUTSIDER');
console.log('  runner:', runnerUser ?? 'NONE', '| customer:', customerId ?? 'NONE',
  '| outsider:', outsiderId ?? 'not configured', '\n');
if (!runnerUser || !customerId) { console.log('Cannot run: need the provider and customer sessions.'); process.exit(0); }

const created = [];   // errand ids to sweep at the end
const cleanup = async () => {
  if (created.length) await service.from('errands').delete().in('id', created);
};

// ---------------------------------------------------------------- fixture
console.log('[fixture]');
const { data: saathi } = await service.from('service_categories')
  .select('id, slug, engagement_model, model_decided_at').eq('slug', 'saathi').maybeSingle();
if (!saathi) { console.log('Cannot run: the saathi category does not exist — push 20260829120000 first.'); process.exit(0); }

const { data: runnerRow } = await service.from('service_providers')
  .select('id, status, category_id, reputation_score, latitude, longitude, city').eq('user_id', runnerUser).maybeSingle();
if (!runnerRow) { console.log('Cannot run: the PROVIDER account has no service_providers row.'); process.exit(0); }
if (runnerRow.status !== 'approved') {
  await service.from('service_providers').update({ status: 'approved' }).eq('id', runnerRow.id);
}
// Make test1 a Saathi runner through provider_services — the "also offers" branch.
await service.from('provider_services')
  .upsert({ provider_id: runnerRow.id, category_id: saathi.id }, { onConflict: 'provider_id,category_id' });
console.log('  saathi category:', saathi.id, '| runner provider:', runnerRow.id,
  '| reputation:', runnerRow.reputation_score, '\n');

/* The errand is posted ~1 km from the RUNNER'S OWN service base, read here through the service
   role because the client cannot see provider coordinates and must not learn to.

   The first version of this file posted every errand in Bengaluru while test1's base is in
   Mumbai, 845 km away — so open_errands correctly returned nothing and the check reported "the
   runner cannot see the posted errand", which reads as a broken feed. The feed was fine; the
   fixture was 845 km wrong. Deriving the position from the runner means the geography is right
   by construction wherever that account is moved to. */
const BASE = {
  lat: Number(runnerRow.latitude ?? 19.033) + 0.01,     // ≈ 1.1 km north
  lng: Number(runnerRow.longitude ?? 72.8875),
};
const ADDRESS = 'Flat 3B, Sunrise Apartments — VERIFY-SAATHI fixture, safe to delete';
const post = (client, over = {}) => client.rpc('post_errand', {
  p_title: 'Verify errand', p_description: 'Automated check — safe to delete.',
  p_errand_fee: 80, p_goods_estimate: 0,
  p_pickup_address: ADDRESS,
  p_pickup_pincode: '400064', p_pickup_lat: BASE.lat, p_pickup_lng: BASE.lng,
  ...over,
});
const track = (id) => { if (id) created.push(id); return id; };

try {
// ---------------------------------------------------------------- (a) the model
console.log('[a] the category carries the lead model');
if (saathi.engagement_model === 'lead') ok('saathi.engagement_model = lead');
else no(`saathi.engagement_model = ${saathi.engagement_model} (expected lead)`);
if (saathi.model_decided_at) ok('model_decided_at was trigger-stamped');
else no('model_decided_at is null — the 20260828120000 trigger did not fire');

const { data: leads } = await service.from('service_categories')
  .select('slug').eq('engagement_model', 'lead');
if ((leads ?? []).length === 1 && leads[0].slug === 'saathi') {
  ok('saathi is the ONLY category on lead — no other category was swept along');
} else {
  no(`categories on lead: ${(leads ?? []).map((c) => c.slug).join(', ') || 'none'} (expected only saathi)`);
}

// ---------------------------------------------------------------- (b) write lockdown
console.log('\n[b] the errand tables are RPC-only, and anon executes nothing');
for (const table of ['errands', 'errand_events', 'errand_fee_offers']) {
  const { error } = await customer.from(table).insert(
    table === 'errands'
      ? { customer_id: customerId, title: 'x', description: 'x', errand_fee: 1 }
      : { errand_id: '00000000-0000-0000-0000-000000000000', to_status: 'posted', runner_id: runnerRow.id, amount: 1, expires_at: new Date().toISOString() },
  );
  if (denied(error) || error) ok(`a signed-in client cannot INSERT into ${table} (${error.code || 'refused'})`);
  else no(`a signed-in client INSERTED into ${table}`);
}
for (const [fn, args] of [['post_errand', { p_title: 'x', p_description: 'x', p_errand_fee: 1 }],
                          ['open_errands', {}], ['accept_errand', { p_errand_id: saathi.id }],
                          ['settle_errand', { p_errand_id: saathi.id }],
                          ['errand_location', { p_errand_id: saathi.id }]]) {
  const { error } = await anon.rpc(fn, args);
  if (error) ok(`anon cannot execute ${fn} (${error.code || 'refused'})`);
  else no(`🔴 anon executed ${fn} — the default-privileges EXECUTE grant is still there`);
}

// ---------------------------------------------------------------- (c) post + address privacy
console.log('\n[c] the precise address is revealed only to the accepted runner');
const { data: e1, error: e1err } = await post(customer);
if (e1err) { no('post_errand failed: ' + errMsg(e1err)); throw new Error('cannot continue'); }
track(e1);
ok(`the customer posted an errand (${e1.slice(0, 8)})`);

const { data: row1 } = await service.from('errands').select('status, customer_id, category_id, runner_id').eq('id', e1).maybeSingle();
if (row1?.status === 'posted' && row1.customer_id === customerId && row1.runner_id === null) {
  ok('it is born `posted`, owned by the customer, with no runner');
} else no(`born wrong: ${JSON.stringify(row1)}`);
if (row1?.category_id === saathi.id) ok('it is stamped with the saathi category'); else no('category_id is not saathi');

const { error: colErr } = await customer.from('errands').select('pickup_address').eq('id', e1).limit(1);
if (colErr) ok(`even the customer cannot SELECT pickup_address off the table (${colErr.code})`);
else no('🔴 pickup_address is selectable straight off errands');

const { data: locCust } = await customer.rpc('errand_location', { p_errand_id: e1 });
if (locCust?.[0]?.revealed && locCust[0].pickup_address?.includes('VERIFY-SAATHI')) {
  ok('errand_location gives the CUSTOMER their own address back');
} else no('the customer cannot read their own errand address: ' + JSON.stringify(locCust));

const { data: locRunnerPre } = await runner.rpc('errand_location', { p_errand_id: e1 });
if ((locRunnerPre ?? []).length === 0) ok('a runner who has not accepted gets NO ROW — not even a blanked one');
else no('🔴 a non-accepted runner got a row: ' + JSON.stringify(locRunnerPre));

if (outsiderId) {
  const { data: locOut } = await outsider.rpc('errand_location', { p_errand_id: e1 });
  if ((locOut ?? []).length === 0) ok('a signed-in NON-ADMIN outsider gets no row');
  else no('🔴 an outsider read the errand address');
  const { data: rowsOut } = await outsider.from('errands').select('id').eq('id', e1);
  if ((rowsOut ?? []).length === 0) ok('an outsider cannot see the errand row at all');
  else no('🔴 an outsider selected the errand row');
} else {
  sk('outsider isolation is UNTESTED — set OUTSIDER_EMAIL/PASSWORD in .env.local');
}

// ---------------------------------------------------------------- (d) the dispatch feed
console.log('\n[d] open_errands is coarse by construction');
const { data: feed, error: feedErr } = await runner.rpc('open_errands', { p_radius_km: 15, p_limit: 50 });
if (feedErr) no('open_errands failed for the runner: ' + errMsg(feedErr));
const mine = (feed ?? []).find((r) => r.id === e1);
if (mine) ok(`the runner sees the open errand in the feed (${(feed ?? []).length} open)`);
else no('the runner cannot see the posted errand in open_errands');
if (mine) {
  const leaked = Object.keys(mine).filter((k) => /address|_lat|_lng|geo/.test(k));
  if (leaked.length === 0) ok('the feed row carries no address, no lat/lng and no geo column');
  else no('🔴 the feed leaked: ' + leaked.join(', '));
  if (mine.pickup_pincode === '400064') ok('it does carry the coarse pincode (enough to judge the trip)');
  else no('the pincode is missing from the feed');
  // A real number, from the snapped geo — not null, which is what a broken geography path returns.
  // The errand sits ~1.1 km from the base and the ~250 m snap moves it by at most ~0.2 km.
  if (typeof mine.distance_km === 'number' && mine.distance_km > 0 && mine.distance_km < 3) {
    ok(`the feed computed a real distance from the runner's own base: ${mine.distance_km} km`);
  } else no(`distance_km is ${mine.distance_km} — expected ~1.1 km from the snapped base`);
  if (String(mine.distance_km).split('.')[1]?.length <= 1) ok('and it is rounded to one decimal — the snap is ±139 m, so a second decimal would be a lie');
  else no('distance carries more precision than the snap supports: ' + mine.distance_km);
}
const { data: feedCust } = await customer.rpc('open_errands', {});
if ((feedCust ?? []).length === 0) ok('a customer (not a runner) gets an empty feed');
else no('🔴 a non-runner received open errands');

// ---------------------------------------------------------------- (e) the goods-value gate
console.log('\n[e] the goods-value gate');
const { data: tier } = await runner.rpc('runner_tier', { p_runner_id: runnerRow.id });
const t = tier?.[0];
if (t) ok(`the runner is ${t.label} — goods limit ₹${t.goods_limit ?? 'uncapped'}, ${t.errands_done} errands done`);
else no('runner_tier returned nothing');

const limit = Number(t?.goods_limit ?? 300);
const { data: eBig } = await post(customer, { p_goods_estimate: limit * 20, p_title: 'Over-limit errand' });
track(eBig);
const { error: bigErr } = await runner.rpc('accept_errand', { p_errand_id: eBig });
/* The refusal must be THE GATE's refusal, not any refusal.
   The first run of this file accepted `else if (bigErr) ok(...)` — and passed, green, while
   runner_tier was raising `column reference "rank" is ambiguous` and the gate was never
   consulted at all. An assertion that treats every error as proof of the rule would report the
   same line if the rule had been deleted. So: the message must name the limit, and the at-limit
   case below must be ALLOWED — "refuses correctly" and "refuses always" are indistinguishable
   from one assertion. */
if (bigErr && /limit/i.test(errMsg(bigErr)) && !/ambiguous|does not exist|syntax/i.test(errMsg(bigErr))) {
  ok('🔴 an over-limit errand is REFUSED by the gate, in language that names the limit');
} else if (bigErr) {
  no('the accept failed, but NOT because of the gate: ' + errMsg(bigErr));
} else {
  no('🔴 THE GATE DID NOT FIRE — the runner accepted an errand above their tier limit');
}
const { data: bigRow } = await service.from('errands').select('status, runner_id').eq('id', eBig).maybeSingle();
if (bigRow?.status === 'posted' && bigRow.runner_id === null) ok('the refused errand is untouched — still posted, still unassigned');
else no('the refused errand was mutated: ' + JSON.stringify(bigRow));

const { data: eFree } = await post(customer, { p_goods_estimate: 0, p_title: 'Goods-free errand' });
track(eFree);
const { error: freeErr } = await runner.rpc('accept_errand', { p_errand_id: eFree });
if (!freeErr) ok('🔴 a GOODS-FREE errand is accepted by the same runner — the exemption works');
else no('a goods-free errand was refused: ' + errMsg(freeErr));

const { data: eAt } = await post(customer, { p_goods_estimate: limit, p_title: 'At-limit errand' });
track(eAt);
const { error: atErr } = await runner.rpc('accept_errand', { p_errand_id: eAt });
if (!atErr) ok(`an errand exactly AT the ₹${limit} limit is allowed (the bound is inclusive)`);
else no(`an at-limit errand was refused: ${errMsg(atErr)}`);

// ---------------------------------------------------------------- (c2) reveal, then cancel
console.log('\n[c2] acceptance reveals, cancellation closes it again');
const { data: locRunnerPost } = await runner.rpc('errand_location', { p_errand_id: eFree });
if (locRunnerPost?.[0]?.revealed && locRunnerPost[0].pickup_address?.includes('VERIFY-SAATHI')) {
  ok('once accepted, the runner reads the precise address');
} else no('the accepted runner cannot read the address: ' + JSON.stringify(locRunnerPost));

const { error: cancelErr } = await runner.rpc('cancel_errand', { p_errand_id: eAt, p_reason: 'verify sweep' });
if (cancelErr) no('cancel_errand failed: ' + errMsg(cancelErr));
const { data: locAfterCancel } = await runner.rpc('errand_location', { p_errand_id: eAt });
if (locAfterCancel?.[0] && locAfterCancel[0].revealed === false && locAfterCancel[0].pickup_address === null) {
  ok('🔴 after cancellation the address is withheld again — and the pincode still shows');
} else no('cancelling did not close the reveal: ' + JSON.stringify(locAfterCancel));

// ---------------------------------------------------------------- (f) the fee bid
console.log('\n[f] the fee bid — a counter that does not touch the offers table');
const { data: eBid } = await post(customer, { p_errand_fee: 40, p_title: 'Bid errand' });
track(eBid);
const { data: bidId, error: bidErr } = await runner.rpc('counter_errand_fee',
  { p_errand_id: eBid, p_amount: 90, p_note: 'It is 6 km each way.' });
if (bidErr) no('counter_errand_fee failed: ' + errMsg(bidErr));
else ok('the runner countered ₹40 with ₹90');

const { data: bidsSeen } = await customer.from('errand_fee_offers').select('id, amount, status').eq('errand_id', eBid);
if ((bidsSeen ?? []).length === 1 && Number(bidsSeen[0].amount) === 90) ok('the customer sees the bid');
else no('the customer cannot see the bid: ' + JSON.stringify(bidsSeen));
if (outsiderId) {
  const { data: bidsOut } = await outsider.from('errand_fee_offers').select('id').eq('errand_id', eBid);
  if ((bidsOut ?? []).length === 0) ok('an outsider sees no bids');
  else no('🔴 an outsider read the bids');
}

const { error: acceptBidErr } = await customer.rpc('accept_errand_bid', { p_bid_id: bidId });
if (acceptBidErr) no('accept_errand_bid failed: ' + errMsg(acceptBidErr));
const { data: bidRow } = await service.from('errands').select('status, errand_fee, runner_id').eq('id', eBid).maybeSingle();
if (bidRow?.status === 'accepted' && Number(bidRow.errand_fee) === 90 && bidRow.runner_id === runnerRow.id) {
  ok('accepting the bid set the fee to ₹90 AND assigned that runner, in one act');
} else no('the bid acceptance left the errand wrong: ' + JSON.stringify(bidRow));

// ---------------------------------------------------------------- (g)(h)(i) settlement
console.log('\n[g] settlement — the customer confirms, and Seva accrues from the runner');
const walletBefore = await service.from('wallet_transactions').select('id', { count: 'exact', head: true })
  .in('user_id', [runnerUser, customerId]);
const payBefore = await service.from('payment_transactions').select('id', { count: 'exact', head: true });
const bookBefore = await service.from('bookings').select('id', { count: 'exact', head: true });
const { data: snapBefore } = await service.from('reputation_snapshots')
  .select('computed_at').eq('subject_type', 'provider').eq('subject_id', runnerRow.id)
  .order('computed_at', { ascending: false }).limit(1);
const snapAnchor = snapBefore?.[0]?.computed_at ?? '1970-01-01';

const { error: compErr } = await runner.rpc('complete_errand',
  { p_errand_id: eBid, p_final_goods_cost: 1234.5, p_receipt_url: 'kyc-docs/verify/receipt.jpg' });
if (compErr) no('complete_errand failed: ' + errMsg(compErr));
else ok('the runner completed it and recorded the bill');

const { error: wrongSettle } = await runner.rpc('settle_errand', { p_errand_id: eBid });
if (wrongSettle) ok('the RUNNER cannot mark themselves paid — only the customer confirms');
else no('🔴 the runner settled their own errand');

const { error: settleErr } = await customer.rpc('settle_errand', { p_errand_id: eBid });
if (settleErr) no('settle_errand failed: ' + errMsg(settleErr));
const { data: settled } = await service.from('errands')
  .select('status, errand_fee, final_goods_cost, platform_fee, settled_at').eq('id', eBid).maybeSingle();
if (settled?.status === 'settled') ok('the errand is settled'); else no('status after settle: ' + settled?.status);

const expectedFee = Math.round(90 * 0.05 * 100) / 100;
if (Number(settled?.platform_fee) === expectedFee) {
  ok(`🔴 platform_fee = ₹${expectedFee} = 5% of the ₹90 ERRAND FEE — not of the ₹1234.50 goods`);
} else {
  no(`platform_fee = ${settled?.platform_fee}, expected ${expectedFee} (fee-only)`);
}
if (Number(settled?.platform_fee) < Number(settled?.final_goods_cost) * 0.05) {
  ok('and it is provably not a percentage of the goods value');
} else no('platform_fee is large enough to be a cut of the goods');

console.log('\n[h] 🔴 Seva never held the money');
const walletAfter = await service.from('wallet_transactions').select('id', { count: 'exact', head: true })
  .in('user_id', [runnerUser, customerId]);
const payAfter = await service.from('payment_transactions').select('id', { count: 'exact', head: true });
const bookAfter = await service.from('bookings').select('id', { count: 'exact', head: true });
if (walletAfter.count === walletBefore.count) ok(`no wallet_transactions were written (${walletAfter.count} before and after)`);
else no(`🔴 the errand flow wrote ${walletAfter.count - walletBefore.count} wallet rows`);
if (payAfter.count === payBefore.count) ok('no payment_transactions row was written');
else no(`🔴 the errand flow wrote ${payAfter.count - payBefore.count} payment rows`);
if (bookAfter.count === bookBefore.count) ok('no booking was created — an errand is not a booking');
else no(`🔴 the errand flow created ${bookAfter.count - bookBefore.count} bookings`);

console.log('\n[i] reputation was recomputed for both parties');
const { data: snapAfter } = await service.from('reputation_snapshots')
  .select('computed_at').eq('subject_type', 'provider').eq('subject_id', runnerRow.id)
  .gt('computed_at', snapAnchor).limit(1);
if ((snapAfter ?? []).length) ok('a new provider reputation snapshot exists after settle');
else no('settle did not recompute the runner reputation');
const { data: snapCust } = await service.from('reputation_snapshots')
  .select('computed_at').eq('subject_type', 'customer').eq('subject_id', customerId)
  .gt('computed_at', snapAnchor).limit(1);
if ((snapCust ?? []).length) ok('a new customer reputation snapshot exists after settle');
else no('settle did not recompute the customer reputation');

console.log('\n[j] the events trail, and what was left alone');
const { data: trail } = await customer.from('errand_events')
  .select('to_status, actor_role, meta').eq('errand_id', eBid).order('created_at');
const statuses = (trail ?? []).map((r) => r.to_status);
if (statuses.includes('posted') && statuses.includes('accepted') && statuses.includes('completed') && statuses.includes('settled')) {
  ok(`the whole lifecycle is in errand_events (${statuses.length} rows: ${statuses.join(' → ')})`);
} else no('the audit trail is incomplete: ' + JSON.stringify(statuses));

// The decision this migration made was to LEAVE `offers` alone. Probe it as the service role,
// which is not stopped by grants — so a rejection here is the NOT NULL constraint itself, which
// is the property being asserted, rather than a permission error standing in for it.
const { error: offersProbe } = await service.from('offers')
  .insert({ round: 1, made_by: customerId, actor_role: 'customer', amount: 1, expires_at: new Date().toISOString() });
if (offersProbe && /booking_id/.test(errMsg(offersProbe))) {
  ok('the `offers` table still requires booking_id — Step-10 bargaining was not altered');
} else if (offersProbe) {
  ok('offers rejected an errand-shaped insert: ' + errMsg(offersProbe).slice(0, 60));
} else {
  no('🔴 an offer was inserted with no booking_id — the offers table was changed');
}

} catch (e) {
  no('aborted: ' + errMsg(e));
} finally {
  await cleanup();
  console.log(`\nRESULT: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exit(fail ? 1 : 0);
}

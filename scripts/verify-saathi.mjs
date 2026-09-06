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
    (k) 🔴 the review WEIGHTS are unreadable by any client while the QUESTIONS are public — the
        two halves of "explain the rating, never publish the formula"
    (l) errand reviews: settled-only, complete-only, one per side, parties only; the overall star
        is WEIGHTED and computed server-side, not typed; neither side sees the other's until both
        have written
    (m) 🔴 the errand review reaches the EXISTING Step-7 engine — review_count rises for both
        parties and the breakdown counts errands — rather than a second reputation system
    (n) the visible half: runner_public_profile carries a tier and no coordinates;
        my_errand_dimensions is own-only and weightless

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
  if (!created.length) return;
  await service.from('errands').delete().in('id', created);

  /* The reviews went with the errands — reviews.errand_id is ON DELETE CASCADE — but
     update_provider_rating fires AFTER INSERT OR UPDATE and not on DELETE, so `rating` and
     `total_reviews` would go on counting a review that no longer exists. 20260825120000 exists
     because those two columns once drifted from the rows underneath them and made the catalogue
     sort wrong; a verify script must not be the thing that recreates that drift every run. So the
     counters are recomputed from what is actually left, and both scores re-derived from there. */
  const { data: left } = await service.from('reviews')
    .select('rating').eq('provider_id', runnerRow.id).eq('direction', 'customer_to_provider');
  const n = (left ?? []).length;
  const avg = n ? Math.round((left.reduce((a, r) => a + Number(r.rating), 0) / n) * 100) / 100 : 0;
  await service.from('service_providers').update({ rating: avg, total_reviews: n }).eq('id', runnerRow.id);
  await service.rpc('compute_reputation', { p_subject_type: 'provider', p_subject_id: runnerRow.id });
  await service.rpc('compute_reputation', { p_subject_type: 'customer', p_subject_id: customerId });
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
                          ['errand_location', { p_errand_id: saathi.id }],
                          ['submit_errand_review', { p_errand_id: saathi.id, p_scores: {} }],
                          ['runner_public_profile', { p_runner_id: saathi.id }],
                          ['my_errand_dimensions', {}]]) {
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
/* TWO ACCEPTABLE SHAPES, and the second is stronger.

   This used to assert a row with `revealed: false` — the errand still had you as its runner, and
   the address was withheld. Since 20260910120000 a RUNNER cancelling hands the errand back to the
   pool: status returns to 'posted' and runner_id is cleared, so the ex-runner is no longer a party
   and errand_location returns NO ROW at all. That is more private, not less — they cannot even
   learn the errand still exists — so the assertion checks the PROPERTY (the address is not
   readable) rather than one of the two shapes that satisfy it. */
const rowAfter = locAfterCancel?.[0] ?? null;
const addressClosed = rowAfter === null
  || (rowAfter.revealed === false && rowAfter.pickup_address === null);
if (addressClosed) {
  ok(rowAfter === null
    ? '🔴 after handing it back the ex-runner is not a party at all — no row, not even a withheld one'
    : '🔴 after cancellation the address is withheld again — and the pincode still shows');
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

/* ------------------------------------------------------ (f2) the bill has somewhere to go

   Added 2026-08-28 after a watch-along browser run found that `errands.receipt_url` was SCORED
   (20260831120000 docks 2 ops points for a settled goods errand without one) and writable by
   nothing: the UI called completeErrand(id, cost) with two arguments and no upload control
   existed anywhere in the product.

   This block is also the reason it hid for so long. The line below used to read
       p_receipt_url: 'kyc-docs/verify/receipt.jpg'
   — a string that was never uploaded, in a bucket for something else. It proved the RPC accepts a
   receipt and said nothing about whether one can exist. It now uploads a REAL object through the
   real policy and passes the key that comes back. */
console.log('');
console.log('[f2] the receipt — a real object, through the real storage policy');

const RECEIPTS = 'errand-receipts';
const receiptKey = `${eBid}/${crypto.randomUUID()}.jpg`;
const receiptBody = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0xff, 0xd9])],
  { type: 'image/jpeg' });

const { error: upErr } = await runner.storage.from(RECEIPTS)
  .upload(receiptKey, receiptBody, { contentType: 'image/jpeg', upsert: false });
if (upErr) no('the assigned runner could NOT upload a receipt: ' + errMsg(upErr));
else ok('the assigned runner uploaded a bill to errand-receipts');

// An outsider must not be able to drop a file into somebody else's errand folder.
if (outsiderId) {
  const { error: outUp } = await outsider.storage.from(RECEIPTS)
    .upload(`${eBid}/${crypto.randomUUID()}.jpg`, receiptBody, { contentType: 'image/jpeg' });
  if (outUp) ok("an outsider cannot upload into another errand’s folder");
  else no("🔴 an outsider wrote a file into this errand’s receipt folder");
} else sk('outsider receipt-upload isolation is UNTESTED — set OUTSIDER_EMAIL/PASSWORD');

/* The customer must be able to OPEN it. This is the deliberate difference from dispute-evidence
   (where a party sees only their own files): the customer is reimbursing this amount, so a bill
   they cannot open is not evidence of anything. Signing is not enough — fetch it. */
const { data: signed } = await customer.storage.from(RECEIPTS).createSignedUrl(receiptKey, 60);
if (!signed?.signedUrl) no('the CUSTOMER could not sign a URL for the bill they are paying');
else {
  const r = await fetch(signed.signedUrl);
  if (r.ok && (await r.arrayBuffer()).byteLength > 0) ok('the customer signed the bill and it actually fetched');
  else no(`the customer's signed URL did not serve the file (HTTP ${r.status})`);
}

if (outsiderId) {
  const { data: outSigned } = await outsider.storage.from(RECEIPTS).createSignedUrl(receiptKey, 60);
  if (!outSigned?.signedUrl) ok('an outsider cannot sign a URL for the bill');
  else {
    const r = await fetch(outSigned.signedUrl);
    if (r.ok) no("🔴 an outsider fetched the customer’s bill");
    else ok(`an outsider's signed URL does not serve the file (HTTP ${r.status})`);
  }
} else sk('outsider receipt-read isolation is UNTESTED — set OUTSIDER_EMAIL/PASSWORD');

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
  { p_errand_id: eBid, p_final_goods_cost: 1234.5, p_receipt_url: receiptKey });
if (compErr) no('complete_errand failed: ' + errMsg(compErr));
else ok('the runner completed it and recorded the bill');

// The key that came back from storage is the key the column holds — the round trip, not the shape.
const { data: recRow } = await service.from('errands').select('receipt_url').eq('id', eBid).maybeSingle();
if (recRow?.receipt_url === receiptKey) ok('errands.receipt_url holds the object that was actually uploaded');
else no(`receipt_url is ${JSON.stringify(recRow?.receipt_url)}, expected the uploaded key`);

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

// ---------------------------------------------------------------- (k) the two halves of the split
console.log('\n[k] 🔴 the questions are public, the weights are nobody\'s');

/* The service role is the ORACLE here, and the fact that it is the only role that can be one is
   itself the property under test: the composite below is checked against real weights, read with a
   key no browser has. If this select ever succeeds from `customer` or `anon`, the formula is out. */
const { data: wRows, error: wReadErr } = await service
  .from('errand_review_dimensions').select('code, direction, weight');
const weightOf = Object.fromEntries((wRows ?? [])
  .filter((r) => r.direction === 'customer_to_provider').map((r) => [r.code, Number(r.weight)]));

const { error: wCliErr } = await customer.from('errand_review_dimensions').select('weight').limit(1);
if (denied(wCliErr)) ok(`🔴 a signed-in client cannot SELECT the review weights (${wCliErr.code})`);
else no('🔴 the formula weights are readable by a signed-in client: ' + (errMsg(wCliErr) || 'no error at all'));

const { error: wAnonErr } = await anon.from('errand_review_dimensions').select('weight').limit(1);
if (denied(wAnonErr)) ok(`anon cannot read the weights either (${wAnonErr.code})`);
else no('🔴 anon can read the weights: ' + (errMsg(wAnonErr) || 'no error at all'));

/* …and the other half, which a stricter lockdown would have quietly broken: /trust is read BEFORE
   signing up, so the labels have to survive signed out. A pass on the two checks above with a fail
   here is not a safer system, it is a page that cannot explain itself. */
const { data: pubDims, error: pubErr } = await anon
  .from('errand_review_dimensions').select('code, direction, label, help').order('sort_order');
const pubRun = (pubDims ?? []).filter((d) => d.direction === 'customer_to_provider');
const pubCus = (pubDims ?? []).filter((d) => d.direction === 'provider_to_customer');
if (!pubErr && pubRun.length === 4 && pubCus.length === 4) {
  ok(`the questions ARE readable signed out — ${pubRun.length} about the runner, ${pubCus.length} about the customer (/trust)`);
} else no('the dimension labels are not publicly readable: ' + (errMsg(pubErr) || `${(pubDims ?? []).length} rows`));
if ((pubDims ?? []).every((d) => d.help && d.help.trim().endsWith('?'))) {
  ok('every dimension carries the QUESTION it answers, not just a noun');
} else no('a dimension has no question in its help text');

// ---------------------------------------------------------------- (l) the reviews themselves
console.log('\n[l] rating each other — settled only, complete only, once each');

// Anchored before any review is written, so (m) can prove the number moved BECAUSE of them.
const snapOf = async (type, id) => {
  const { data } = await service.from('reputation_snapshots')
    .select('score, breakdown, computed_at').eq('subject_type', type).eq('subject_id', id)
    .order('computed_at', { ascending: false }).limit(1);
  return data?.[0] ?? null;
};
const preProv = await snapOf('provider', runnerRow.id);
const preCust = await snapOf('customer', customerId);

const custScores = { honesty: 5, care: 1, speed: 1, communication: 1 };
const runScores = { availability: 4, clarity: 5, fairness: 5, respect: 5 };

/* eFree is ACCEPTED, not settled — the runner says nothing about the money yet. A review written
   now is leverage over a payment that has not happened, which is exactly why the RPC refuses it. */
const { error: earlyErr } = await customer.rpc('submit_errand_review',
  { p_errand_id: eFree, p_scores: custScores });
if (earlyErr && /settled/i.test(errMsg(earlyErr))) ok('a review before settlement is refused, in those words');
else if (earlyErr) no('refused for the wrong reason: ' + errMsg(earlyErr));
else no('🔴 an unsettled errand was reviewed');

const { error: partialErr } = await customer.rpc('submit_errand_review',
  { p_errand_id: eBid, p_scores: { honesty: 5, care: 1 } });
if (partialErr && /missing rating/i.test(errMsg(partialErr))) {
  ok('a partial review is refused — a half-answered form would be scored against the full weight and read as a bad review');
} else no('a partial review was not refused for being partial: ' + (errMsg(partialErr) || 'accepted'));

const { error: rangeErr } = await customer.rpc('submit_errand_review',
  { p_errand_id: eBid, p_scores: { ...custScores, honesty: 9 } });
if (rangeErr && /1-5/.test(errMsg(rangeErr))) ok('a score outside 1–5 is refused');
else no('an out-of-range score was not refused: ' + (errMsg(rangeErr) || 'accepted'));

if (outsiderId) {
  const { error: outErr } = await outsider.rpc('submit_errand_review',
    { p_errand_id: eBid, p_scores: custScores });
  if (outErr && /not a party/i.test(errMsg(outErr))) ok('a stranger cannot review an errand they had nothing to do with');
  else no('the outsider review was not refused as a non-party: ' + (errMsg(outErr) || 'accepted'));
} else sk('a non-party cannot review — no OUTSIDER account configured');

/* 🔴 THE STAR IS COMPUTED, NOT TYPED — and it is WEIGHTED, which is the part a plain average would
   pass by accident. 5/1/1/1 was chosen for exactly that: honesty carries the most weight, so the
   weighted answer (2.6) and the unweighted one (2.0) round to DIFFERENT integers. An assertion that
   only checked "rating is between 1 and 5" would be green against a mean, against a median, and
   against a constant. */
const { data: revId, error: revErr } = await customer.rpc('submit_errand_review',
  { p_errand_id: eBid, p_scores: custScores, p_comment: 'Brought the right thing and showed me the bill — but it took half the afternoon.' });
if (revErr) no('the customer could not review a settled errand: ' + errMsg(revErr));
else ok('the customer rated the runner on all four dimensions');

const { data: revRow } = await service.from('reviews')
  .select('id, errand_id, booking_id, direction, rating, comment, dimensions, provider_id, customer_id, reviewer_id')
  .eq('id', revId).maybeSingle();

if (revRow?.errand_id === eBid && revRow?.booking_id === null) {
  ok('the review is an ordinary `reviews` row pointing at the errand and at NO booking');
} else no(`the review's subject is wrong: errand_id=${revRow?.errand_id}, booking_id=${revRow?.booking_id}`);
if (revRow?.direction === 'customer_to_provider' && revRow?.reviewer_id === customerId
    && revRow?.provider_id === runnerRow.id) {
  ok('direction, reviewer and subject were all derived server-side from the errand');
} else no('the review parties are wrong: ' + JSON.stringify({ d: revRow?.direction, r: revRow?.reviewer_id }));

const composite = Number(revRow?.dimensions?._composite);
const plainMean = Object.values(custScores).reduce((a, b) => a + b, 0) / 4;
if (Object.keys(weightOf).length === 4) {
  const wsum = Object.values(weightOf).reduce((a, b) => a + b, 0);
  const expected = Math.round(
    Object.entries(custScores).reduce((a, [k, v]) => a + v * weightOf[k], 0) / wsum * 100) / 100;
  if (composite === expected) ok(`the composite is the WEIGHTED score the server computed: ${composite}`);
  else no(`composite ${composite}, expected ${expected} from the real weights`);
} else {
  sk('exact-composite check — the service role could not read the weights: ' + errMsg(wReadErr));
}
if (composite !== plainMean && Math.round(composite) !== Math.round(plainMean)) {
  ok(`and it is provably NOT a plain average (weighted ${composite} → ${revRow?.rating}★, unweighted ${plainMean} → ${Math.round(plainMean)}★)`);
} else no(`the composite ${composite} is indistinguishable from the unweighted mean ${plainMean}`);
if (revRow?.rating === Math.round(composite)) ok('the stored star is that composite, rounded — nobody typed it');
else no(`rating ${revRow?.rating} is not round(${composite})`);

/* THE RECIPROCITY REVEAL. The runner has not written theirs, so they must see NOTHING — not a
   blanked row, not a count. This is the same invariant Step-6 has for bookings; the only reason it
   needs re-asserting is that the policy compared booking_id to booking_id, and NULL = NULL is not
   true, so an errand review would have stayed hidden for fourteen days even after reciprocation. */
/* 🔴 AN ERRORED READ IS NOT AN EMPTY ONE. "Zero rows came back" is the expected result here and
   also what a permission failure, a bad column name or a dead session looks like — so the error is
   captured and reported as a FAILURE rather than swallowed into the pass. Returning null for
   "could not tell" keeps the two apart at every call site below. */
const seenBy = async (client, who) => {
  const { data, error } = await client.from('reviews')
    .select('id, direction, reviewer_id').eq('errand_id', eBid);
  if (error) { no(`the ${who}'s read of the reviews FAILED (${error.code || '?'}): ${errMsg(error)}`); return null; }
  return data ?? [];
};

const seenEarly = await seenBy(runner, 'runner');
if (seenEarly === null) { /* already reported */ }
else if (seenEarly.length === 0) ok('🔴 the runner cannot see the rating written about them before writing their own');
else no(`🔴 the runner sees ${seenEarly.length} review(s) without having written one`);

const { data: revId2, error: revErr2 } = await runner.rpc('submit_errand_review',
  { p_errand_id: eBid, p_scores: runScores, p_comment: 'Clear instructions, paid the moment I was done.' });
if (revErr2) no('the runner could not rate the customer: ' + errMsg(revErr2));
else ok('the runner rated the CUSTOMER — the ladder runs both ways');

const { data: revRow2 } = await service.from('reviews')
  .select('direction, rating, dimensions, customer_id').eq('id', revId2).maybeSingle();
if (revRow2?.direction === 'provider_to_customer' && revRow2?.customer_id === customerId) {
  ok('and it is scored on the CUSTOMER\'s four questions, not the runner\'s');
} else no('the runner\'s review has the wrong direction or subject');

const seenNow = await seenBy(runner, 'runner');
const seenCustNow = await seenBy(customer, 'customer');
if (seenNow?.length === 2 && seenCustNow?.length === 2) {
  ok('once both have written, both are revealed — to both sides at the same moment');
} else if (seenNow && seenCustNow) {
  no(`after reciprocation the runner sees ${seenNow.length} and the customer ${seenCustNow.length}, expected 2 and 2`
     + ` [runner rows: ${JSON.stringify(seenNow)}] [customer rows: ${JSON.stringify(seenCustNow)}]`);
}

/* The refusal must be THE UNIQUE INDEX's refusal, not any refusal — the same trap as the goods
   gate. This assertion was green on its first run for the wrong reason: `reviews.booking_id` was
   still NOT NULL, so EVERY errand review failed with 23502 and "a second review is refused" was
   true of the first one too. It would have reported exactly the same pass with the unique index
   deleted. It now names the code it expects. */
const { error: dupErr } = await customer.rpc('submit_errand_review',
  { p_errand_id: eBid, p_scores: custScores });
if (dupErr && (dupErr.code === '23505' || /duplicate key|uniq_review_per_errand/i.test(errMsg(dupErr)))) {
  ok('a second review from the same side is refused BY THE UNIQUE INDEX (23505)');
} else if (dupErr) {
  no(`the second review was refused, but by ${dupErr.code}: ${errMsg(dupErr)} — not the one-per-side rule`);
} else no('🔴 the customer reviewed the same errand twice');

// ---------------------------------------------------------------- (m) it is the SAME engine
console.log('\n[m] 🔴 the errand review reaches the Step-7 engine — no second reputation system');

if (preProv?.breakdown && Number(preProv.breakdown.errands_counted) >= 1) {
  ok(`the settle-time snapshot already counted the errand (errands_counted=${preProv.breakdown.errands_counted}, receipt_compliance=${preProv.breakdown.receipt_compliance})`);
} else no('the provider snapshot does not count errands: ' + JSON.stringify(preProv?.breakdown ?? null));

await service.rpc('compute_reputation', { p_subject_type: 'provider', p_subject_id: runnerRow.id });
await service.rpc('compute_reputation', { p_subject_type: 'customer', p_subject_id: customerId });
const postProv = await snapOf('provider', runnerRow.id);
const postCust = await snapOf('customer', customerId);

const provUp = Number(postProv?.breakdown?.review_count) - Number(preProv?.breakdown?.review_count);
if (provUp === 1) ok(`the runner's review term grew by exactly the errand review (review_count ${preProv?.breakdown?.review_count} → ${postProv?.breakdown?.review_count})`);
else no(`the runner's review_count moved by ${provUp}, expected 1`);

const custUp = Number(postCust?.breakdown?.review_count) - Number(preCust?.breakdown?.review_count);
if (custUp === 1) ok(`the customer's review term grew too (review_count ${preCust?.breakdown?.review_count} → ${postCust?.breakdown?.review_count}) — bidirectional, in the same engine`);
else no(`the customer's review_count moved by ${custUp}, expected 1`);

// The one place a second engine would show itself: a table of errand-only reputation.
const { error: sepErr } = await service.from('errand_reputation').select('*').limit(1);
if (sepErr) ok('there is no separate errand reputation table — the engine is shared');
else no('🔴 an `errand_reputation` table exists — that is the second system the spec forbids');

// ---------------------------------------------------------------- (n) the visible half
console.log('\n[n] what each side is shown — the tier, never the arithmetic');

const { data: profRows, error: profErr } = await customer.rpc('runner_public_profile', { p_runner_id: runnerRow.id });
const prof = (profRows ?? [])[0] ?? null;
if (prof?.tier_code && prof?.tier_label && typeof prof?.errands_done === 'number') {
  ok(`the customer sees their runner as ${prof.tier_label} — ${prof.rating}★ over ${prof.total_reviews} reviews, ${prof.errands_done} errands settled`);
} else no('runner_public_profile returned nothing usable: ' + (errMsg(profErr) || JSON.stringify(prof)));

/* 🔴 SECURITY DEFINER BYPASSES COLUMN GRANTS. runner_public_profile runs as the table owner, so
   the withheld provider coordinates would come straight back if it had returned the composite row
   instead of named scalars. This is the check that would catch that regression. */
const leaked = Object.keys(prof ?? {}).filter((k) => /lat|lng|longitude|latitude|geo|phone|email|address|weight|floor_price/i.test(k));
if (leaked.length === 0) ok('and it carries no coordinates, no phone, no address and no weight');
else no('🔴 runner_public_profile leaks: ' + leaked.join(', '));

const { data: myDims, error: mdErr } = await runner.rpc('my_errand_dimensions');
if ((myDims ?? []).length > 0) {
  const keys = Object.keys(myDims[0]);
  ok(`the runner sees their own breakdown across ${myDims.length} dimension(s): ${myDims.map((d) => `${d.label} ${d.avg_score}`).join(', ')}`);
  if (!keys.includes('weight')) ok('the breakdown returns averages and counts, and no weight');
  else no('🔴 my_errand_dimensions returns the weights');
} else no('the runner got no dimension breakdown after being rated: ' + errMsg(mdErr));

const { data: custDims } = await customer.rpc('my_errand_dimensions');
if ((custDims ?? []).length === 0) ok('a customer gets an empty breakdown — it cannot be turned on a rival');
else no(`🔴 a non-runner read ${(custDims ?? []).length} dimension rows`);

const { data: ladder, error: ladderErr } = await anon
  .from('runner_tier_levels').select('code, label, min_errands, min_trust, goods_limit').order('rank');
if (!ladderErr && (ladder ?? []).length === 5 && ladder.some((t) => t.goods_limit === null)) {
  ok(`the ladder is public and complete signed out: ${ladder.map((t) => t.label).join(' → ')}, topping out uncapped`);
} else no('the tier ladder is not publicly readable: ' + (errMsg(ladderErr) || `${(ladder ?? []).length} rows`));

// ------------------------------------------------- (o) the errand has a real position
console.log('\n[o] 🔴 an errand gets a REAL position — and one we cannot place is refused');

/* WHAT THESE GUARD (20260906120000). The posting form never sent p_pickup_lat/p_pickup_lng, so
   pickup_geo was NULL on every errand ever posted — measured on this database: 3 errands, 3
   pincodes, 0 geos. Every geo clause was written `e.pickup_geo IS NULL OR ST_DWithin(...)`, and
   with a NULL geo that is not a loose filter, it is NO filter: wave 1, meant to give the ten
   nearest proven runners a head start inside 5 km, was notifying the top ten runners in India.
   Nothing failed, nothing logged, and the feed still said "Nothing open within 15 km". */

// A device fix stands on its own — no pincode needed, and it is recorded as measured, not derived.
const { data: gpsId, error: gpsErr } = await post(customer, { p_pickup_pincode: null });
if (gpsErr) no('a GPS-only errand was refused: ' + errMsg(gpsErr));
else {
  track(gpsId);
  const { data: g } = await service.from('errands')
    .select('pickup_lat, pickup_lng, pickup_pincode, pickup_geo_source').eq('id', gpsId).maybeSingle();
  if (g?.pickup_geo_source === 'device' && Number(g.pickup_lat).toFixed(5) === BASE.lat.toFixed(5)) {
    ok('a device fix posts with no pincode at all, and is stored as the coordinates given');
  } else no(`the device fix was not stored as given: ${JSON.stringify(g)}`);
  if (g && g.pickup_geo_source === 'device') ok('…and marked `device`, so a measured fix stays distinguishable from a derived one');
}

/* The pincode path still works, and lands somewhere DIFFERENT from the device fix — which is the
   whole reason the device fix is preferred. Compared against resolve_pincode's own answer rather
   than a hardcoded pair, so this cannot drift into asserting fabricated coordinates. */
const { data: anchorRows } = await service.rpc('resolve_pincode', { p_pincode: '400064' });
const anchor = Array.isArray(anchorRows) ? anchorRows[0] : anchorRows;
const { data: pinId, error: pinErr } = await post(customer, { p_pickup_lat: null, p_pickup_lng: null });
if (pinErr) no('a pincode-only errand was refused: ' + errMsg(pinErr));
else {
  track(pinId);
  const { data: p } = await service.from('errands')
    .select('pickup_lat, pickup_lng, pickup_geo_source').eq('id', pinId).maybeSingle();
  if (p?.pickup_geo_source === 'pincode' && anchor
      && Number(p.pickup_lat).toFixed(4) === Number(anchor.lat).toFixed(4)) {
    ok('no fix, a pincode: the SERVER resolves it — the client never decides where the errand is');
  } else no(`the pincode fallback did not place the errand on resolve_pincode's anchor: ${JSON.stringify(p)}`);
  if (p && Number(p.pickup_lat).toFixed(4) !== BASE.lat.toFixed(4)) {
    ok(`…and it is ~${Math.round(Math.abs(Number(p.pickup_lat) - BASE.lat) * 111)} km off the device fix — which is why the device fix goes first`);
  } else no('the pincode centroid and the device fix landed on the same point — one of them is not real');
}

// Neither. This used to post happily and then reach everybody.
const { error: nowhereErr } = await post(customer, {
  p_pickup_lat: null, p_pickup_lng: null, p_pickup_pincode: null,
});
if (/could not place/i.test(errMsg(nowhereErr))) ok('an errand with no fix and no pincode is refused, in those words');
else no('🔴 a placeless errand was accepted: ' + (errMsg(nowhereErr) || 'no error at all'));

// Half a coordinate is not half a position — pickup_geo's generated expression would drop it.
const { error: halfErr } = await post(customer, { p_pickup_lng: null, p_pickup_pincode: null });
if (/could not place/i.test(errMsg(halfErr))) ok('a latitude without a longitude is refused, not stored as a half-fix');
else no('🔴 a half coordinate was accepted: ' + (errMsg(halfErr) || 'no error at all'));

// A pincode we have no supply anywhere near cannot be invented into a location.
const { error: voidErr } = await post(customer, {
  p_pickup_lat: null, p_pickup_lng: null, p_pickup_pincode: '999999',
});
if (/could not place/i.test(errMsg(voidErr))) ok('an uncovered pincode is refused rather than guessed at');
else no('🔴 an uncovered pincode produced a location: ' + (errMsg(voidErr) || 'no error at all'));

/* THE PAYOFF. A row with no geo — inserted straight past post_errand, the way the 3 rows already
   in this table got there — must now reach NOBODY. Before this migration dispatch returned every
   qualifying runner on the platform for exactly this row. */
const { data: placeless } = await service.from('errands').insert({
  customer_id: customerId, category_id: saathi.id,
  title: 'VERIFY-SAATHI placeless fixture', description: 'no geo — safe to delete.',
  errand_fee: 55, goods_estimate: 0, pickup_address: ADDRESS, pickup_pincode: '400064',
}).select('id').maybeSingle();
/* Counted through a helper that THROWS on a query error rather than returning a tidy zero.
   The first version of this selected a column errand_dispatch_log does not have (`id` — its key
   is (errand_id, runner_id)), so PostgREST 400'd, `count` came back undefined, and `?? 0` read
   that as "nobody was told". The no-geo assertion below passed while proving nothing; only the
   control underneath it failed and gave the harness away. A count that cannot distinguish an
   empty result from a broken query is not evidence. */
const dispatchedTo = async (errandId, runnerId = null) => {
  let q = service.from('errand_dispatch_log')
    .select('errand_id', { count: 'exact', head: true }).eq('errand_id', errandId);
  if (runnerId) q = q.eq('runner_id', runnerId);
  const { count, error } = await q;
  if (error) throw new Error('dispatch-log count failed: ' + errMsg(error));
  return count ?? 0;
};

if (!placeless?.id) no('could not insert the placeless fixture');
else {
  track(placeless.id);
  // Wave 3: 40 km, no top_only gate — the widest rung, so a miss here is the radius, not the tier.
  await service.rpc('dispatch_errand_wave', { p_errand_id: placeless.id, p_wave: 3 });
  const told = await dispatchedTo(placeless.id);
  if (told === 0) ok('🔴 an errand with no geo now reaches NOBODY — the wave ladder stopped being decorative');
  else no(`🔴 a placeless errand was dispatched to ${told} runner(s) — the null escape is back`);

  /* The control. Without it the check above passes just as well when dispatch is broken for
     everyone — counted off the log rather than the wave's return value, because post_errand
     already fired wave 1 inline and the dedupe would make wave 3 return 0 for a runner it
     already told. */
  if (gpsId) {
    await service.rpc('dispatch_errand_wave', { p_errand_id: gpsId, p_wave: 3 });
    const near = await dispatchedTo(gpsId, runnerRow.id);
    if (near > 0) ok('…while the placed errand ~1 km away DID reach the runner — the filter is the geo, not a dead query');
    else no('the nearby placed errand reached nobody either — dispatch is broken for everyone');
  }

  const { data: feed } = await runner.rpc('open_errands', { p_radius_km: 40, p_limit: 100 });
  if (!(feed ?? []).some((r) => r.id === placeless.id)) {
    ok('and it never appears in a radius-filtered feed that could not have measured it');
  } else no('🔴 the placeless errand is listed under "within 40 km"');
}

// ------------------------------------------------- (p) an errand placed at its drop end
console.log('\n[p] 🔴 an errand placed only at its drop end still dispatches');

/* ⚠️ THE CUSTOMER FORM NO LONGER COLLECTS A SECOND STOP. It asks for one location — the anchor
   dispatch actually uses — and a destination is prose in the details. So this section is not
   covering a screen any more; it covers the RPC and the anchor underneath it, which still matter:

     - errands posted before that change carry drop_* data, and every read surface renders it;
     - post_errand keeps the 12-arg signature (narrowing it is a destructive migration for no
       gain) so any caller can still place an errand at its drop end;
     - dispatch and open_errands anchor on COALESCE(pickup_geo, drop_geo), and if that COALESCE
       ever regressed those legacy rows would silently stop being dispatchable.

   Do not delete these because the form stopped offering it — the data and the code paths are
   still live. See 20260907120000. */

const { data: dropId, error: dropErr } = await post(customer, {
  p_pickup_lat: null, p_pickup_lng: null, p_pickup_pincode: null,   // stop A: prose only
  p_drop_address: 'Office reception — VERIFY-SAATHI stop B',
  p_drop_lat: BASE.lat, p_drop_lng: BASE.lng,                        // stop B: the device fix
});
if (dropErr) no('an errand placed only at stop B was refused: ' + errMsg(dropErr));
else {
  track(dropId);
  const { data: d } = await service.from('errands')
    .select('pickup_lat, pickup_geo_source, drop_lat, drop_geo_source').eq('id', dropId).maybeSingle();
  if (d?.drop_geo_source === 'device' && d.pickup_lat === null) {
    ok('an errand placed only at its drop end is accepted — legacy rows and API callers still work');
  } else no(`stop B did not carry the fix on its own: ${JSON.stringify(d)}`);

  /* The point of the COALESCE anchor: unplaceable at A, this still has to reach runners. Before
     20260907120000 it could not even be posted, and had it been, dispatch would have found no
     anchor and told nobody. */
  await service.rpc('dispatch_errand_wave', { p_errand_id: dropId, p_wave: 3 });
  const reached = await dispatchedTo(dropId, runnerRow.id);
  if (reached > 0) ok('🔴 and it still reaches the runner — dispatch anchors on whichever end we could place');
  else no('a drop-anchored errand reached nobody — the COALESCE anchor is not working');

  const { data: dropFeed } = await runner.rpc('open_errands', { p_radius_km: 40, p_limit: 100 });
  const row = (dropFeed ?? []).find((r) => r.id === dropId);
  if (row && row.distance_km !== null) {
    ok(`the feed measures it from that same anchor (${row.distance_km} km) — the chip and the number agree`);
  } else no('the drop-anchored errand has no distance in the feed it was filtered into');
}

// Neither end placeable is still refused — opening the drop did not reopen the hole.
const { error: bothErr } = await post(customer, {
  p_pickup_lat: null, p_pickup_lng: null, p_pickup_pincode: null,
  p_drop_address: 'Somewhere', p_drop_lat: null, p_drop_lng: null, p_drop_pincode: null,
});
if (/could not place/i.test(errMsg(bothErr))) ok('an errand placeable at NEITHER end is still refused');
else no('🔴 an errand with no position at either end was accepted: ' + (errMsg(bothErr) || 'no error'));

} catch (e) {
  no('aborted: ' + errMsg(e));
} finally {
  await cleanup();
  console.log(`\nRESULT: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exit(fail ? 1 : 0);
}

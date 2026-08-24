/*
  Drives real Chrome through the Saathi errand flow.

  Why a browser check on top of verify-saathi's 48 DB assertions: three of the four properties that
  matter most here are invisible to the database.

    1. THE FORK. /services is the category directory and every tile links to
       /providers?category=… — the front of the escrow booking flow. Saathi must not go there. That
       is a routing decision made in the browser off engagement_model; the DB is green either way.
    2. THE ADDRESS ON SCREEN. errand_location() withholding it is a DB fact. What the RUNNER'S PAGE
       actually renders is not — a page that fetched the coarse feed and then also read the errand
       row, or that cached an earlier response, would leak an address the RPC never returned. So
       this sweeps the whole rendered document for the address string, not just the field it
       expects to find it in.
    3. THE REVEAL IS LIVE. /bookings/[id] once updated its status optimistically, so the effect that
       re-read the address fired while the RPC was still in flight and the provider sat looking at
       "unlocks once you accept" on a booking they had just accepted. The DB was right the whole
       time. The only way to catch that is to accept in the UI and read the screen WITHOUT
       reloading.
    4. NO CHECKOUT. Saathi's whole point is that Seva never holds the money. A Pay button appearing
       on an errand page would be the tax posture changing by accident.
    5. THE FORMULA STAYS OFF THE SCREEN (Phase 3). `errand_review_dimensions.weight` has no SELECT
       grant, so no client CAN render it — but "cannot" is what the last three bugs were, and a
       weight could still reach the page through a serialised props blob, a title attribute or a
       hardcoded fallback somebody wrote when the query looked empty. So every Phase-3 section
       sweeps the WHOLE DOCUMENT for the weight values, not the rendered text.
    6. /trust MUST RENDER SIGNED OUT. That is the entire point of the anon grant, and it is
       invisible to a check that happens to still hold a session — the page would look identical.

  Usage — credentials come from .env.local (see .env.example):
    node scripts/ui-check-saathi.mjs
*/
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { account, listAllUsers } from './lib/creds.mjs';

const APP = process.env.APP_URL ?? 'http://localhost:3000';
const customer = account('CUSTOMER');
const provider = account('PROVIDER');

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
);
const service = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });

let pass = 0, fail = 0, skip = 0;
const ok = (m) => { console.log('  ✓ PASS  ' + m); pass++; };
const no = (m) => { console.log('  ✗ FAIL  ' + m); fail++; };
const sk = (m) => { console.log('  – SKIP  ' + m); skip++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => { try { readFileSync(p); return true; } catch { return false; } });

// ---------------------------------------------------------------- CDP plumbing
let ws = null, msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(method + ' timed out')); } }, 45000);
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page JS error: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r.result?.value;
}
async function waitFor(expression, { timeout = 25000, label = expression } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await evaluate(expression)) return true; } catch { /* mid-navigation */ }
    await sleep(300);
  }
  throw new Error('timed out waiting for: ' + label);
}
/* main, never body — the layout is <AuthGate><main>{children}</main></AuthGate>, so body carries
   the navbar and footer and a body-scoped assertion happily passes against an empty page. */
const mainText = () => evaluate(`(() => { const m = document.querySelector('main'); return m ? m.innerText : ''; })()`);
/* …but a LEAK sweep must read everything the document renders, including chrome, titles and any
   attribute that might carry the string. An address leaking through a tooltip is still a leak. */
const wholeDocument = () => evaluate(`document.documentElement.outerHTML`);

const REACT_SET = `
function reactSet(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}`;
const SESSION = "!!localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('sb-')) || '')";

async function signInAs(email, password, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await evaluate('localStorage.clear()').catch(() => {});
    await send('Page.navigate', { url: `${APP}/auth/signin` });
    await waitFor("!!document.querySelector('input[type=password]')", { label: 'the sign-in form' });
    await sleep(2500);   // hydration: fill too early and the form submits empty, silently
    await evaluate(`(() => {
      ${REACT_SET}
      const em = document.querySelector('input[type=email]') || document.querySelectorAll('input')[0];
      const pw = document.querySelector('input[type=password]');
      reactSet(em, ${JSON.stringify(email)});
      reactSet(pw, ${JSON.stringify(password)});
      return true;
    })()`);
    await evaluate(`(() => { const f = document.querySelector('form'); if (f) { f.requestSubmit ? f.requestSubmit() : f.submit(); return true; } return false; })()`);
    try { await waitFor(SESSION, { label: 'a stored Supabase session', timeout: 15000 }); }
    catch { continue; }
    // Always read back WHO you are — see the password-manager note in the browser memory.
    const who = await evaluate(`(() => { try { return JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('sb-')))).user.email; } catch { return null; } })()`);
    if (who === email) return true;
  }
  throw new Error(`could not sign in as ${label}`);
}

async function goto(path, marker, label) {
  await evaluate(`window.location.assign(${JSON.stringify(path)})`);
  await sleep(700);
  await waitFor(`(() => { const m = document.querySelector('main'); return !!m && m.innerText.length > 30; })()`,
    { label: `${path} to get past the auth gate`, timeout: 45000 });
  const body = await evaluate('document.body.innerText');
  if (/This page could not be found/.test(body)) throw new Error(`${path} rendered a 404`);
  if (marker) {
    /* A marker timeout must say what the page ACTUALLY showed. "Timed out waiting for the runner
       dashboard" is indistinguishable between a broken page, a slow fetch and a probe looking for
       the wrong string — and the third is the likeliest. Printing the first lines of `main` turns
       a guess into a reading. */
    try { await waitFor(marker, { label: label ?? `${path} to render`, timeout: 45000 }); }
    catch (e) {
      const saw = (await mainText()).replace(/\s+/g, ' ').slice(0, 240);
      throw new Error(`${e.message} — ${path} rendered instead: "${saw}"`);
    }
  }
}

// ---------------------------------------------------------------- run
let chrome = null;
const madeErrands = [];
try {
  if (!CHROME) { console.log('Cannot run: Chrome not found.'); process.exit(0); }
  if (!customer.email || !provider.email) { console.log('Cannot run: missing CUSTOMER_*/PROVIDER_* credentials.'); process.exit(0); }
  try {
    const r = await fetch(APP, { signal: AbortSignal.timeout(45000) });
    if (!r.ok && r.status >= 500) throw new Error('bad status');
  } catch { console.log(`Cannot run: dev server not answering on ${APP} — start \`npm run dev\`.`); process.exit(0); }

  // Fixture: the runner account must be an approved Saathi runner, and the errand must be near
  // their base or the feed correctly shows nothing. Both are set up out of band, as data.
  const { data: saathi } = await service.from('service_categories').select('id').eq('slug', 'saathi').maybeSingle();
  if (!saathi) { console.log('Cannot run: no saathi category — push 20260829120000.'); process.exit(0); }
  /* Ask about THIS provider, never enumerate. The first version of this fixture selected every
     approved provider and searched the result client-side — at 1,085 providers PostgREST returned
     the first 1,000 (and the .limit(500) cut it further), test1 was not among them, and the script
     aborted with "the PROVIDER account is not an approved provider" about an account that is
     approved. Same shape as the catalog / admin-queue / verify-step9 truncations. Test the
     property, don't enumerate the population. */
  const users = await listAllUsers(service);
  const runnerUser = users.find((u) => u.email === provider.email);
  const customerUser = users.find((u) => u.email === customer.email);
  if (!runnerUser || !customerUser) { console.log('Cannot run: test accounts not found in auth.users.'); process.exit(0); }
  const { data: runnerRow } = await service.from('service_providers')
    .select('id, user_id, status, latitude, longitude').eq('user_id', runnerUser.id).maybeSingle();
  if (!runnerRow) { console.log('Cannot run: the PROVIDER account owns no service_providers row.'); process.exit(0); }
  if (runnerRow.status !== 'approved') {
    await service.from('service_providers').update({ status: 'approved' }).eq('id', runnerRow.id);
  }
  await service.from('provider_services').upsert(
    { provider_id: runnerRow.id, category_id: saathi.id }, { onConflict: 'provider_id,category_id' });

  const profile = mkdtempSync(join(tmpdir(), 'seva-cdp-saathi-'));
  chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=9227', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage',
    '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(500);
    try { target = (await (await fetch('http://127.0.0.1:9227/json/list')).json()).find((t) => t.type === 'page'); }
    catch { /* not up yet */ }
  }
  if (!target) throw new Error('Chrome did not expose a debugging target');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log('driving real Chrome (headless) against ' + APP + '\n');

  // ───────────────────────────────────────────────────────── (a) the fork
  console.log('[a) the category directory forks on the engagement model]');
  await signInAs(customer.email, customer.password, 'the customer');
  await goto('/services', `document.querySelectorAll('main a[href]').length > 20`, 'the category grid');

  const links = await evaluate(`(() => {
    const out = {};
    for (const a of document.querySelectorAll('main a[href]')) {
      const h2 = a.querySelector('h2');
      if (h2) out[h2.innerText.trim()] = a.getAttribute('href');
    }
    return out;
  })()`);
  const saathiHref = Object.entries(links).find(([name]) => /saathi/i.test(name))?.[1] ?? null;
  if (saathiHref === '/services/saathi') {
    ok('the Saathi tile goes to the errand flow, not to /providers?category=saathi');
  } else {
    no(`the Saathi tile points at ${saathiHref ?? 'nothing — the tile is missing'}`);
  }
  const escrowTile = links['Electrician'] ?? links['Plumber'] ?? null;
  if (escrowTile && escrowTile.startsWith('/providers?category=')) {
    ok(`every other category still goes to the booking flow (Electrician → ${escrowTile})`);
  } else {
    no(`an escrow category was diverted away from checkout: ${escrowTile}`);
  }

  // ───────────────────────────────────────────────────────── (b) posting
  console.log('\n[b) a customer posts an errand through the form]');
  await goto('/services/saathi', `document.body.innerText.includes('Saathi')`, 'the Saathi hub');
  const hub = await mainText();
  /upi|directly/i.test(hub)
    ? ok('the hub states the money goes directly to the runner')
    : no('the hub does not say who the money goes to');
  /escrow|pay now|checkout/i.test(hub) && !/no escrow|doesn't hold|does not hold/i.test(hub)
    ? no('the hub talks about escrow or a checkout')
    : ok('there is no checkout language on the hub');

  await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => /post an errand/i.test(x.textContent)); if (b) { b.click(); return true; } return false; })()`);
  await waitFor(`!!document.querySelector('#errand-title')`, { label: 'the post form' });
  await sleep(1500);   // hydration again: this form is controlled

  const MARKER = `UI-CHECK-SAATHI ${Date.now()}`;
  const ADDRESS = `Flat 9C, ${MARKER}, off the main road`;
  await evaluate(`(() => {
    ${REACT_SET}
    reactSet(document.querySelector('#errand-title'), 'Collect a parcel');
    reactSet(document.querySelector('#errand-desc'), 'Reception closes at 7pm. Ask for Sharma.');
    reactSet(document.querySelector('#errand-fee'), '70');
    reactSet(document.querySelector('#errand-goods'), '0');
    reactSet(document.querySelector('#errand-pickup'), ${JSON.stringify(ADDRESS)});
    const pin = [...document.querySelectorAll('input')].find(i => i.getAttribute('aria-label') === 'Pincode');
    if (pin) reactSet(pin, '400064');
    return true;
  })()`);
  await sleep(500);
  await evaluate(`(() => { const f = document.querySelector('main form'); if (f) { f.requestSubmit(); return true; } return false; })()`);
  await waitFor(`/\\/services\\/saathi\\/[0-9a-f-]{36}/.test(location.pathname)`,
    { label: 'the new errand page', timeout: 40000 });
  const errandId = await evaluate('location.pathname.split("/").pop()');
  madeErrands.push(errandId);
  ok(`the form posted an errand and landed on its page (${errandId.slice(0, 8)})`);

  // Put it where the runner actually is, so the coarse feed has something in range. The address
  // TEXT is unchanged — it is the leak marker, and it must survive this.
  await service.from('errands').update({
    pickup_lat: Number(runnerRow.latitude) + 0.01, pickup_lng: Number(runnerRow.longitude),
  }).eq('id', errandId);

  await waitFor(`document.querySelector('main').innerText.includes('Looking for a runner')`,
    { label: 'the posted status' });
  const detail = await mainText();
  detail.includes(ADDRESS) ? ok('the CUSTOMER sees their own address on the errand page')
                           : no('the customer cannot see the address they just typed');
  /₹70/.test(detail) ? ok('the fee is stated') : no('the fee is not on the page');
  /nothing to pay|to pay by upi|paid directly|doesn.t hold/i.test(detail)
    ? ok('the money block says the payment happens directly, by UPI') : no('the money block does not explain the UPI payment');

  // 🔴 there is no way to pay Seva from this page, and there must never be one
  const payControls = await evaluate(`(() => {
    const els = [...document.querySelectorAll('main button, main a')];
    return els.filter(e => /^(pay now|pay ₹|proceed to pay|checkout|add money|pay securely)/i.test(e.innerText.trim())).map(e => e.innerText.trim());
  })()`);
  payControls.length === 0
    ? ok('🔴 the errand page offers no way to pay Seva — no checkout, no escrow, no wallet top-up')
    : no('🔴 a payment control appeared on an errand page: ' + payControls.join(', '));

  // ───────────────────────────────────────────────────────── (c) the runner feed
  console.log('\n[c) the runner feed is coarse, on screen as well as in the RPC]');
  await signInAs(provider.email, provider.password, 'the runner');
  await goto('/services/saathi/runner', `document.body.innerText.includes('Errands near you')`, 'the runner feed');
  await waitFor(`!!document.querySelector('[data-errand="${errandId}"]')`,
    { label: 'the posted errand to reach the feed', timeout: 40000 });
  ok('the runner sees the errand in their feed');

  const feedHtml = await wholeDocument();
  if (feedHtml.includes(MARKER)) {
    no('🔴 THE ADDRESS LEAKED INTO THE FEED — the marker is in the rendered document');
  } else {
    ok('🔴 the address is nowhere in the feed document — not in text, markup or any attribute');
  }
  const feedText = await mainText();
  /400064/.test(feedText) ? ok('the coarse pincode IS shown — enough to judge the trip')
                          : no('the feed shows no locality at all, which is not coarse but blind');
  /km away|m away/.test(feedText) ? ok('a distance is shown') : no('no distance on the feed card');
  /new runner|bronze|silver|gold|platinum/i.test(feedText)
    ? ok('the tier card renders with the runner\'s current rung') : no('no tier is shown to the runner');
  /handle up to|any amount/i.test(feedText)
    ? ok('and it states what the tier actually buys — how much of the customer\'s money they may hold')
    : no('the tier is shown as a badge with no consequence attached');

  // ───────────────────────────── (c2) an over-limit errand is shown, marked, not hidden
  const { data: big } = await service.from('errands').insert({
    customer_id: customerUser.id,
    category_id: saathi.id, title: 'Buy a washing machine', description: 'Over-tier fixture.',
    errand_fee: 200, goods_estimate: 25000,
    pickup_address: 'Over-limit fixture address', pickup_pincode: '400064',
    pickup_lat: Number(runnerRow.latitude) + 0.01, pickup_lng: Number(runnerRow.longitude),
  }).select('id').maybeSingle();
  if (big) madeErrands.push(big.id);
  await evaluate('window.location.reload()');
  await waitFor(`!!document.querySelector('[data-errand="${big?.id}"]')`,
    { label: 'the over-limit errand on the feed', timeout: 40000 });
  /* Located by data-errand, not by text. Matching on innerText finds every ancestor AND descendant
     whose text starts the same way, and picking one of them at random is how a probe reports "no
     accept button" about a card that has one. */
  const gated = await evaluate(`(() => {
    const card = document.querySelector('[data-errand="${big?.id}"]');
    if (!card) return null;
    return {
      text: card.innerText,
      withinLimit: card.getAttribute('data-within-limit'),
      takeButtons: [...card.querySelectorAll('button')].filter(b => /take it/i.test(b.innerText)).length,
    };
  })()`);
  if (!gated) { no('could not read the over-limit card'); }
  else {
    gated.takeButtons === 0
      ? ok('🔴 an over-limit errand offers NO accept button — the gate is visible in the UI, not just the DB')
      : no('🔴 an over-limit errand still offers "Take it"');
    /above your|needs/i.test(gated.text)
      ? ok('and it says why, naming the tier — shown and explained, never hidden')
      : no('the over-limit card gives no reason');
  }

  // ───────────────────────────────────────────────────────── (d) the LIVE reveal
  console.log('\n[d) 🔴 accepting reveals the address WITHOUT a reload]');
  const clicked = await evaluate(`(() => {
    const card = document.querySelector('[data-errand="${errandId}"]');
    const b = card && [...card.querySelectorAll('button')].find(x => /take it/i.test(x.innerText));
    if (b) { b.click(); return true; } return false;
  })()`);
  if (!clicked) throw new Error('the accept button was not on the card — the feed did not render it');
  await waitFor(`location.pathname === '/services/saathi/${errandId}'`,
    { label: 'the errand page after accepting', timeout: 40000 });

  /* A marker that does NOT survive a reload. If the address only appears after the page reloads,
     this flag is gone and the check fails — which is precisely the bug it exists to catch. */
  await evaluate(`window.__saathiNoReload = true`);
  await waitFor(`document.querySelector('main').innerText.includes(${JSON.stringify(MARKER)})`,
    { label: 'the address to appear for the accepted runner', timeout: 30000 });
  const stillSamePage = await evaluate('window.__saathiNoReload === true');
  stillSamePage
    ? ok('🔴 the address appeared on the SAME page load — the reveal is live, not reload-gated')
    : no('the address only appeared after a reload — the reveal races the transition RPC');

  const runnerView = await mainText();
  /open in google maps/i.test(runnerView)
    ? ok('navigation is delegated to Google Maps') : no('no Open in Google Maps control after the reveal');

  // ───────────────────────────────────────────────────────── (e) still no checkout
  console.log('\n[e) the runner\'s view has no Seva money in it either]');
  const runnerPay = await evaluate(`(() => [...document.querySelectorAll('main button, main a')]
    .filter(e => /^(pay|checkout|escrow|withdraw|top up)/i.test(e.innerText.trim())).map(e => e.innerText.trim()))()`);
  runnerPay.length === 0
    ? ok('no payment, escrow or wallet control anywhere on the runner\'s errand page')
    : no('a money control appeared for the runner: ' + runnerPay.join(', '));
  /seva.{0,20}fee|charged to the runner/i.test(runnerView) || /₹/.test(runnerView)
    ? ok('the money is stated as an amount to settle between the two of them')
    : sk('the money block was not on screen to read');

  // ─────────────────────────────────────────── (f) /trust is readable SIGNED OUT
  console.log('\n[f) the public trust page — read before anyone signs up]');
  /* 🔴 SIGNED OUT IS THE WHOLE POINT, so the session is destroyed rather than merely navigated
     away from. Most of this page's readers have not joined: it answers "what will I be judged on"
     for somebody deciding whether to become a runner at all. Checking it while signed in would
     pass identically whether or not the anon grant exists — which is the only thing under test. */
  await evaluate('localStorage.clear()').catch(() => {});
  await send('Page.navigate', { url: `${APP}/trust` });
  await waitFor(`(() => { const h = document.querySelector('main h1'); return !!h && /how trust works/i.test(h.innerText); })()`,
    { label: '/trust to render signed out', timeout: 45000 });
  /* 🔴 THE HEADING IS STATIC; THE DIMENSIONS AND THE LADDER ARE FETCHED. Snapshotting once the h1
     is up reads the page before either query lands and reports "0/8 dimensions" about a page that
     renders all eight a moment later — which is what the first run of this section did. Wait for
     the DB-driven content specifically, and let the assertions below report a genuine absence. */
  await waitFor(`document.querySelector('main').innerText.includes('Honesty with money')`,
    { label: 'the dimensions to arrive from the DB (anon read)', timeout: 30000 }).catch(() => {});
  /* ⚠️ CASE-INSENSITIVE, ALWAYS. The tier badges carry Tailwind `uppercase`, so innerText reads
     back "PLATINUM" and a `.includes('Platinum')` times out against a ladder that is rendering
     perfectly — which is exactly what the previous run reported as "the ladder is incomplete". */
  await waitFor(`/platinum/i.test(document.querySelector('main').innerText)`,
    { label: 'the tier ladder to arrive from the DB (anon read)', timeout: 30000 }).catch(() => {});
  const stillSignedOut = await evaluate(SESSION);
  stillSignedOut
    ? no('the page only rendered because a session came back — this proves nothing about anon')
    : ok('🔴 /trust renders with NO session — the page a prospective runner can actually read');

  const trust = await mainText();
  const dimsOnPage = ['Honesty with money', 'Care', 'Speed', 'Communication',
                      'Reachable', 'Clear instructions', 'Paid fairly', 'Respect']
    .filter((d) => trust.includes(d));
  dimsOnPage.length === 8
    ? ok(`all 8 dimensions are named, both directions (${dimsOnPage.length}/8) — read out of the DB, not restated`)
    : no(`only ${dimsOnPage.length}/8 dimensions rendered: missing ${['Honesty with money','Care','Speed','Communication','Reachable','Clear instructions','Paid fairly','Respect'].filter(d => !trust.includes(d)).join(', ')}`);
  /Did they charge you what the bill said/i.test(trust)
    ? ok('and each carries its QUESTION, not just a noun')
    : no('the dimension help text did not render');

  const rungs = ['New', 'Bronze', 'Silver', 'Gold', 'Platinum']
    .filter((t) => new RegExp(t, 'i').test(trust));
  rungs.length === 5 && /₹300/.test(trust) && /₹8,000/.test(trust) && /no limit/i.test(trust)
    ? ok('the whole ladder is on screen with its limits — ₹300 through uncapped')
    : no(`the ladder is incomplete: ${rungs.join(', ')}`);
  /nothing to buy have no limit/i.test(trust)
    ? ok('the goods-free exemption is stated where a new runner will read it')
    : no('the goods-free exemption is not explained on /trust');

  /* 🔴 THE WEIGHTS MUST NOT BE ANYWHERE IN THE DOCUMENT. Not the rendered text — the DOCUMENT.
     A weight leaking through a title attribute, a data-* attribute or a serialised props blob is
     still published. The DB withholds the column, so this should be impossible; the check exists
     because "impossible" is what the last three bugs were. */
  const trustHtml = await wholeDocument();
  const weightLeaks = ['0.40', '0.25', '0.20', '0.15', '0.30']
    .filter((w) => trustHtml.includes(w));
  weightLeaks.length === 0
    ? ok('🔴 no dimension weight appears anywhere in the document — not in text, attributes or props')
    : no('🔴 a weight is present in the page source: ' + weightLeaks.join(', '));
  /formula behind the number is ours/i.test(trust)
    ? ok('and the page says plainly that it is withholding it, and why')
    : sk('the "what we don\'t publish" section did not render');

  // ─────────────────────────────────── (g) the rating form explains itself
  console.log('\n[g) rating at the point of rating — the questions, never the arithmetic]');
  /* A settled errand is built as DATA, not driven through the UI: sections (c)–(e) already proved
     the flow, and re-running it here would spend two minutes to reach a state the database can
     simply be told about. What CANNOT be built as data is what the screen does with it. */
  const { data: done } = await service.from('errands').insert({
    customer_id: customerUser.id, runner_id: runnerRow.id, category_id: saathi.id,
    title: 'Collect a parcel from the depot', description: 'Settled fixture for the rating form.',
    errand_fee: 120, goods_estimate: 0, final_goods_cost: 0, status: 'settled',
    pickup_address: 'Rating fixture address', pickup_pincode: '400064',
    pickup_lat: Number(runnerRow.latitude) + 0.01, pickup_lng: Number(runnerRow.longitude),
    accepted_at: new Date(Date.now() - 7200e3).toISOString(),
    completed_at: new Date(Date.now() - 3600e3).toISOString(),
  }).select('id').maybeSingle();
  if (!done) throw new Error('could not build the settled errand fixture');
  madeErrands.push(done.id);

  await signInAs(customer.email, customer.password, 'the customer');
  await goto(`/services/saathi/${done.id}`, `document.querySelector('main').innerText.includes('Rate your runner')`,
    'the rating form on a settled errand');

  const form = await evaluate(`(() => {
    const main = document.querySelector('main');
    const labels = [...main.querySelectorAll('label')].map(l => l.innerText.trim());
    const groups = [...main.querySelectorAll('[role=group]')];
    return {
      text: main.innerText,
      groups: groups.length,
      starsPerGroup: groups.map(g => g.querySelectorAll('button').length),
      labels,
      overall: /overall/i.test(main.innerText),
      submitDisabled: [...main.querySelectorAll('button')].some(b => /rate all|submit rating/i.test(b.innerText) && b.disabled),
    };
  })()`);

  form.groups === 4 && form.starsPerGroup.every((n) => n === 5)
    ? ok('four dimensions, five stars each — the customer\'s side of the form')
    : no(`the form has ${form.groups} groups: ${JSON.stringify(form.starsPerGroup)}`);
  /Did they charge you what the bill said/i.test(form.text) && /Did it take about as long/i.test(form.text)
    ? ok('🔴 every dimension is explained AT the point of rating, in a question a person can answer')
    : no('the dimensions are named but not explained on the form');
  !form.overall
    ? ok('🔴 there is NO overall-score control — the star is computed from these, never typed')
    : no('🔴 an "overall" field exists — it could disagree with its own components');
  form.submitDisabled
    ? ok('and submit is refused until all four are answered (the RPC refuses a partial anyway)')
    : no('the form offers to submit an unanswered rating');

  const formHtml = await wholeDocument();
  const formLeaks = ['0.40', '0.25', '0.20', '0.15'].filter((w) => formHtml.includes(w));
  formLeaks.length === 0
    ? ok('🔴 the rating form carries no weights either — the DB withholds the column, so it cannot')
    : no('🔴 a weight reached the rating form: ' + formLeaks.join(', '));

  // ─────────────────────────────────── (h) submitting, and the one-sided reveal
  console.log('\n[h) 🔴 the reveal is one-sided until both have written]');
  await evaluate(`(() => {
    for (const g of document.querySelectorAll('main [role=group]')) {
      const stars = [...g.querySelectorAll('button')];
      stars[3]?.click();   // 4 of 5, on every dimension
    }
    return true;
  })()`);
  await sleep(600);
  const submitted = await evaluate(`(() => {
    const b = [...document.querySelectorAll('main button')].find(x => /submit rating/i.test(x.innerText));
    if (b && !b.disabled) { b.click(); return true; } return false;
  })()`);
  submitted ? ok('the form accepted four answers and enabled submit') : no('submit never became available');

  await waitFor(`document.querySelector('main').innerText.includes('Ratings')`,
    { label: 'the ratings section after submitting', timeout: 30000 });
  const afterCustomer = await mainText();
  /isn.t shown yet|unlock/i.test(afterCustomer)
    ? ok('🔴 the customer is told the runner\'s rating is NOT SHOWN YET — never "they haven\'t rated you"')
    : no('the un-revealed counterpart is described wrongly, or not at all: ' + afterCustomer.slice(-200));
  !/Clear instructions|Reachable/i.test(afterCustomer)
    ? ok('and none of the runner\'s answers are on screen — the reveal really is withheld')
    : no('🔴 the runner\'s dimensions leaked before reciprocation');
  /What you said/i.test(afterCustomer)
    ? ok('their own rating is shown back to them, so they know what they wrote')
    : no('the customer cannot see their own submitted rating');

  // ─────────────────────────────────── (i) the runner's side of the same errand
  console.log('\n[i) the runner: their own breakdown, and the customer\'s view of them]');
  await signInAs(provider.email, provider.password, 'the runner');
  await goto(`/services/saathi/${done.id}`, `document.querySelector('main').innerText.includes('Rate your customer')`,
    'the runner\'s rating form');
  const runnerForm = await mainText();
  /Could you reach them|Did you know what to do/i.test(runnerForm)
    ? ok('🔴 the runner is asked about the CUSTOMER — different questions, bidirectional by design')
    : no('the runner\'s form asks the customer\'s questions');
  !/Rate your runner/i.test(runnerForm)
    ? ok('and is not offered the customer\'s form as well')
    : no('both forms rendered for one person');

  await goto('/services/saathi/runner',
    `/errands near you/i.test(document.querySelector('main').innerText)`,
    'the runner dashboard');
  const dash = await mainText();
  /What customers rate you on/i.test(dash)
    ? ok('the dashboard shows the runner their own per-dimension breakdown')
    : no('the dimension breakdown is missing from the runner dashboard');
  /Honesty with money/i.test(dash)
    ? ok('named by dimension, so a weak one is legible rather than buried in one number')
    : no('the breakdown rendered without dimension names');
  /errands settled/i.test(dash) && /(New|Bronze|Silver|Gold|Platinum) runner/i.test(dash)
    ? ok('alongside the tier and the count that earns the next one')
    : no('the tier card lost its tier or its count');
  /* The spec asks the dashboard for tier + SCORE + progress + breakdown. The score used to live
     only inside the progress-to-next sentence, so a Platinum runner never saw it — asserted
     unconditionally here, because the conditional version is the bug. */
  /trust score/i.test(dash)
    ? ok('and the trust score itself, shown unconditionally — not only while there is a rung left')
    : no('the runner cannot see their own trust score on the dashboard');
  /How trust works/i.test(dash)
    ? ok('and links to /trust, so the rules are one click from the ladder')
    : no('no route from the dashboard to the public explanation');

  const dashHtml = await wholeDocument();
  const dashLeaks = ['0.40', '0.25', '0.15'].filter((w) => dashHtml.includes(w));
  dashLeaks.length === 0
    ? ok('🔴 and the breakdown carries no weights — averages and counts only')
    : no('🔴 a weight reached the runner dashboard: ' + dashLeaks.join(', '));

  // ─────────────────────────────────── (j) what the CUSTOMER sees about the runner
  console.log('\n[j) the runner\'s record, as the customer sees it]');
  await signInAs(customer.email, customer.password, 'the customer');
  await goto(`/services/saathi/${done.id}`, `document.querySelector('main').innerText.includes('Your runner')`,
    'the runner card on the customer\'s view');
  const card = await evaluate(`(() => {
    const main = document.querySelector('main');
    const h = [...main.querySelectorAll('h2')].find(x => /your runner/i.test(x.innerText));
    const sec = h && h.closest('section');
    return sec ? sec.innerText : null;
  })()`);
  if (!card) { no('the runner card did not render for the customer'); }
  else {
    /(New|Bronze|Silver|Gold|Platinum) runner/i.test(card)
      ? ok('the customer sees the runner\'s TIER — the gate is common knowledge on both sides')
      : no('no tier badge on the runner card: ' + card.replace(/\n/g, ' | '));
    /review/i.test(card) && /errands settled/i.test(card)
      ? ok('with the star, the review count and the errands behind it')
      : no('the runner card is missing the record behind the badge');
    /* The ladder's floors are written in TRUST SCORE, so that is the number that has to be on the
       card beside the badge — a star average next to a tier it did not determine invites the
       reader to conclude the badge is wrong. */
    /trust score/i.test(card)
      ? ok('and the trust score the tier was actually measured against')
      : no('the customer sees a tier badge but not the score behind it');
  }
  const custHtml = await wholeDocument();
  const custLeaks = ['0.40', '0.25', '0.20', '0.15'].filter((w) => custHtml.includes(w));
  custLeaks.length === 0
    ? ok('🔴 no weights on the customer\'s side either')
    : no('🔴 a weight reached the customer view: ' + custLeaks.join(', '));

} catch (e) {
  no('aborted: ' + (e?.message ?? e));
} finally {
  if (madeErrands.length) await service.from('errands').delete().in('id', madeErrands);
  try { ws?.close(); } catch { /* already gone */ }
  try { chrome?.kill(); } catch { /* already gone */ }
  console.log(`\nRESULT: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exit(fail ? 1 : 0);
}

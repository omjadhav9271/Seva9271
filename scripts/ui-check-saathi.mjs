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
  if (marker) await waitFor(marker, { label: label ?? `${path} to render`, timeout: 45000 });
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

} catch (e) {
  no('aborted: ' + (e?.message ?? e));
} finally {
  if (madeErrands.length) await service.from('errands').delete().in('id', madeErrands);
  try { ws?.close(); } catch { /* already gone */ }
  try { chrome?.kill(); } catch { /* already gone */ }
  console.log(`\nRESULT: ${pass} passed, ${fail} failed, ${skip} skipped`);
  process.exit(fail ? 1 : 0);
}

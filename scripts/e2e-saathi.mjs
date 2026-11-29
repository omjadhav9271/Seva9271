/* End-to-end check of the whole Saathi loop, in a real browser, on a phone-sized screen:
   customer posts from the home page → runner takes it from the feed → starts → finishes →
   customer confirms payment → both see it settled. Then deletes the errand and its notifications.

   Usage (dev server running, test accounts in .env.local):
     npm i --no-save playwright-core@1.49.1      # once; does not touch package.json
     BROWSER_PATH=/snap/bin/brave node scripts/e2e-saathi.mjs [--keep]
   Screenshots go to scripts/lab/out/e2e/. The errand is titled "[LAB] e2e …" so the launch
   metrics ignore it even if cleanup is skipped. */
import fs from 'fs';
import { createClient } from '@supabase/supabase-js';

const { chromium } = await import('playwright-core').catch(() => {
  console.error('playwright-core is not installed. Run: npm i --no-save playwright-core@1.49.1');
  process.exit(1);
});

const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8')
  .split('\n').filter((l) => l.includes('=') && !l.startsWith('#'))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const BASE = process.env.APP_URL ?? 'http://localhost:3000';
const OUT = 'scripts/lab/out/e2e';
const KEEP = process.argv.includes('--keep');
fs.mkdirSync(OUT, { recursive: true });
const KURLA = { latitude: 19.0726, longitude: 72.8845 };
const TITLE = `[LAB] e2e ${Date.now()}`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined, headless: true });
async function session(role) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    geolocation: KURLA, permissions: ['geolocation'] });
  const page = await ctx.newPage();
  page.errs = [];
  page.on('console', (m) => { if (m.type() === 'error') page.errs.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => page.errs.push('PAGEERROR ' + e.message.slice(0, 200)));
  await page.goto(BASE + '/auth/signin', { waitUntil: 'networkidle' });
  await page.fill('input[type=email]', env[role + '_EMAIL']);
  await page.fill('input[type=password]', env[role + '_PASSWORD']);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/auth'), { timeout: 30000 });
  return page;
}
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
let step = 0;
async function stage(name, fn) {
  step += 1;
  const t = Date.now();
  try { await fn(); log(`✓ ${step}. ${name} (${Date.now() - t} ms)`); }
  catch (e) { log(`✗ ${step}. ${name}: ${e.message.split('\n')[0]}`); throw e; }
}

const cust = await session('CUSTOMER');
const run = await session('PROVIDER');
let errandUrl;
try {
  await stage('customer opens the form from home', async () => {
    await cust.goto(BASE + '/', { waitUntil: 'networkidle' });
    await cust.getByRole('link', { name: 'Pick up medicines' }).click();
    await cust.waitForSelector('#errand-title');
    if ((await cust.inputValue('#errand-title')) !== 'Pick up medicines') throw new Error('title not prefilled');
  });
  await stage('customer fills and posts', async () => {
    await cust.fill('#errand-title', TITLE);
    await cust.fill('#errand-desc', 'Automated end-to-end check. Collect a strip of paracetamol and bring it to the gate.');
    await cust.waitForFunction(() => /Pinned to your location|Use my location/.test(document.body.innerText));
    const use = cust.getByRole('button', { name: /Use my location/ });
    if (await use.count()) await use.click();
    await cust.waitForFunction(() => /Pinned to your location/.test(document.body.innerText), null, { timeout: 10000 });
    log('   location pinned automatically');
    const addr = cust.locator('input[placeholder*="Flat"], textarea[placeholder*="Flat"]').first();
    if (await addr.count()) await addr.fill('Gate 2, Kurla station road (test)');
    await shot(cust, '01-customer-form');
    await cust.getByRole('button', { name: /Post the errand/ }).click();
    await cust.waitForURL(/\/services\/saathi\/[0-9a-f-]{36}/, { timeout: 30000 });
    errandUrl = cust.url();
    await cust.waitForTimeout(2000);
    await shot(cust, '02-customer-posted');
  });
  await stage('runner sees it in the feed and takes it', async () => {
    await run.goto(BASE + '/services/saathi/runner', { waitUntil: 'networkidle' });
    await run.waitForTimeout(2000);
    await shot(run, '03-runner-feed');
    const card = run.locator('div', { hasText: TITLE }).filter({ has: run.locator('button') }).last();
    if (!(await card.count())) throw new Error('errand not in runner feed');
    const btn = card.locator('button').filter({ hasText: /take|accept/i }).first();
    log('   take button:', (await btn.textContent())?.trim(), 'disabled=', await btn.isDisabled());
    await btn.click();
    await run.waitForURL(/\/services\/saathi\/[0-9a-f-]{36}/, { timeout: 30000 });
    await run.waitForTimeout(1500);
    await shot(run, '04-runner-accepted');
  });
  await stage('customer sees runner assigned (realtime, no reload)', async () => {
    await cust.waitForFunction(() => /Runner assigned/.test(document.body.innerText), null, { timeout: 15000 });
    await shot(cust, '05-customer-assigned');
  });
  await stage('runner starts', async () => {
    await run.getByRole('button', { name: /I.m on it/ }).click();
    await run.waitForFunction(() => /Under way/.test(document.body.innerText), null, { timeout: 15000 });
  });
  await stage('runner finishes without a photo', async () => {
    await run.getByRole('button', { name: /Done — record the bill/ }).click();
    await run.getByRole('button', { name: /Record it and finish/ }).click();
    await run.waitForFunction(() => /pay by UPI/i.test(document.body.innerText), null, { timeout: 15000 });
    await shot(run, '06-runner-done');
  });
  await stage('customer confirms payment', async () => {
    await cust.waitForFunction(() => /I.ve paid/.test(document.body.innerText), null, { timeout: 15000 });
    await shot(cust, '07-customer-pay');
    await cust.getByRole('button', { name: /I.ve paid/ }).click();
    await cust.waitForFunction(() => /Settled/.test(document.body.innerText), null, { timeout: 15000 });
    await cust.waitForTimeout(1500);
    await shot(cust, '08-customer-settled');
  });
  await stage('runner sees settled', async () => {
    await run.reload({ waitUntil: 'networkidle' });
    await run.waitForFunction(() => /Settled/.test(document.body.innerText), null, { timeout: 15000 });
    await shot(run, '09-runner-settled');
  });
  console.log('\nPASS: the full Saathi loop works end to end.');
} catch {
  process.exitCode = 1;
} finally {
  console.log('ERRAND', errandUrl);
  const id = errandUrl?.match(/[0-9a-f-]{36}/)?.[0];
  if (id && !KEEP) {
    const service = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } });
    await service.from('notifications').delete().eq('link', `/services/saathi/${id}`);
    await service.from('notifications').delete().like('message', `%${TITLE}%`);
    const { error } = await service.from('errands').delete().eq('id', id);
    console.log(error ? `cleanup failed: ${error.message}` : 'cleanup: errand and its notifications deleted');
  }
  console.log('customer errors', JSON.stringify(cust.errs));
  console.log('runner errors', JSON.stringify(run.errs));
  await browser.close();
}

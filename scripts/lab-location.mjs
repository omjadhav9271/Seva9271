/*
  Location matching lab — does an errand reach the RIGHT runners, in the right order?

  Input: a scenario file (scripts/lab/scenarios/*.json) of real places — Google Maps links or
  "lat,lng" — for runners and errands, plus what you EXPECT to happen. The lab then:

    1. creates throwaway runners at those points (approved Saathi runners, rating/tier/online as
       given) and a throwaway customer — every account is <something>@seva-lab.test;
    2. posts each errand through the REAL `post_errand` RPC as that customer (so the live dispatch
       cascade runs exactly as in production), then forces the later waves the cron would run
       after 60 s / 300 s;
    3. reads errand_dispatch_log: who was told, in which wave, in which order, how far away;
    4. checks the expectations, prints a report, and writes JSON + Markdown + an HTML map to
       scripts/lab/out/;
    5. deletes everything it created (pass --keep to leave it for a look in the UI, then run
       `node scripts/lab-location.mjs --cleanup` to remove it).

  Usage:
    node scripts/lab-location.mjs scripts/lab/scenarios/example-kurla.json
    node scripts/lab-location.mjs <scenario.json> --keep
    node scripts/lab-location.mjs --cleanup

  Scenario format (see example-kurla.json):
    {
      "name": "Kurla basics",
      "runners": [
        { "id": "R1", "at": "https://maps.app.goo.gl/…" | "19.0726,72.8845",
          "rating": 4.6, "tier": 2, "online": true, "note": "next to the station" }
      ],
      "errands": [
        { "id": "E1", "pickup": "<place>", "drop": "<place, optional>", "goods": 0, "fee": 120,
          "expect": { "first": "R1", "wave1": ["R1","R2"], "reached": ["R3"], "never": ["R9"] } }
      ]
    }
    expect.first   — the runner who must be in the EARLIEST wave that reached anyone
                     (everyone in one wave is notified at the same moment, so there is no
                     "first" inside a wave)
    expect.wave1   — runners that must be in wave 1 (others may be too)
    expect.reached — runners that must be told in SOME wave
    expect.never   — runners that must never be told
*/
import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readEnvLocal } from './lib/creds.mjs';

const env = { ...readEnvLocal(), ...process.env };
const URL_ = env.NEXT_PUBLIC_SUPABASE_URL, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !ANON || !SERVICE) { console.log('Cannot run: Supabase keys missing from .env.local'); process.exit(0); }
const service = createClient(URL_, SERVICE, { auth: { persistSession: false } });

const DOMAIN = 'seva-lab.test';
const OUT = 'scripts/lab/out';
const args = process.argv.slice(2);
const KEEP = args.includes('--keep');

/* ─────────────────────────────────────────── locations */
// Accepts "lat,lng", or any Google Maps URL form; short links (maps.app.goo.gl) are resolved by
// following the redirect. Returns { lat, lng }.
async function place(input) {
  const s = String(input).trim();
  const plain = s.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (plain) return check(+plain[1], +plain[2], s);
  let url = s;
  if (/goo\.gl|g\.co\//.test(url)) {
    for (let i = 0; i < 5; i++) {
      const r = await fetch(url, { redirect: 'manual' });
      const loc = r.headers.get('location');
      if (!loc) break;
      url = new URL(loc, url).toString();
    }
  }
  const dec = decodeURIComponent(url);
  const m = dec.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)          // the pin itself
    ?? dec.match(/[?&](?:q|query|ll|center|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/)
    ?? dec.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);                     // the map centre (last resort)
  if (!m) throw new Error(`Could not read a location from: ${s}\n  Tip: in Google Maps, long-press the spot and copy the "lat, lng" numbers instead.`);
  return check(+m[1], +m[2], s);
}
function check(lat, lng, src) {
  if (!(lat > 6 && lat < 37 && lng > 68 && lng < 98)) throw new Error(`Not in India: ${src} → ${lat},${lng}`);
  return { lat, lng };
}
const km = (a, b) => {
  const R = 6371, r = (d) => d * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/* ─────────────────────────────────────────── users */
async function labUsers() {
  const out = [];
  for (let page = 1; ; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    out.push(...data.users.filter((u) => u.email?.endsWith('@' + DOMAIN)));
    if (data.users.length < 1000) break;
  }
  return out;
}

async function makeUser(email, password, fullName) {
  const { data, error } = await service.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { full_name: fullName, lab: true },
  });
  if (error) throw new Error(`create ${email}: ${error.message}`);
  return data.user.id;
}

async function cleanup() {
  const users = await labUsers();
  if (!users.length) { console.log('Nothing to clean: no @' + DOMAIN + ' accounts.'); return; }
  const ids = users.map((u) => u.id);
  // Errands first (their events, dispatch log, attempts, offers, reviews cascade), then any
  // notification about a lab errand that reached a NON-lab runner, then providers, then users.
  const { data: errs } = await service.from('errands').select('id').in('customer_id', ids);
  const errandIds = (errs ?? []).map((e) => e.id);
  if (errandIds.length) await service.from('errands').delete().in('id', errandIds);
  await service.from('notifications').delete().like('message', '%[LAB]%');
  await service.from('notifications').delete().in('user_id', ids);
  const { data: sps } = await service.from('service_providers').select('id').in('user_id', ids);
  const spIds = (sps ?? []).map((p) => p.id);
  if (spIds.length) {
    await service.from('provider_services').delete().in('provider_id', spIds);
    const { error } = await service.from('service_providers').delete().in('id', spIds);
    if (error) console.log('  ! providers: ' + error.message);
  }
  let gone = 0;
  for (const u of users) {
    const { error } = await service.auth.admin.deleteUser(u.id);
    if (error) console.log(`  ! ${u.email}: ${error.message}`); else gone++;
  }
  console.log(`Cleaned up: ${errandIds.length} errands, ${spIds.length} runners, ${gone}/${users.length} accounts.`);
}

if (args.includes('--cleanup')) { await cleanup(); process.exit(0); }

/* ─────────────────────────────────────────── scenario */
const file = args.find((a) => a.endsWith('.json'));
if (!file) { console.log('Usage: node scripts/lab-location.mjs <scenario.json> [--keep] | --cleanup'); process.exit(1); }
const sc = JSON.parse(readFileSync(file, 'utf8'));
const slug = basename(file, '.json').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
const run = Date.now().toString(36);

if ((await labUsers()).length) {
  console.log('Leftover lab accounts found from an earlier --keep run; removing them first.');
  await cleanup();
}

console.log(`\nLocation lab — ${sc.name ?? slug}\n`);
for (const r of sc.runners) r.pos = await place(r.at);
for (const e of sc.errands) {
  e.pickupPos = e.pickup ? await place(e.pickup) : null;
  e.dropPos = e.drop ? await place(e.drop) : null;
  if (!e.pickupPos && !e.dropPos) throw new Error(`${e.id}: needs a pickup or a drop`);
}

const { data: saathi } = await service.from('service_categories').select('id').eq('slug', 'saathi').single();
const { data: waves } = await service.from('errand_dispatch_waves').select('*').order('wave');

let report = null;
try {
  /* runners */
  for (const r of sc.runners) {
    r.userId = await makeUser(`runner-${slug}-${r.id.toLowerCase()}-${run}@${DOMAIN}`, `Lab#${run}#${r.id}`, `Lab Runner ${r.id}`);
    const { data, error } = await service.from('service_providers').insert({
      user_id: r.userId, category_id: saathi.id, business_name: `Lab Runner ${r.id}`,
      bio: r.note ?? 'Location lab runner', experience_years: 1, hourly_rate: 100,
      latitude: Number(r.pos.lat.toFixed(6)), longitude: Number(r.pos.lng.toFixed(6)),
      address: r.note ?? 'lab', is_available: r.online !== false,
    }).select('id').single();
    if (error) throw new Error(`runner ${r.id}: ${error.message}`);
    r.spId = data.id;
    // Born pending and zeroed by trg_provider_birth; approval + the lab's chosen standing is a
    // separate update, the same way the seed scripts do it.
    const { error: upErr } = await service.from('service_providers').update({
      status: 'approved', is_verified: true, kyc_status: 'verified', upi_vpa: `lab${r.id.toLowerCase()}@upi`,
      reputation_score: r.rating ?? 0, rating: r.rating ?? 0, trust_tier: r.tier ?? 1,
      is_available: r.online !== false,
    }).eq('id', r.spId);
    if (upErr) throw new Error(`approve runner ${r.id}: ${upErr.message}`);
  }
  const { data: check } = await service.from('service_providers')
    .select('id, reputation_score, trust_tier, status, is_available, upi_vpa').in('id', sc.runners.map((r) => r.spId));
  for (const r of sc.runners) {
    const c = check.find((x) => x.id === r.spId);
    r.actual = c;
    if (Number(c.reputation_score) !== Number(r.rating ?? 0) || Number(c.trust_tier) !== Number(r.tier ?? 1)) {
      console.log(`  ⚠ ${r.id}: DB kept rating ${c.reputation_score} / tier ${c.trust_tier} (asked ${r.rating ?? 0} / ${r.tier ?? 1}) — a guard overrides it`);
    }
  }
  console.log(`  ${sc.runners.length} runners placed.`);

  /* customer */
  const custEmail = `customer-${slug}-${run}@${DOMAIN}`, custPass = `Lab#${run}#cust`;
  const custId = await makeUser(custEmail, custPass, 'Lab Customer');
  const anon = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { error: siErr } = await anon.auth.signInWithPassword({ email: custEmail, password: custPass });
  if (siErr) throw new Error('customer sign-in: ' + siErr.message);

  const bySp = new Map(sc.runners.map((r) => [r.spId, r]));
  const results = [];
  for (const e of sc.errands) {
    const { data: errandId, error } = await anon.rpc('post_errand', {
      p_title: `[LAB] ${e.id} ${e.title ?? 'location test'}`,
      p_description: `[LAB] location lab errand ${e.id}`,
      p_errand_fee: e.fee ?? 100, p_goods_estimate: e.goods ?? 0,
      p_pickup_address: e.pickupPos ? `[LAB] pickup ${e.id}` : null, p_pickup_pincode: e.pickupPincode ?? null,
      p_pickup_lat: e.pickupPos?.lat ?? null, p_pickup_lng: e.pickupPos?.lng ?? null,
      p_drop_address: e.dropPos ? `[LAB] drop ${e.id}` : null, p_drop_pincode: e.dropPincode ?? null,
      p_drop_lat: e.dropPos?.lat ?? null, p_drop_lng: e.dropPos?.lng ?? null,
    });
    if (error) { results.push({ id: e.id, error: error.message, checks: [] }); continue; }
    // post_errand ran the cascade (wave 1, and further only if wave 1 reached nobody). Run the
    // waves the cron would run later, so the report shows the full ladder.
    // Only the waves that have not run yet — re-running one would tell the runners its cap left
    // out, which production never does (the cascade always moves to the NEXT wave).
    const { data: att } = await service.from('errand_dispatch_attempts').select('wave').eq('errand_id', errandId);
    const ran = Math.max(0, ...(att ?? []).map((a) => a.wave));
    for (const w of waves.filter((x) => x.wave > ran)) await service.rpc('dispatch_errand_wave', { p_errand_id: errandId, p_wave: w.wave });

    const { data: log } = await service.from('errand_dispatch_log')
      .select('runner_id, wave, created_at').eq('errand_id', errandId).order('wave').order('created_at');
    const anchor = e.pickupPos ?? e.dropPos;
    const told = (log ?? []).map((l, i) => {
      const r = bySp.get(l.runner_id);
      return { order: i + 1, wave: l.wave, runner: r ? r.id : 'non-lab', spId: l.runner_id,
               km: r ? +km(anchor, r.pos).toFixed(2) : null, rating: r?.rating ?? null, tier: r?.tier ?? null };
    });
    const nonLab = told.filter((t) => t.runner === 'non-lab').length;

    const ex = e.expect ?? {};
    const labTold = told.filter((t) => t.runner !== 'non-lab');
    const checks = [];
    const ok = (pass, msg) => checks.push({ pass, msg });
    const firstWave = told[0]?.wave;
    if (ex.first) {
      const t = labTold.find((x) => x.runner === ex.first);
      ok(Boolean(t) && t.wave === firstWave,
        `${ex.first} is in the earliest wave that reached anyone (wave ${firstWave ?? '–'}; ${ex.first} ${t ? 'was in wave ' + t.wave : 'was never told'})`);
    }
    for (const id of ex.wave1 ?? []) ok(labTold.some((t) => t.runner === id && t.wave === 1),
      `${id} is in wave 1 (got ${labTold.find((t) => t.runner === id)?.wave ? 'wave ' + labTold.find((t) => t.runner === id).wave : 'never told'})`);
    for (const id of ex.reached ?? []) ok(labTold.some((t) => t.runner === id), `${id} is told in some wave`);
    for (const id of ex.never ?? []) ok(!labTold.some((t) => t.runner === id),
      `${id} is never told${labTold.some((t) => t.runner === id) ? ` (was told in wave ${labTold.find((t) => t.runner === id).wave})` : ''}`);

    // Everyone in a wave is notified in one transaction, so order inside a wave is invisible to
    // runners — UNLESS the wave hit its max_runners cap. Then the ranking (reputation first,
    // distance second — backlog G2) decided who got a slot, and a nearer runner may have been cut.
    const inversions = [];
    for (const w of new Set(told.map((t) => t.wave))) {
      const cap = waves.find((x) => x.wave === w)?.max_runners;
      const inW = told.filter((t) => t.wave === w);
      if (cap && inW.length >= cap) {
        const cut = missed0(w).filter((m) => m.km <= (waves.find((x) => x.wave === w)?.radius_km ?? 0));
        inversions.push(`wave ${w} was FULL (${inW.length}/${cap}); ranking chose who got in` +
          (cut.length ? ` — left out though in range: ${cut.map((m) => `${m.runner} (${m.km} km, ★${m.rating})`).join(', ')}` : ''));
      }
    }
    function missed0(w) {
      return sc.runners.filter((r) => !labTold.some((t) => t.runner === r.id && t.wave <= w) && r.online !== false)
        .map((r) => ({ runner: r.id, km: +km(anchor, r.pos).toFixed(2), rating: r.rating ?? 0 }));
    }
    const missed = sc.runners.filter((r) => !labTold.some((t) => t.runner === r.id))
      .map((r) => ({ runner: r.id, km: +km(anchor, r.pos).toFixed(2), online: r.online !== false, rating: r.rating ?? 0, tier: r.tier ?? 1 }));
    results.push({ id: e.id, errandId, anchor, told, nonLab, checks, inversions, missed });
  }
  await anon.auth.signOut();

  report = { scenario: sc.name ?? slug, ranAt: new Date().toISOString(), waves, runners: sc.runners.map(({ id, pos, rating, tier, online, note }) => ({ id, pos, rating, tier, online: online !== false, note })), errands: sc.errands.map(({ id, pickupPos, dropPos, goods, fee }) => ({ id, pickupPos, dropPos, goods, fee })), results };
} finally {
  if (!KEEP) await cleanup();
  else console.log(`\n--keep: lab data left in place. Remove it with: node scripts/lab-location.mjs --cleanup`);
}

/* ─────────────────────────────────────────── report */
let pass = 0, fail = 0;
const md = [`# Location lab — ${report.scenario}`, '', `Run ${report.ranAt}. Waves: ` +
  report.waves.map((w) => `${w.wave}: ≤${w.radius_km} km${w.top_only ? ' (proven runners only)' : ''}, max ${w.max_runners}, after ${w.after_secs}s`).join(' · '), ''];
for (const r of report.results) {
  console.log(`\n■ ${r.id}`);
  md.push(`## ${r.id}`, '');
  if (r.error) { console.log('  ✗ could not post: ' + r.error); md.push(`✗ could not post: ${r.error}`, ''); fail++; continue; }
  md.push('| # | wave | runner | km | rating | tier |', '|---|---|---|---|---|---|');
  for (const t of r.told) {
    console.log(`  ${String(t.order).padStart(2)}. wave ${t.wave}  ${t.runner.padEnd(8)} ${t.km ?? '–'} km  ★${t.rating ?? '–'}  tier ${t.tier ?? '–'}`);
    md.push(`| ${t.order} | ${t.wave} | ${t.runner} | ${t.km ?? '–'} | ${t.rating ?? '–'} | ${t.tier ?? '–'} |`);
  }
  if (!r.told.length) { console.log('  (nobody was told)'); md.push('| – | – | nobody | | | |'); }
  if (r.nonLab) console.log(`  (+ ${r.nonLab} real runners outside the lab were also in range)`);
  md.push('');
  for (const c of r.checks) { console.log(`  ${c.pass ? '✓' : '✗'} ${c.msg}`); md.push(`- ${c.pass ? '✓' : '✗'} ${c.msg}`); c.pass ? pass++ : fail++; }
  for (const i of r.inversions) { console.log(`  ⚠ ${i}`); md.push(`- ⚠ ${i}`); }
  for (const m of r.missed) { const why = `${m.runner} never told — ${m.km} km, ${m.online ? 'online' : 'offline'}, ★${m.rating}, tier ${m.tier}`; console.log(`  · ${why}`); md.push(`- · ${why}`); }
  md.push('');
}
console.log(`\n${pass} expectations met, ${fail} failed.`);
md.push(`**${pass} expectations met, ${fail} failed.**`);

mkdirSync(OUT, { recursive: true });
const stem = join(OUT, `${slug}-${run}`);
writeFileSync(stem + '.json', JSON.stringify(report, null, 2));
writeFileSync(stem + '.md', md.join('\n'));
writeFileSync(stem + '.html', mapHtml(report));
console.log(`Report: ${stem}.md  ·  map: ${stem}.html`);
process.exit(fail ? 1 : 0);

function mapHtml(rep) {
  return `<!doctype html><meta charset="utf-8"><title>Lab map — ${rep.scenario}</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<style>body{margin:0;font:14px system-ui;background:#111;color:#eee}#map{height:72vh}#side{padding:12px 16px}
select{font:inherit;padding:4px}.k{display:inline-block;width:10px;height:10px;border-radius:50%;margin:0 4px 0 12px}</style>
<div id="side"><b>${rep.scenario}</b> — errand: <select id="pick"></select>
<span class="k" style="background:#22c55e"></span>wave 1<span class="k" style="background:#eab308"></span>wave 2
<span class="k" style="background:#f97316"></span>wave 3<span class="k" style="background:#6b7280"></span>not told
<span class="k" style="background:#3b82f6"></span>errand<div id="list"></div></div><div id="map"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<script>const R=${JSON.stringify(rep)};const C={1:'#22c55e',2:'#eab308',3:'#f97316'};
const map=L.map('map');L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);
let layer=L.layerGroup().addTo(map);const pick=document.getElementById('pick');
R.results.forEach((r,i)=>pick.add(new Option(r.id,i)));
function show(i){layer.clearLayers();const r=R.results[i];const e=R.errands.find(x=>x.id===r.id);const pts=[];
 for(const [p,lab] of [[e.pickupPos,'pickup'],[e.dropPos,'drop']]) if(p){pts.push([p.lat,p.lng]);L.circleMarker([p.lat,p.lng],{radius:10,color:'#3b82f6',fillOpacity:.9}).bindTooltip(r.id+' '+lab,{permanent:true}).addTo(layer);}
 for(const w of R.waves){const a=r.anchor;if(a)L.circle([a.lat,a.lng],{radius:w.radius_km*1000,color:C[w.wave]||'#888',fill:false,weight:1,dashArray:'4'}).addTo(layer);}
 for(const run of R.runners){const t=(r.told||[]).find(x=>x.runner===run.id);const col=t?C[t.wave]||'#888':'#6b7280';pts.push([run.pos.lat,run.pos.lng]);
  L.circleMarker([run.pos.lat,run.pos.lng],{radius:7,color:col,fillOpacity:.9}).bindTooltip(run.id+(t?' #'+t.order+' (w'+t.wave+')':' –')+' ★'+(run.rating??0)+(run.online?'':' offline'),{permanent:true,direction:'right'}).addTo(layer);}
 map.fitBounds(pts,{padding:[40,40]});
 document.getElementById('list').innerHTML=(r.error?'<p>✗ '+r.error+'</p>':'')+(r.checks||[]).map(c=>'<div>'+(c.pass?'✓':'✗')+' '+c.msg+'</div>').join('')+(r.inversions||[]).map(x=>'<div>⚠ '+x+'</div>').join('');}
pick.onchange=()=>show(+pick.value);show(0);</script>`;
}

# Seva — Working Backlog (from the Nov 2026 outside review)

Living list. Pick items up alongside whatever task is in hand; tick them off with the commit that closes them.
Context: after a 3-month pause (last commit 7 Sep 2026) the product had a strong engine and no real users.
Decision (24 Nov 2026): **finish ONE service end to end — Saathi (errand runner) — before anything else.**
All other categories stay hidden (`is_live = false`) until Saathi works for real users.

## Status key
`[ ]` open · `[~]` in progress · `[x]` done · `[?]` needs a decision from Om

---

## A. Broken now (fix first)
- [x] A1 `/admin/disputes` list fails: "more than one relationship was found for 'errands' and 'service_providers'". Name the FK in the embed.
- [x] A2 `/notifications` loads every row (~50,000px). Now 30 per page + "Show older"; unread is a server count (was capped at 1,000 rows).
- [x] A3 Booking timeline duplicate events — NOT an app bug: test scripts inserted `requested→cancelled` rows straight into `booking_events` (null actor, same ms timestamp, impossible from the booking's real state). ~63k such rows. Goes away with the clean production DB (B2).
- [x] A4 Missing favicon (404) — placeholder `app/icon.svg` until the real brand (D2).
- [x] A5 Errand disputes: admin got "booking not found" for contacts (errand disputes have no booking_id); page said "release escrow", showed refund text, empty timeline/chat, 3× 400s. Fixed 29 Nov.
- [ ] A6 **Stuck errands — no timer after `posted`.** Live: "Big monthly shop at DMart" `accepted` since 6 Sep (84 days), never flagged. Proposal ready, NOT applied: `supabase/proposed/seva_errand_timers.sql` (reminders + admin escalation, no status/money changes). Auto-settle is a `[?]` decision inside it.

## B. House in order
- [~] B1 Merge `backup/errand-runner` into `main` (live DB already runs its migrations). Fast-forwarded locally; not pushed yet.
- [ ] B2 Separate **staging** and **production** Supabase projects. Production starts clean (no seed, no test data).
- [~] B3 CI: typecheck + build on every push. `.github/workflows/ci.yml` written; build verified locally with placeholder keys; goes live on push.
- [ ] B4 Deploy to Vercel on a real domain; support email on that domain (not a personal Gmail).
- [ ] B5 Error monitoring (Sentry or equivalent).

## C. The front door (Indian users)
- [ ] C1 Phone OTP login (keep email as fallback). SMS provider needed.
- [x] C2 Public landing page at `/` for signed-out visitors (`components/landing.tsx`); `/how-it-works` public too. Gate check 63/63.
- [ ] C3 Public, shareable runner/provider profiles (`/p/<slug>`) — growth loop + SEO.
- [x] C4 Installable PWA: manifest + icons (Brave installability check clean). No service worker on purpose.
- [ ] C5 Hindi (then Marathi/Kannada) on runner-facing screens.
- [ ] C6 WhatsApp notifications (Gupshup/Interakt) behind the existing `notify()`.

## D. Product & copy
- [~] D1 Copy pass: done for home, nav, footer (no "Soon"), admin, how-it-works, runner application, profile, errand disputes. Still to read: bookings/wallet (hidden), legal pages.
- [ ] D2 Real logo/brand (replace 🙏 emoji).
- [x] D3 Wallet chip hidden while Saathi-only (errands never touch the wallet).
- [x] D4 `lib/surface.ts` SAATHI_ONLY (on unless `NEXT_PUBLIC_SEVA_SURFACE=full`): /providers and /services send non-admins to the errand page; menus show errands only. Code kept.
- [?] D5 Refund fairness: after a full refund the provider "keeps −₹6" (pays our fee on a refunded job). Decide.
- [?] D6 Regulated/odd categories (Home-Visit Doctor, Elderly Care, Cow Dung) — keep hidden until there is a plan.

## E. Business model & trust
- [ ] E1 Replace "You owe Seva ₹X" IOU with **prepaid runner credits / weekly pass** (Razorpay → webhook → append-only wallet). Accepting an errand requires credit.
- [?] E2 Reposition Saathi toward trust-heavy errands (queues, paperwork, help for elderly parents) rather than speed delivery.
- [ ] E3 DPDP compliance check on KYC storage (Aadhaar masking, retention, deletion).
- [?] E4 Launch area = where Om physically is (data says Mumbai 4000xx, CLAUDE.md says Bengaluru). Decide.

## F. Measure (week-10 decision)
- [x] F1 Launch numbers on `/admin` (`lib/metrics.ts`, `/api/admin/metrics`); unit test in CI; matched an independent count against the live DB.

## Parked until real data exists
Playbook Steps 12–15 (full reputation engine, fraud detection, RFQ, tiers/subscriptions/tracking), DigiLocker, the 25 other categories.

## G. Matching quality (most important feature)
- [~] G1 Location matching lab — `scripts/lab-location.mjs` built and working on two example scenarios (Kurla). Waiting for Om's real Google Maps points.
- [?] G2 **Confirmed by the lab** (example-dense: a ★4.1 runner 270 m away lost wave 1 to ten runners 3.9 km away). Fix drafted, NOT applied: `supabase/proposed/seva_dispatch_blended_rank.sql`. Original note: dispatch orders by reputation FIRST, distance second, within a wave's radius: a 4.5★ runner 14 km away is told before a 4.4★ runner 300 m away. Likely needs a blended score (distance + trust), as `search_providers` does.
- [?] G3 Dispatch uses the runner's static, ~250 m grid-snapped BASE, not where they are now. For errands "now", a runner's live position (while online) probably matters.

## H. Test tooling (added 29 Nov 2026)
- `scripts/e2e-saathi.mjs` — the whole errand loop in a real browser (post → take → start → finish → pay → settled), phone-sized, cleans up after itself. `npm i --no-save playwright-core@1.49.1` once.
- `scripts/test-metrics.mjs` — launch-number definitions (runs in CI).
- `scripts/ui-check-auth-gate.mjs` — runs on Linux with `CHROME_PATH=/snap/bin/brave node --experimental-websocket …`.

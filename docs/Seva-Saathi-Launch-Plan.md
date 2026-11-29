# Seva — Saathi Launch Plan (one service, end to end)

Goal: a stranger can sign up, post an errand, get it done, pay, and rate; a stranger can become a runner and earn;
the admin can run all of it from `/admin`. One step at a time; each ends with typecheck + build green,
a browser check of the flow it touches, and a commit. Backlog items (`docs/Seva-Backlog.md`) are fixed alongside.

| # | Step | Done when | Backlog |
|---|---|---|---|
| 1 ✅ | **Baseline** — merge `backup/errand-runner` → `main`, fix admin disputes list, fix 404, typecheck+build green, CI | `main` = live DB; `/admin/disputes` lists errand + booking disputes; CI runs on push | A1 A4 B1 B3 |
| 2 ◐ | **Location matching lab** (built; waiting for real points) — Om gives real Google Maps points; script creates tagged dummy customers + runners there (`@seva-lab.test`), posts errands, records who each dispatch wave reaches, in what order, at what distance; compares with the expected answer; cleans up | a written report per scenario (expected vs actual runners); ranking/radius bugs found are fixed and re-run green; zero lab rows left behind | new: G1 |
| 3 | **Staging / production split** — new prod Supabase project, migrations applied clean, env per environment, Vercel deploy on a domain | prod has zero seed/test rows; staging keeps the test data; app deployed | B2 B4 B5 |
| 4 ✅ | **Saathi-only surface** — hide `/providers`, escrow booking entry points, other categories, wallet chip where unused | a customer can only reach Saathi; nothing dead or misleading on screen | D3 D4 D6 |
| 5 | **Phone OTP** — sign in / sign up by phone; signup happens at the moment of posting | new user posts first errand in < 1 min with only a phone | C1 |
| 6 ◐ | **Public front door** (landing ✅; runner page + public profiles left) — landing page, "Become a runner" page, public runner profiles | signed-out visitor understands Seva and can start | C2 C3 |
| 7 | **Runner onboarding (Saathi)** — selfie, one ID (masked), UPI ID, area, hours → admin approve/reject with reason | new runner goes from signup to approved in one sitting + one admin click | E3 |
| 8 | **Errand state machine hardening** — one `transition_errand`, `payment_claimed` state, two-sided UPI confirm, UPI deep link, auto-settle | every errand ends settled, cancelled, expired or disputed; no orphan states | A3 |
| 9 | **Runner credits / weekly pass** — Razorpay → webhook → append-only ledger; accept requires credit; fee deducted on settle | no "you owe Seva" anywhere; fee collected 100% | E1 D5 |
| 10 | **Notifications outbox + WhatsApp** — outbox table, minute worker, WhatsApp → push → SMS fallback, retries | every state change reaches the right person even if a provider is down | C6 A2 |
| 11 ◐ | **Timers** (drafted in supabase/proposed/, not applied) — expire, nudge, escalate, auto-settle for every waiting state | no errand can sit in any state without a timer | — |
| 12 | **Admin live board** — stuck highlighting, assign runner by hand, call either party, runner credits/suspend | admin can rescue any errand in < 1 min | — |
| 13 ✅ | **Metrics** — the five launch numbers on `/admin` | numbers match SQL | F1 |
| 14 ◐ | **PWA + Hindi + copy pass + brand** (PWA ✅, copy pass mostly) | installs on Android; runner screens in Hindi; no engineer copy | C4 C5 D1 D2 |
| 15 | **Dress rehearsal** — full end-to-end run on production with real phones (customer, runner, admin) | 10 real errands completed with no manual DB edits | — |

Decisions needed from Om (before the step that uses them):
- Launch area (Step 3/6): Mumbai or Bengaluru — `[?]`
- Runner fee model (Step 9): weekly pass vs per-errand credits — `[?]`
- WhatsApp Business number + provider (Step 10): start Meta approval now — `[?]`
- SMS provider for OTP (Step 5): MSG91 / Twilio — `[?]`

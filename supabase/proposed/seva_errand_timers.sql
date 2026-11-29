-- PROPOSED — NOT APPLIED. Launch plan Step 11 ("no errand can sit in any state without a timer").
-- To apply: copy to supabase/migrations/<timestamp>_seva_errand_timers.sql and push.
--
-- WHY. Only `posted` has a clock today (sweep_errand_dispatch widens, nudges, expires). Once a
-- runner accepts, nothing watches the errand: `accepted`, `in_progress` and `completed` can sit
-- forever with nobody told. Live proof on 29 Nov 2026: "Big monthly shop at DMart" has been
-- `accepted` since 6 Sep — 84 days — and no person or screen has flagged it.
--
-- WHAT. Every in-flight state gets an owner and two clocks: a reminder to whoever must act next,
-- then an escalation to the admins (and the other party) if it is still stuck. Reminders and
-- escalations only — this changes NO status and moves NO money, so it needs no policy decision.
-- Auto-settle of a `completed` errand IS a policy decision and is left as a commented block at the
-- end for Om to switch on.
--
-- Each step fires once per errand: it records an errand_events row (from = to = current status,
-- meta.event = the rule's code) and skips any errand that already has it. Clocks run from
-- accepted_at / the in_progress event / completed_at.

CREATE OR REPLACE FUNCTION public.sweep_errand_lifecycle()
RETURNS TABLE (reminded int, escalated int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r RECORD;
  v_rem int := 0;
  v_esc int := 0;
BEGIN
  FOR r IN
    WITH flight AS (
      SELECT e.id, e.title, e.status, e.customer_id, sp.user_id AS runner_user,
             CASE e.status
               WHEN 'accepted'    THEN e.accepted_at
               WHEN 'in_progress' THEN COALESCE((SELECT max(ev.created_at) FROM errand_events ev
                                                  WHERE ev.errand_id = e.id AND ev.to_status = 'in_progress'
                                                    AND ev.from_status = 'accepted'), e.accepted_at)
               WHEN 'completed'   THEN e.completed_at
             END AS since
        FROM errands e
        LEFT JOIN service_providers sp ON sp.id = e.runner_id
       WHERE e.status IN ('accepted', 'in_progress', 'completed')
    ),
    rules(status, code, after_mins, who, title, message, tone) AS (VALUES
      ('accepted',    'remind_start',     30,   'runner',
       'Have you set off?',
       'Tap "I''m on it" when you start, or hand the errand back so someone else can take it.', 'warning'),
      ('accepted',    'escalate_start',   120,  'admin+customer',
       'Your runner has not started yet',
       'We have asked them, and our team is checking. You can cancel from the errand page if you no longer need it.', 'warning'),
      ('in_progress', 'remind_finish',    240,  'runner',
       'Still on this errand?',
       'Mark it done with a photo when you finish, or tell your customer by phone if something has changed.', 'warning'),
      ('in_progress', 'escalate_finish',  720,  'admin',
       'Errand under way for 12 hours', 'Check on it.', 'warning'),
      ('completed',   'remind_pay',       60,   'customer',
       'Your runner is waiting to be paid',
       'Pay them by UPI from the errand page, then tap "I''ve paid" to confirm.', 'warning'),
      ('completed',   'remind_pay_again', 1440, 'customer+runner',
       'This errand is not settled yet',
       'Customer: pay and confirm. Runner: if the money has not reached you, open a case from the errand page.', 'warning'),
      ('completed',   'escalate_pay',     4320, 'admin',
       'Errand unpaid for 3 days', 'Call both sides.', 'error')
    )
    SELECT f.*, ru.code, ru.who, ru.title AS n_title, ru.message AS n_message, ru.tone
      FROM flight f
      JOIN rules ru ON ru.status = f.status
     WHERE f.since IS NOT NULL
       AND f.since < now() - make_interval(mins => ru.after_mins)
       AND NOT EXISTS (SELECT 1 FROM errand_events ev
                        WHERE ev.errand_id = f.id AND ev.meta->>'event' = ru.code)
  LOOP
    INSERT INTO errand_events (errand_id, from_status, to_status, actor_role, meta)
    VALUES (r.id, r.status, r.status, 'system', jsonb_build_object('event', r.code));

    IF r.who LIKE '%runner%' AND r.runner_user IS NOT NULL THEN
      INSERT INTO notifications (user_id, title, message, type, link)
      VALUES (r.runner_user, r.n_title, '"' || r.title || '": ' || r.n_message, r.tone,
              '/services/saathi/' || r.id);
    END IF;
    IF r.who LIKE '%customer%' THEN
      INSERT INTO notifications (user_id, title, message, type, link)
      VALUES (r.customer_id, r.n_title, '"' || r.title || '": ' || r.n_message, r.tone,
              '/services/saathi/' || r.id);
    END IF;
    IF r.who LIKE '%admin%' THEN
      INSERT INTO notifications (user_id, title, message, type, link)
      SELECT p.id, 'Stuck errand: ' || r.status, '"' || r.title || '" — ' ||
             CASE WHEN r.who = 'admin' THEN r.n_message ELSE 'runner has not started.' END,
             'warning', '/admin/errands'
        FROM profiles p WHERE p.role = 'admin';
      v_esc := v_esc + 1;
    ELSE
      v_rem := v_rem + 1;
    END IF;
  END LOOP;

  RETURN QUERY SELECT v_rem, v_esc;
END; $$;
REVOKE ALL ON FUNCTION public.sweep_errand_lifecycle() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_errand_lifecycle() TO service_role;

-- Every 5 minutes is plenty: the shortest clock is 30 minutes.
SELECT cron.schedule('errand-lifecycle-sweep', '*/5 * * * *',
                     $$SELECT public.sweep_errand_lifecycle()$$);

-- ⚠️ FIRST RUN: errands already past every clock (the DMart one) get ALL their reminders and the
-- escalation in one sweep. That is correct for a real stuck errand; on the test database, clear
-- or settle old test rows first if a burst of notifications is unwanted.

-- ─────────────────────────────────────────────────────────────────────────────
-- DECISION NEEDED (Om) — auto-settle. Left OFF.
-- A `completed` errand that nobody touches for 3 more days after the escalation: should Seva mark
-- it settled (so the runner's record and Seva's fee close), unless the runner has opened a case?
-- The runner was told on day 1 how to open one, so silence is a reasonable "I was paid" — but it
-- is still Seva asserting a payment it never saw. If yes, add to the function above:
--
--   UPDATE errands e SET status = 'settled', settled_at = now(), ...  (reuse settle_errand's body)
--    WHERE e.status = 'completed' AND e.completed_at < now() - interval '6 days'
--      AND NOT EXISTS (SELECT 1 FROM disputes d WHERE d.errand_id = e.id);

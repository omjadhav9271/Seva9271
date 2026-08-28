/* Seva — Saathi: somewhere to put the bill.

   THE DEFECT THIS CLOSES. `complete_errand` has taken a `p_receipt_url` since 20260829120000, and
   20260831120000 scores it: `v_ops_score := … - 2*(1 - v_receipt)`, where v_receipt is the share of
   a runner's SETTLED goods-money errands that carry a receipt. But no code path in the product ever
   wrote that column — `app/services/saathi/[id]/page.tsx` called completeErrand(id, cost) with two
   arguments, and there was no upload control anywhere. So v_receipt was 0 for every runner who ever
   handled goods money: a flat −2 on the operational score, ×0.3 blend weight ⇒ −0.6 on a 1–5 scale,
   levied for failing to provide evidence the app did not let them provide.

   It survived 80 DB assertions and 49 browser ones because verify-saathi called the RPC DIRECTLY
   with p_receipt_url set. That proved the RPC accepts a receipt. Nothing proved the UI sends one —
   the same habit already recorded for the three Phase-3 bugs: asserting the capability instead of
   exercising the path.

   WHAT IS AND IS NOT DECIDED HERE. The receipt stays a SCORED SIGNAL, not a hard gate: a shop that
   gives no bill is a real thing, and 20260831120000 deliberately made this worth at most 2 points
   rather than a refusal. This migration makes compliance POSSIBLE and the UI makes it easy and
   explains the cost; it does not make it mandatory. Turning it into a gate is a product decision,
   not a bug fix, and is not taken here.

   WHY A NEW BUCKET. Not kyc-docs (identity documents — different meaning, different retention) and
   not dispute-evidence (its policies key on an OPEN dispute, and its read rule is "a party sees only
   their OWN files", which is precisely backwards here: this receipt exists FOR the counterparty).

   VERIFICATION LIVES WHERE THE SESSIONS ARE. This file asserts what it can see — the bucket is
   private, the policies exist. It does NOT claim to have exercised them: a storage upload needs a
   real JWT, so the party/stranger proof is in scripts/verify-saathi.mjs, which uploads as the runner,
   signs as the customer, and is refused as an outsider. Saying so here rather than asserting a grant
   and calling it covered. */

-- 1) Private bucket. 10 MB is generous for a photo of a till receipt or a PDF invoice.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('errand-receipts', 'errand-receipts', false, 10485760, ARRAY[
  'image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'
])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

/* 2) Policies. Object key convention is <errand_id>/<uuid>.<ext>, and every policy keys on
      split_part(name,'/',1) compared AS TEXT — never cast to uuid. An object whose name has no
      slash would make that cast raise, and a raising SELECT policy takes down reads for the whole
      bucket. The dispute-evidence policies already compare as text for this reason. */

-- read: BOTH parties, plus the admin. This is the deliberate difference from dispute-evidence —
-- the customer is reimbursing this amount, so a bill they cannot open is not evidence of anything.
DROP POLICY IF EXISTS "errand_receipt_read" ON storage.objects;
CREATE POLICY "errand_receipt_read" ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'errand-receipts'
  AND (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM errands e
      WHERE e.id::text = split_part(name, '/', 1)
        AND (e.customer_id = auth.uid()
             OR auth.uid() IN (SELECT user_id FROM service_providers WHERE id = e.runner_id))
    )
  )
);

-- write: the ASSIGNED RUNNER only, and only while the errand is still in flight. After settlement
-- the record is closed; a receipt that can be swapped afterwards is not evidence either.
DROP POLICY IF EXISTS "errand_receipt_insert" ON storage.objects;
CREATE POLICY "errand_receipt_insert" ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'errand-receipts'
  AND EXISTS (
    SELECT 1 FROM errands e
    WHERE e.id::text = split_part(name, '/', 1)
      AND e.runner_id = public.my_runner_id()
      AND e.status IN ('accepted','in_progress')
  )
);

-- delete: your own mis-upload, while the errand is still in flight. Never after.
DROP POLICY IF EXISTS "errand_receipt_delete" ON storage.objects;
CREATE POLICY "errand_receipt_delete" ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'errand-receipts'
  AND owner = auth.uid()
  AND EXISTS (
    SELECT 1 FROM errands e
    WHERE e.id::text = split_part(name, '/', 1)
      AND e.status IN ('accepted','in_progress')
  )
);

-- There is deliberately no UPDATE policy: a receipt is replaced by deleting and re-uploading,
-- which leaves the storage owner/timestamps honest.

-- 3) What this file can actually check.
DO $$
DECLARE v_public boolean; v_n int;
BEGIN
  SELECT public INTO v_public FROM storage.buckets WHERE id = 'errand-receipts';
  IF v_public IS NULL THEN
    RAISE EXCEPTION 'the errand-receipts bucket was not created';
  END IF;
  IF v_public THEN
    RAISE EXCEPTION 'the errand-receipts bucket is PUBLIC — every customer bill would be world-readable';
  END IF;

  SELECT count(*) INTO v_n FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname IN ('errand_receipt_read','errand_receipt_insert','errand_receipt_delete');
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'expected 3 errand-receipt storage policies, found %', v_n;
  END IF;

  RAISE NOTICE 'errand-receipts: private bucket + 3 policies. The party/stranger proof is in verify-saathi.';
END $$;

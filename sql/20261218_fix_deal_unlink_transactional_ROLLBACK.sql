-- ============================================================
-- ROLLBACK for sql/20261218_fix_deal_unlink_transactional.sql
--
-- Drops the two new functions:
--   - public.unlink_invoice_delivery_notes(uuid, uuid, uuid[], text)
--   - public.unlink_billing_note_invoices(uuid, uuid, text)
--
-- The forward migration made NO schema changes and did NOT replace any
-- prior function (it calls the canonical Phase 1
-- public.revert_invoice_sources(uuid, uuid) unchanged), so there are no
-- prior definitions / grants to restore. Dropping the functions removes
-- their revoked-from-public / granted-to-authenticated ACLs.
--
-- APPLY ORDER / NOTES
--   1. Run this whole file manually in the Supabase SQL editor.
--   2. The Phase 5B client calls these RPCs from the deal-page unlink
--      buttons; roll back the deployed client too (or keep the forward
--      SQL applied) so clicking unlink does not call a missing function.
--   3. Function rollback does NOT undo document/link/stock changes
--      already written by the forward RPCs.
-- ============================================================

drop function if exists public.unlink_invoice_delivery_notes(uuid, uuid, uuid[], text);
drop function if exists public.unlink_billing_note_invoices(uuid, uuid, text);

notify pgrst, 'reload schema';

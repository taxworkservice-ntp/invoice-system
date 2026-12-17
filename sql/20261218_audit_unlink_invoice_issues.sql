-- ============================================================
-- 2026-12-18 — Read-only audit for historical deal-page unlink anomalies
--
-- The old client-side unlink handlers could leave:
--   • voided invoices still linked to active delivery notes or receipts,
--   • voided invoices with unreversed `auto_out` stock movements,
--   • voided billing notes with active `billing_note_invoices` rows,
--   • active invoices / billing notes with unsafe linked statuses,
--   • receipts attached to voided notes/invoices.
--
-- Every query below is READ-ONLY (SELECT only). No data is repaired.
-- Run manually in the Supabase SQL editor; review with the owner before
-- any manual cleanup.
--
-- LIMITATIONS
--   • The old billing-note unlink hard-deleted `billing_note_invoices`
--     rows and the old DN unlink moved DNs to freshly-created deals, so
--     those historical mutations are not always reconstructible from
--     current rows (a hard-deleted link leaves no trace; a moved DN looks
--     like a normal DN in its new deal). These queries only find
--     anomalies still visible in the current schema.
--   • Without a service-role/inspection context, RLS limits results to
--     the caller's workspace. Run as owner / SQL editor admin for a full
--     workspace view.
--   • Section G flags voided invoices with unreversed invoice-level
--     `auto_out` movements. Under `stock_deduct_trigger='delivery_note'`
--     an invoice normally has no `auto_out`, so absence of a restore is
--     expected there and is not flagged.
--   • No automatic repair is provided; some anomalies (e.g. an invoice
--     paid after a void) need manual/owner decision.
-- ============================================================

-- A. Voided invoices that still have active delivery-note links.
select
  d.user_id,
  d.id as invoice_id,
  d.doc_number as invoice_number,
  d.voided_at,
  d.voided_reason,
  count(*) filter (where idn.released_at is null) as active_dn_links,
  count(*) filter (where idn.released_at is not null) as released_dn_links
from public.documents d
join public.invoice_delivery_notes idn on idn.invoice_id = d.id
where d.doc_type = 'invoice'
  and d.status::text = 'voided'
group by d.user_id, d.id, d.doc_number, d.voided_at, d.voided_reason
having count(*) filter (where idn.released_at is null) > 0
order by d.voided_at desc nulls last;

-- B. Voided invoices that still have non-voided receipts attached.
select
  d.user_id,
  d.id as invoice_id,
  d.doc_number as invoice_number,
  d.voided_at,
  d.voided_reason,
  coalesce(
    (
      select string_agg(distinct r.doc_number, ', ')
      from public.receipt_invoices ri
      join public.documents r on r.id = ri.receipt_id
      where ri.invoice_id = d.id
        and r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.status::text <> 'voided'
    ),
    ''
  ) as linked_receipts,
  coalesce(
    (
      select string_agg(distinct r.doc_number, ', ')
      from public.documents r
      where r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.converted_from_id = d.id
        and r.status::text <> 'voided'
    ),
    ''
  ) as converted_receipts
from public.documents d
where d.doc_type = 'invoice'
  and d.status::text = 'voided'
  and (
    exists (
      select 1
      from public.receipt_invoices ri
      join public.documents r on r.id = ri.receipt_id
      where ri.invoice_id = d.id
        and r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.status::text <> 'voided'
    )
    or exists (
      select 1
      from public.documents r
      where r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.converted_from_id = d.id
        and r.status::text <> 'voided'
    )
  )
order by d.voided_at desc nulls last;

-- C. Voided billing notes that still have active invoice links.
select
  d.user_id,
  d.id as billing_note_id,
  d.doc_number as billing_note_number,
  d.voided_at,
  d.voided_reason,
  count(*) as active_invoice_links
from public.documents d
join public.billing_note_invoices bi
  on bi.billing_note_id = d.id
 and bi.released_at is null
where d.doc_type = 'billing_note'
  and d.status::text = 'voided'
group by d.user_id, d.id, d.doc_number, d.voided_at, d.voided_reason
order by d.voided_at desc nulls last;

-- D. Voided billing notes that still have non-voided receipts attached
--    (via source_billing_note_id, receipt_invoices on linked invoices, or
--    a receipt document pointing at the note).
select
  d.user_id,
  d.id as billing_note_id,
  d.doc_number as billing_note_number,
  d.voided_at
from public.documents d
where d.doc_type = 'billing_note'
  and d.status::text = 'voided'
  and (
    exists (
      select 1
      from public.receipt_invoices ri
      join public.documents r on r.id = ri.receipt_id
      where ri.source_billing_note_id = d.id
        and r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.status::text <> 'voided'
    )
    or exists (
      select 1
      from public.receipt_invoices ri
      join public.documents r on r.id = ri.receipt_id
      join public.billing_note_invoices bi on bi.invoice_id = ri.invoice_id
      where bi.billing_note_id = d.id
        and r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.status::text <> 'voided'
    )
    or exists (
      select 1
      from public.documents r
      where r.user_id = d.user_id
        and r.doc_type = 'receipt'
        and r.converted_from_id = d.id
        and r.status::text <> 'voided'
    )
  )
order by d.voided_at desc nulls last;

-- E. Active invoices with active DN links in unsafe statuses (the new
--    unlink RPC will refuse these; they need payment/receipt/billing
--    handling first).
select
  d.user_id,
  d.id as invoice_id,
  d.doc_number as invoice_number,
  d.status::text as invoice_status,
  count(*) as active_dn_links
from public.documents d
join public.invoice_delivery_notes idn
  on idn.invoice_id = d.id
 and idn.released_at is null
where d.doc_type = 'invoice'
  and d.status::text in ('paid', 'partially_paid', 'in_billing', 'generated', 'draft')
group by d.user_id, d.id, d.doc_number, d.status
order by d.status, d.doc_number;

-- F. Active billing notes (draft/sent/overdue) with active links to
--    invoices in unsafe statuses, or active receipts on them.
select
  bn.user_id,
  bn.id as billing_note_id,
  bn.doc_number as billing_note_number,
  bn.status::text as billing_note_status,
  inv.id as invoice_id,
  inv.doc_number as invoice_number,
  inv.status::text as invoice_status
from public.documents bn
join public.billing_note_invoices bi
  on bi.billing_note_id = bn.id
 and bi.released_at is null
join public.documents inv on inv.id = bi.invoice_id
where bn.doc_type = 'billing_note'
  and bn.status::text in ('draft', 'sent', 'overdue')
  and inv.status::text in ('paid', 'partially_paid', 'generated', 'draft', 'converted', 'issued')
order by bn.doc_number, inv.doc_number;

-- G. Voided invoices whose invoice-level auto_out stock movements have no
--    matching return_in reversal (historical unlink left stock deducted).
select
  d.user_id,
  d.id as invoice_id,
  d.doc_number as invoice_number,
  d.voided_at,
  count(m.id) as unreversed_auto_out
from public.documents d
join public.stock_movements m
  on m.document_id = d.id
 and m.movement_type = 'auto_out'
where d.doc_type = 'invoice'
  and d.status::text = 'voided'
  and not exists (
    select 1
    from public.stock_movements r
    where r.parent_movement_id = m.id
      and r.movement_type = 'return_in'
  )
group by d.user_id, d.id, d.doc_number, d.voided_at
order by d.voided_at desc nulls last;

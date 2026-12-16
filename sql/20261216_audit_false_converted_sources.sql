-- ============================================================
-- READ-ONLY AUDIT — sources marked `converted` without full coverage
--
-- Run manually in the Supabase SQL editor AFTER applying
-- `sql/20261216_fix_invoice_source_coverage.sql` and reviewing the
-- results. This file contains SELECT statements only; it writes nothing.
--
-- What it flags:
--   Quotations / delivery notes currently at status = 'converted' that
--   are NOT covered by an active positive reference-mode invoice row
--   (source_line_item_id IS NULL AND quantity > 0) AND still have at least
--   one source line with less than its full quantity billed by active
--   (non-voided, non-draft) invoice detail lines.
--
--   Detail-mode qty-0 group markers (source_line_item_id IS NULL,
--   quantity = 0) are ignored, so they never hide under-billed lines.
--   Reference-mode rows are treated as full coverage (one summary row has
--   no per-line quantities; the fixed RPC only allows them with the
--   full-coverage attestation and no prior active billing).
--
-- Output: one row per affected source with the total remaining quantity,
-- estimated unbilled amount (source line_total × remaining / source qty),
-- and a JSON array of the affected source lines.
-- ============================================================

with active_invoices as (
  select id
  from public.documents
  where doc_type = 'invoice'
    and status not in ('voided', 'draft')
),
detail_billed as (
  select
    li.source_document_id,
    li.source_line_item_id,
    sum(greatest(coalesce(li.quantity, 0), 0)) as billed_qty,
    sum(coalesce(li.line_total, 0)) as billed_amount
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  where li.source_document_id is not null
    and li.source_line_item_id is not null
  group by li.source_document_id, li.source_line_item_id
),
reference_covered as (
  select distinct li.source_document_id
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  where li.source_document_id is not null
    and li.source_line_item_id is null
    and coalesce(li.quantity, 0) > 0
),
cascade_covered as (
  -- A quotation converted through the all-DNs-converted cascade is valid
  -- even when no invoice line directly bills the quotation's own lines.
  select q.id as source_document_id
  from public.documents q
  where q.doc_type = 'quotation'
    and exists (
      select 1 from public.documents dn
      where dn.user_id = q.user_id
        and dn.doc_type = 'delivery_note'
        and dn.converted_from_id = q.id
    )
    and not exists (
      select 1 from public.documents dn
      where dn.user_id = q.user_id
        and dn.doc_type = 'delivery_note'
        and dn.converted_from_id = q.id
        and dn.status <> 'converted'
    )
),
line_audit as (
  select
    src.document_id as source_document_id,
    src.id as source_line_item_id,
    src.item_name,
    coalesce(src.quantity, 0) as source_qty,
    coalesce(db.billed_qty, 0) as billed_qty,
    greatest(0, coalesce(src.quantity, 0) - coalesce(db.billed_qty, 0)) as remaining_qty,
    coalesce(src.line_total, 0) as source_line_total,
    coalesce(db.billed_amount, 0) as billed_amount,
    case
      when coalesce(src.quantity, 0) > 0 then round(
        greatest(0, coalesce(src.quantity, 0) - coalesce(db.billed_qty, 0))
          / src.quantity * coalesce(src.line_total, 0),
        2
      )
      else 0
    end as estimated_unbilled_amount
  from public.document_line_items src
  left join detail_billed db
    on db.source_document_id = src.document_id
   and db.source_line_item_id = src.id
),
flagged_sources as (
  select
    d.id as source_document_id,
    d.doc_type as source_doc_type,
    d.doc_number as source_doc_number,
    d.status as source_status,
    d.issue_date,
    d.customer_id,
    c.name as customer_name,
    d.deal_id,
    (
      select count(*)
      from line_audit la
      where la.source_document_id = d.id
        and la.remaining_qty > 0.000000001
    ) as underbilled_line_count,
    (
      select coalesce(sum(la.remaining_qty), 0)
      from line_audit la
      where la.source_document_id = d.id
        and la.remaining_qty > 0.000000001
    ) as total_remaining_qty,
    (
      select coalesce(sum(la.estimated_unbilled_amount), 0)
      from line_audit la
      where la.source_document_id = d.id
        and la.remaining_qty > 0.000000001
    ) as estimated_unbilled_amount,
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'source_line_item_id', la.source_line_item_id,
            'item_name', la.item_name,
            'source_qty', la.source_qty,
            'billed_qty', la.billed_qty,
            'remaining_qty', la.remaining_qty,
            'source_line_total', la.source_line_total,
            'billed_amount', la.billed_amount,
            'estimated_unbilled_amount', la.estimated_unbilled_amount
          )
          order by la.item_name, la.source_line_item_id
        ),
        '[]'::jsonb
      )
      from line_audit la
      where la.source_document_id = d.id
        and la.remaining_qty > 0.000000001
    ) as unbilled_lines
  from public.documents d
  left join public.customers c on c.id = d.customer_id
  where d.doc_type in ('quotation', 'delivery_note')
    and d.status = 'converted'
    and not exists (
      select 1
      from reference_covered rc
      where rc.source_document_id = d.id
    )
    and not exists (
      select 1
      from cascade_covered cc
      where cc.source_document_id = d.id
    )
    and exists (
      select 1
      from line_audit la
      where la.source_document_id = d.id
        and la.remaining_qty > 0.000000001
    )
)
select
  source_document_id,
  source_doc_type,
  source_doc_number,
  source_status,
  issue_date,
  customer_id,
  customer_name,
  deal_id,
  underbilled_line_count,
  total_remaining_qty,
  estimated_unbilled_amount,
  unbilled_lines
from flagged_sources
order by estimated_unbilled_amount desc, source_document_id;

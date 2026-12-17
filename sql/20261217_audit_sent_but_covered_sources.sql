-- ============================================================
-- READ-ONLY AUDIT — sent/overdue sources that are already covered
--
-- Run manually in the Supabase SQL editor. This file contains SELECT
-- statements only; it writes nothing.
--
-- The deal workflow treats a quotation / delivery note as resolved when its
-- billable quantity is fully covered even if its status is still `sent`
-- (legacy void+recreate draft sends, imports, admin edits, or old revert
-- paths can leave the status behind). This query lists those status-drifted
-- sources for visibility/optional backfill. Applying this audit is NOT
-- required for UI correctness.
--
-- Coverage follows the client rules:
--   * active invoices = non-voided, non-draft invoices;
--   * positive reference row (source_line_item_id NULL, quantity > 0) covers
--     the whole source;
--   * detail lines cover by source_line_item_id quantity;
--   * a quotation is also partially covered by delivered quantities on
--     non-voided DNs sourced from its lines (status sent/converted/overdue),
--     combined with direct invoice coverage and clamped at the quoted
--     quantity;
--   * zero-quantity source lines need no billing.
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
    sum(greatest(coalesce(li.quantity, 0), 0)) as billed_qty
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
quote_delivered as (
  select
    line.source_document_id,
    line.source_line_item_id,
    sum(greatest(coalesce(line.quantity, 0), 0)) as delivered_qty
  from public.document_line_items line
  join public.documents dn on dn.id = line.document_id
  where dn.doc_type = 'delivery_note'
    and dn.status in ('sent', 'converted', 'overdue')
    and line.source_document_id is not null
    and line.source_line_item_id is not null
  group by line.source_document_id, line.source_line_item_id
),
source_lines as (
  select
    src.document_id as source_document_id,
    src.id as source_line_item_id,
    greatest(coalesce(src.quantity, 0), 0) as quoted_qty,
    coalesce(db.billed_qty, 0) as billed_qty,
    case
      when src_doc.doc_type = 'quotation' then coalesce(qd.delivered_qty, 0)
      else 0
    end as delivered_qty
  from public.document_line_items src
  join public.documents src_doc on src_doc.id = src.document_id
  left join detail_billed db
    on db.source_document_id = src.document_id
   and db.source_line_item_id = src.id
  left join quote_delivered qd
    on qd.source_document_id = src.document_id
   and qd.source_line_item_id = src.id
  where src_doc.doc_type in ('quotation', 'delivery_note')
    and src_doc.status in ('sent', 'overdue')
),
covered_sources as (
  select distinct s.document_id as source_document_id
  from public.documents s
  where s.doc_type in ('quotation', 'delivery_note')
    and s.status in ('sent', 'overdue')
    and (
      exists (
        select 1 from reference_covered rc where rc.source_document_id = s.id
      )
      or (
        exists (
          select 1 from public.document_line_items li where li.document_id = s.id
        )
        and not exists (
          select 1
          from source_lines sl
          where sl.source_document_id = s.id
            and sl.quoted_qty > 0.000000001
            and least(sl.quoted_qty, sl.billed_qty + sl.delivered_qty)
              < sl.quoted_qty - 0.000000001
        )
      )
    )
)
select
  d.id as source_document_id,
  d.user_id,
  d.deal_id,
  d.doc_type,
  d.doc_number,
  d.status,
  d.issue_date,
  d.updated_at
from public.documents d
join covered_sources cs on cs.source_document_id = d.id
order by d.updated_at desc;

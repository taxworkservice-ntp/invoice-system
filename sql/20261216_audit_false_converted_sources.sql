-- ============================================================
-- READ-ONLY AUDIT — converted sources that may not be fully billed
--
-- Run manually in the Supabase SQL editor AFTER applying
-- `sql/20261216_fix_invoice_source_coverage.sql` and (recommended)
-- `sql/20261218_fix_quotation_cascade_coverage.sql`, then review the
-- results. This file contains SELECT statements only; it writes nothing.
-- The cascade rules below match the fixed cascade: a converted quotation
-- still needs combined direct + delivered coverage, so a partial-delivery
-- cascade is reported in SECTION A.
--
-- Two result sections (run each SELECT separately if your SQL editor only
-- shows the last result set):
--
--   SECTION A — AUTO-PROVABLE partial detail coverage
--     Quotations / delivery notes currently at status = 'converted' that
--     are NOT genuinely covered by an active positive reference-mode row
--     and still have at least one source line with less than its full
--     quantity covered by active (non-voided, non-draft) detail invoice
--     lines and/or eligible delivery-note lines (non-voided sent/converted/
--     overdue, for quotations). Detail-mode qty-0 group markers
--     (source_line_item_id NULL, quantity = 0) are ignored, so they never
--     hide under-billed lines. Direct and delivered quantities are summed
--     and clamped at the quoted quantity. Quotation cascades count only
--     through DNs that are themselves truly covered AND only when the
--     quotation itself has no remaining quantity, so a partial-delivery
--     cascade (all DNs genuinely converted but quotation quantity not fully
--     delivered/billed) is flagged here.
--     Zero-line / all-zero-quantity sources have no unbilled quantity
--     (vacuously full coverage) and are not flagged.
--
--   SECTION B — HISTORICAL REFERENCE-MODE MANUAL REVIEW (cannot be
--     auto-proven)
--     Converted sources covered by one or more ACTIVE positive
--     reference-mode rows (source_line_item_id IS NULL, quantity > 0).
--     The fixed RPC only creates such rows for full-document billing with
--     `reference_full_coverage: true`, but invoices created BEFORE the fix
--     could be reference-mode invoices built from reduced/removed lines
--     and still have this exact summary-row shape. Because a reference
--     row is a single summary line with no per-line quantities, partial
--     historical conversions CANNOT be proven automatically.
--     Price/discount edits, WHT/VAT rounding, manual lines and legitimate
--     full reference billing can also make reference totals differ from
--     source totals. Review every row manually against the source document
--     and invoice before taking action; do not auto-restore these rows.
--
-- SECTION A output: one row per affected source with remaining quantity,
-- estimated unbilled amount (source line_total × remaining / source qty),
-- dependent-underbilled-DN count and a JSON array of affected lines.
-- SECTION B output: one row per active positive reference row with source
-- totals/line count/line JSON, reference line quantity/price/total,
-- invoice number/status/issue date and monetary differences.
-- ============================================================


-- ============================================================
-- SECTION A — AUTO-PROVABLE partial detail coverage
-- ============================================================
with active_invoices as (
  select id, doc_number, status, issue_date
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
line_audit as (
  select
    src.document_id as source_document_id,
    src.id as source_line_item_id,
    src.item_name,
    coalesce(src.quantity, 0) as source_qty,
    coalesce(db.billed_qty, 0) as billed_qty,
    case
      when src_doc.doc_type = 'quotation' then coalesce(qd.delivered_qty, 0)
      else 0
    end as delivered_qty,
    greatest(
      0,
      coalesce(src.quantity, 0) - least(
        coalesce(src.quantity, 0),
        coalesce(db.billed_qty, 0) +
          case
            when src_doc.doc_type = 'quotation' then coalesce(qd.delivered_qty, 0)
            else 0
          end
      )
    ) as remaining_qty,
    coalesce(src.line_total, 0) as source_line_total,
    coalesce(db.billed_amount, 0) as billed_amount,
    case
      when coalesce(src.quantity, 0) > 0 then round(
        greatest(
          0,
          coalesce(src.quantity, 0) - least(
            coalesce(src.quantity, 0),
            coalesce(db.billed_qty, 0) +
              case
                when src_doc.doc_type = 'quotation' then coalesce(qd.delivered_qty, 0)
                else 0
              end
          )
        )
          / src.quantity * coalesce(src.line_total, 0),
        2
      )
      else 0
    end as estimated_unbilled_amount
  from public.document_line_items src
  join public.documents src_doc on src_doc.id = src.document_id
  left join detail_billed db
    on db.source_document_id = src.document_id
   and db.source_line_item_id = src.id
  left join quote_delivered qd
    on qd.source_document_id = src.document_id
   and qd.source_line_item_id = src.id
   and src_doc.doc_type = 'quotation'
),
covered_delivery_notes as (
  -- A converted DN is genuinely covered only when an active positive
  -- reference row covers it, or every DN line is fully billed (vacuously
  -- true for a zero-line DN, matching create/revert semantics).
  select d.id as source_document_id
  from public.documents d
  where d.doc_type = 'delivery_note'
    and d.status = 'converted'
    and (
      exists (
        select 1
        from reference_covered rc
        where rc.source_document_id = d.id
      )
      or not exists (
        select 1
        from public.document_line_items src
        where src.document_id = d.id
          and (
            select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
            from public.document_line_items li
            join active_invoices inv on inv.id = li.document_id
            where li.source_document_id = d.id
              and li.source_line_item_id = src.id
          ) < coalesce(src.quantity, 0) - 0.000000001
      )
    )
),
cascade_covered as (
  -- A quotation converted through the all-DNs-converted cascade is valid
  -- only when every one of its DNs is genuinely covered (see above) AND the
  -- quotation itself has no remaining quantity under the combined direct +
  -- delivered coverage rule. A partial-delivery cascade is therefore
  -- surfaced here as under-covered.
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
        and dn.id not in (
          select cdn.source_document_id
          from covered_delivery_notes cdn
        )
    )
    and (
      exists (
        select 1 from reference_covered rc
        where rc.source_document_id = q.id
      )
      or not exists (
        select 1 from line_audit la
        where la.source_document_id = q.id
          and la.remaining_qty > 0.000000001
      )
    )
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
    case
      when d.doc_type = 'quotation' then (
        select count(*)
        from public.documents dn
        where dn.user_id = d.user_id
          and dn.doc_type = 'delivery_note'
          and dn.converted_from_id = d.id
          and dn.id not in (
            select cdn.source_document_id
            from covered_delivery_notes cdn
          )
      )
      else 0
    end as dependent_uncovered_dn_count,
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'source_line_item_id', la.source_line_item_id,
            'item_name', la.item_name,
            'source_qty', la.source_qty,
            'billed_qty', la.billed_qty,
            'delivered_qty', la.delivered_qty,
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
  'AUTO_PROVABLE_PARTIAL_DETAIL' as review_section,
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
  dependent_uncovered_dn_count,
  unbilled_lines
from flagged_sources
order by estimated_unbilled_amount desc, source_document_id;


-- ============================================================
-- SECTION B — HISTORICAL REFERENCE-MODE MANUAL REVIEW
-- (cannot be auto-proven; never auto-restore from this output)
-- ============================================================
with active_invoices as (
  select id, doc_number, status, issue_date
  from public.documents
  where doc_type = 'invoice'
    and status not in ('voided', 'draft')
),
reference_rows as (
  select
    li.id as reference_line_id,
    li.document_id as reference_invoice_id,
    li.source_document_id,
    li.item_name as reference_item_name,
    coalesce(li.quantity, 0) as reference_quantity,
    coalesce(li.unit_price, 0) as reference_unit_price,
    coalesce(li.line_total, 0) as reference_line_total,
    inv.doc_number as reference_invoice_number,
    inv.status as reference_invoice_status,
    inv.issue_date as reference_invoice_issue_date
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  where li.source_document_id is not null
    and li.source_line_item_id is null
    and coalesce(li.quantity, 0) > 0
),
source_docs as (
  select
    d.id as source_document_id,
    d.doc_type as source_doc_type,
    d.doc_number as source_doc_number,
    d.status as source_status,
    d.issue_date as source_issue_date,
    d.customer_id,
    c.name as customer_name,
    d.deal_id,
    (
      select count(*)
      from public.document_line_items src
      where src.document_id = d.id
    ) as source_line_count,
    (
      select coalesce(sum(coalesce(src.quantity, 0)), 0)
      from public.document_line_items src
      where src.document_id = d.id
    ) as source_qty_total,
    (
      select coalesce(sum(coalesce(src.line_total, 0)), 0)
      from public.document_line_items src
      where src.document_id = d.id
    ) as source_line_total,
    coalesce(d.subtotal, 0) as source_subtotal,
    coalesce(d.vat_amount, 0) as source_vat_amount,
    coalesce(d.total_amount, 0) as source_total_amount,
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'source_line_item_id', src.id,
            'item_name', src.item_name,
            'quantity', coalesce(src.quantity, 0),
            'unit_price', coalesce(src.unit_price, 0),
            'line_total', coalesce(src.line_total, 0)
          )
          order by src.sort_order, src.id
        ),
        '[]'::jsonb
      )
      from public.document_line_items src
      where src.document_id = d.id
    ) as source_lines
  from public.documents d
  left join public.customers c on c.id = d.customer_id
  where d.doc_type in ('quotation', 'delivery_note')
    and d.status = 'converted'
),
reference_counts as (
  select source_document_id, count(*) as reference_row_count
  from reference_rows
  group by source_document_id
)
select
  'MANUAL_REVIEW_REFERENCE_MODE' as review_section,
  sd.source_document_id,
  sd.source_doc_type,
  sd.source_doc_number,
  sd.source_status,
  sd.source_issue_date,
  sd.customer_id,
  sd.customer_name,
  sd.deal_id,
  sd.source_line_count,
  sd.source_qty_total,
  sd.source_line_total,
  sd.source_subtotal,
  sd.source_vat_amount,
  sd.source_total_amount,
  sd.source_lines,
  rc.reference_row_count,
  rr.reference_invoice_id,
  rr.reference_invoice_number,
  rr.reference_invoice_status,
  rr.reference_invoice_issue_date,
  rr.reference_line_id,
  rr.reference_item_name,
  rr.reference_quantity,
  rr.reference_unit_price,
  rr.reference_line_total,
  round(rr.reference_line_total - sd.source_line_total, 2) as difference_vs_source_lines,
  round(rr.reference_line_total - sd.source_subtotal, 2) as difference_vs_source_subtotal,
  round(rr.reference_line_total - sd.source_total_amount, 2) as difference_vs_source_total
from reference_rows rr
join source_docs sd on sd.source_document_id = rr.source_document_id
join reference_counts rc on rc.source_document_id = sd.source_document_id
order by
  abs(rr.reference_line_total - sd.source_subtotal) desc nulls last,
  sd.source_doc_number,
  rr.reference_invoice_issue_date,
  rr.reference_invoice_number;

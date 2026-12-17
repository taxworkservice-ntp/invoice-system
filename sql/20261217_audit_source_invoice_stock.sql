-- ============================================================
-- READ-ONLY AUDIT — source invoices that missed stock deduction
-- and pre-fix source invoice lines with null item_id.
--
-- Run manually in the Supabase SQL editor AFTER applying (in order)
-- `sql/20261216_fix_invoice_source_coverage.sql`,
-- `sql/20261218_fix_quotation_cascade_coverage.sql`, and reviewing/applying
-- `sql/20261217_fix_source_invoice_stock.sql`. This file contains SELECT
-- statements only; it writes NOTHING and never changes stock.
--
-- Do NOT auto-repair historical stock from this output: stock may have been
-- manually adjusted since the invoice; any data correction is a separate
-- owner-approved script after reviewing these rows.
--
-- SECTION A — active source invoices (`invoice` or
--   `tax_invoice_receipt`) with expected product deductions but NO
--   `auto_out` stock_movement on the invoice, for workspaces whose current
--   `stock_deduct_trigger = 'invoice'`.
--   Expected product lines cover:
--     • detail product invoice lines whose source line has a workspace item
--       (item_id resolved from the source line, like the fixed RPC) or
--       manual product lines with a workspace item; base quantity derived
--       from the source line (partial billing scaled);
--     • reference-mode summary rows (positive quantity, null
--       source_line_item_id) expanded to the source document's workspace
--       product lines (one expansion per source; JSON carries the summary
--       `invoice_line_id` plus the `source_line_item_id`).
--   A source is treated as already deducted when it has an ACTIVE `auto_out`
--   movement (not reversed by a `return_in` whose parent_movement_id is that
--   movement) OR, for a quotation, when any derived non-voided delivery note
--   (`converted_from_id = quotation.id`) has an active `auto_out`. This
--   mirrors the fixed deduct guard and avoids falsely reporting quotations
--   whose DN already deducted under `delivery_note`.
--   Partial-delivery caveat: if a quotation has any derived DN with active
--   `auto_out`, this audit excludes the quotation (the fixed RPC also skips
--   the whole quotation to avoid double deduction; the undelivered remainder
--   may need owner-approved manual adjustment).
--   Zero/voided/draft invoices and lines with no product item are ignored.
--   If a workspace's trigger was changed after a missed invoice, remove the
--   `current_stock_deduct_trigger = 'invoice'` predicate below to review it
--   too (current trigger is shown on every row).
--
-- SECTION B — pre-fix source invoice / tax-invoice-receipt detail lines with
--   `item_id IS NULL` while the referenced source line HAS a catalog item.
--   These are the historical lines the Phase 2 RPC now populates; useful to
--   scope an owner-approved backfill/follow-up. All document statuses are
--   intentionally shown (filter by `invoice_status` if desired). Read-only.
-- ============================================================


-- ============================================================
-- SECTION A — source invoices missing auto_out
-- ============================================================
with active_invoices as (
  select d.id, d.user_id, d.doc_number, d.status, d.issue_date,
         d.customer_id, d.deal_id
  from public.documents d
  where d.doc_type in ('invoice', 'tax_invoice_receipt')
    and d.status not in ('draft', 'voided')
),
expected_lines as (
  -- Detail product lines (line-to-line source lineage; item_id and
  -- base_quantity resolved the same way as the fixed
  -- create_invoice_from_sources).
  select
    li.document_id as invoice_id,
    li.id as invoice_line_id,
    coalesce(src.id, li.source_line_item_id) as source_line_item_id,
    case when src.id is not null then src.item_id else li.item_id end as item_id,
    li.source_document_id,
    li.quantity as billed_quantity,
    case
      when src.id is not null then
        case
          when src.base_quantity is not null
               and src.base_quantity > 0
               and coalesce(src.quantity, 0) > 0 then
            case
              when coalesce(li.quantity, 0) = src.quantity then src.base_quantity
              else round(
                src.base_quantity * coalesce(li.quantity, 0) / src.quantity,
                3
              )
            end
          else coalesce(li.quantity, 0)
        end
      else coalesce(li.base_quantity, li.quantity, 0)
    end as expected_base_qty
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  left join public.document_line_items src
    on src.id = li.source_line_item_id
   and src.document_id = li.source_document_id
   and src.user_id = inv.user_id
  where li.item_type = 'product'
    and li.source_document_id is not null
    and not (
      li.source_line_item_id is null
      and coalesce(li.quantity, 0) > 0
    )
    and not exists (
      select 1 from public.stock_movements sm
      where sm.document_id = li.source_document_id
        and sm.movement_type = 'auto_out'
        and not exists (
          select 1 from public.stock_movements rev
          where rev.parent_movement_id = sm.id
            and rev.movement_type = 'return_in'
        )
    )
    and not exists (
      select 1
      from public.documents src_doc
      join public.documents dn
        on dn.user_id = inv.user_id
       and dn.doc_type = 'delivery_note'
       and dn.converted_from_id = src_doc.id
       and dn.status <> 'voided'
      join public.stock_movements sm
        on sm.document_id = dn.id
       and sm.movement_type = 'auto_out'
      where src_doc.id = li.source_document_id
        and src_doc.user_id = inv.user_id
        and src_doc.doc_type = 'quotation'
        and not exists (
          select 1 from public.stock_movements rev
          where rev.parent_movement_id = sm.id
            and rev.movement_type = 'return_in'
        )
    )

  union all

  -- Manual product lines (no source lineage).
  select
    li.document_id as invoice_id,
    li.id as invoice_line_id,
    null::uuid as source_line_item_id,
    li.item_id,
    null::uuid as source_document_id,
    li.quantity as billed_quantity,
    coalesce(li.base_quantity, li.quantity, 0) as expected_base_qty
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  where li.item_type = 'product'
    and li.source_document_id is null
    and li.item_id is not null

  union all

  -- Reference-mode summary rows expanded to source product lines
  -- (deduped to the first positive summary row per source). The invoice line
  -- id is the summary row; source_line_item_id identifies the expanded line.
  select
    li.document_id as invoice_id,
    li.id as invoice_line_id,
    src.id as source_line_item_id,
    src.item_id,
    li.source_document_id,
    src.quantity as billed_quantity,
    coalesce(src.base_quantity, src.quantity, 0) as expected_base_qty
  from public.document_line_items li
  join active_invoices inv on inv.id = li.document_id
  join public.documents src_doc
    on src_doc.id = li.source_document_id
   and src_doc.user_id = inv.user_id
   and src_doc.doc_type in ('quotation', 'delivery_note')
  join public.document_line_items src
    on src.document_id = li.source_document_id
   and src.user_id = inv.user_id
   and src.item_type = 'product'
   and src.item_id is not null
  where li.source_document_id is not null
    and li.source_line_item_id is null
    and coalesce(li.quantity, 0) > 0
    and li.id = (
      select li2.id
      from public.document_line_items li2
      where li2.document_id = li.document_id
        and li2.source_document_id = li.source_document_id
        and li2.source_line_item_id is null
        and coalesce(li2.quantity, 0) > 0
      order by li2.sort_order, li2.id
      limit 1
    )
    and not exists (
      select 1 from public.stock_movements sm
      where sm.document_id = li.source_document_id
        and sm.movement_type = 'auto_out'
        and not exists (
          select 1 from public.stock_movements rev
          where rev.parent_movement_id = sm.id
            and rev.movement_type = 'return_in'
        )
    )
    and not exists (
      select 1
      from public.documents quote_doc
      join public.documents dn
        on dn.user_id = inv.user_id
       and dn.doc_type = 'delivery_note'
       and dn.converted_from_id = quote_doc.id
       and dn.status <> 'voided'
      join public.stock_movements sm
        on sm.document_id = dn.id
       and sm.movement_type = 'auto_out'
      where quote_doc.id = li.source_document_id
        and quote_doc.user_id = inv.user_id
        and quote_doc.doc_type = 'quotation'
        and not exists (
          select 1 from public.stock_movements rev
          where rev.parent_movement_id = sm.id
            and rev.movement_type = 'return_in'
        )
    )
),
resolved_expected as (
  select el.*
  from expected_lines el
  join active_invoices inv on inv.id = el.invoice_id
  join public.items i
    on i.id = el.item_id
   and i.user_id = inv.user_id
  where el.expected_base_qty > 0
)
select
  inv.user_id as workspace_user_id,
  cp.company_name_th as workspace_name,
  coalesce(cp.stock_deduct_trigger, 'invoice') as current_stock_deduct_trigger,
  inv.id as invoice_id,
  inv.doc_number as invoice_number,
  inv.status as invoice_status,
  inv.issue_date,
  inv.customer_id,
  c.name as customer_name,
  inv.deal_id,
  count(*) as expected_product_line_count,
  round(sum(re.expected_base_qty), 3) as expected_total_base_qty,
  jsonb_agg(
    jsonb_build_object(
      'invoice_line_id', re.invoice_line_id,
      'source_line_item_id', re.source_line_item_id,
      'source_document_id', re.source_document_id,
      'item_id', re.item_id,
      'billed_quantity', re.billed_quantity,
      'expected_base_qty', re.expected_base_qty
    )
    order by
      re.source_document_id nulls last,
      re.invoice_line_id,
      re.source_line_item_id nulls last
  ) as expected_lines
from active_invoices inv
join resolved_expected re on re.invoice_id = inv.id
left join public.client_profiles cp on cp.user_id = inv.user_id
left join public.customers c on c.id = inv.customer_id
where coalesce(cp.stock_deduct_trigger, 'invoice') = 'invoice'
  and exists (
    select 1
    from public.document_line_items li
    where li.document_id = inv.id
      and li.source_document_id is not null
  )
  and not exists (
    select 1
    from public.stock_movements sm
    where sm.document_id = inv.id
      and sm.movement_type = 'auto_out'
  )
group by
  inv.user_id, cp.company_name_th, cp.stock_deduct_trigger,
  inv.id, inv.doc_number, inv.status, inv.issue_date,
  inv.customer_id, c.name, inv.deal_id
order by inv.issue_date desc, inv.doc_number nulls last, inv.id;


-- ============================================================
-- SECTION B — pre-fix source invoice lines with null item_id
-- ============================================================
select
  d.user_id as workspace_user_id,
  cp.company_name_th as workspace_name,
  coalesce(cp.stock_deduct_trigger, 'invoice') as current_stock_deduct_trigger,
  d.id as invoice_id,
  d.doc_number as invoice_number,
  d.status as invoice_status,
  d.issue_date,
  li.id as invoice_line_id,
  li.item_name,
  li.quantity,
  li.base_quantity as stored_base_quantity,
  li.source_document_id,
  src.doc_type as source_doc_type,
  src.doc_number as source_doc_number,
  li.source_line_item_id,
  src_line.item_name as source_line_item_name,
  src_line.item_id as source_item_id_available,
  case
    when src_line.base_quantity is not null
         and src_line.base_quantity > 0
         and coalesce(src_line.quantity, 0) > 0 then
      case
        when coalesce(li.quantity, 0) = src_line.quantity then src_line.base_quantity
        else round(src_line.base_quantity * coalesce(li.quantity, 0) / src_line.quantity, 3)
      end
    else round(coalesce(li.quantity, 0), 3)
  end as derived_base_quantity,
  exists (
    select 1 from public.stock_movements sm
    where sm.document_id = d.id
      and sm.movement_type = 'auto_out'
  ) as invoice_has_auto_out
from public.documents d
join public.document_line_items li on li.document_id = d.id
left join public.documents src on src.id = li.source_document_id
left join public.document_line_items src_line
  on src_line.id = li.source_line_item_id
 and src_line.document_id = li.source_document_id
left join public.items src_item
  on src_item.id = src_line.item_id
 and src_item.user_id = d.user_id
left join public.client_profiles cp on cp.user_id = d.user_id
where d.doc_type in ('invoice', 'tax_invoice_receipt')
  and li.source_line_item_id is not null
  and li.item_id is null
  and src_item.id is not null
order by d.issue_date desc, d.doc_number nulls last, li.sort_order, li.id;

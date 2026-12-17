-- ============================================================
-- OWNER-APPROVAL REPAIR — restore falsely `converted` sources
--
-- *** DO NOT RUN AUTOMATICALLY. ***
-- This file mutates document statuses. Review the read-only audit file
-- `sql/20261216_audit_false_converted_sources.sql` first and get owner
-- approval. Keep the backup table until sign-off (it is the rollback).
--
-- Preconditions:
--   • `sql/20261216_fix_invoice_source_coverage.sql` (Phase 1) has been
--     applied.
--   • `sql/20261218_fix_quotation_cascade_coverage.sql` (cascade coverage
--     fix) is recommended before running the repair so new invoices do not
--     recreate partial-delivery cascade conversions.
--   • Audit output has been reviewed and accepted.
--
-- What it does in ONE transaction:
--   1. Creates (if needed) `public.document_status_backup_20261216` and
--      records every status it changes (old/new status + deficit snapshot).
--   2. Restores delivery notes / quotations currently `converted` but not
--      covered by an active positive reference row, not genuinely
--      cascade-covered with full quotation coverage (combined direct invoice
--      + eligible delivered DN quantities clamped at quoted quantity), and
--      still having under-covered source lines, back to `sent`. Cascade
--      coverage counts only DNs that are themselves truly covered (active
--      positive reference row or full line-to-line detail coverage), so
--      cascade-only quotations depending on falsely converted DNs are
--      restored too, as are partial-delivery cascades where all DNs are
--      converted but quotation quantity is not fully covered.
--   3. Restores quotations that were `converted` only via the
--      all-DNs-converted cascade after those DNs were restored above, and
--      that are not otherwise covered by active reference or full detail
--      invoice lines, back to `sent`.
--
-- IMPORTANT SCOPE / HISTORICAL REFERENCE-MODE LIMIT
--   This repair auto-restores ONLY provable detail-underbilled cases and
--   the quotations cascaded from them. Converted sources covered by an
--   active positive REFERENCE-MODE row are intentionally NOT auto-restored:
--   a reference row is a single summary line with no per-line quantities,
--   and pre-fix reference-mode invoices built from edited/reduced lines
--   cannot be distinguished from legitimate full reference billing (price
--   or discount edits can also change totals). Review SECTION B of
--   `sql/20261216_audit_false_converted_sources.sql` manually and handle
--   those cases with owner approval using the manual template at the
--   bottom of this file. Zero-line / all-zero sources are treated as
--   vacuously covered, matching create/revert, and are not restored.
--
-- ROLLBACK (manual, after the fact):
--   begin;
--   update public.documents d
--   set status = b.old_status
--   from public.document_status_backup_20261216 b
--   where d.id = b.source_document_id;
--   commit;
--   (Do not drop the backup table until the owner signs off.)
-- ============================================================

begin;

create table if not exists public.document_status_backup_20261216 (
  source_document_id uuid primary key,
  doc_type public.document_type not null,
  doc_number text,
  old_status public.document_status not null,
  new_status public.document_status not null,
  reason text not null,
  remaining_qty numeric,
  estimated_unbilled_amount numeric,
  backed_up_at timestamptz not null default now()
);

-- 1. Sources currently `converted` with only partial direct coverage and
--    no active reference-mode invoice and no valid all-DNs cascade.
create temp table _repair_false_sources on commit drop as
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
covered_delivery_notes as (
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
line_deficit as (
  select
    src.document_id as source_document_id,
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
cascade_covered as (
  -- A cascade-only quotation is valid only when all of its DNs are genuinely
  -- covered AND the quotation itself has no remaining quantity under the
  -- combined direct + delivered coverage rule. A partial-delivery cascade is
  -- therefore restored, not kept converted.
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
        select 1 from line_deficit ld
        where ld.source_document_id = q.id
          and ld.remaining_qty > 0.000000001
      )
    )
),
flagged as (
  select
    d.id as source_document_id,
    d.doc_type,
    d.doc_number,
    d.status as old_status,
    (
      select coalesce(sum(ld.remaining_qty), 0)
      from line_deficit ld
      where ld.source_document_id = d.id
        and ld.remaining_qty > 0.000000001
    ) as remaining_qty,
    (
      select coalesce(sum(ld.estimated_unbilled_amount), 0)
      from line_deficit ld
      where ld.source_document_id = d.id
        and ld.remaining_qty > 0.000000001
    ) as estimated_unbilled_amount
  from public.documents d
  where d.doc_type in ('quotation', 'delivery_note')
    and d.status = 'converted'
    and not exists (
      select 1 from reference_covered rc
      where rc.source_document_id = d.id
    )
    and not exists (
      select 1 from cascade_covered cc
      where cc.source_document_id = d.id
    )
    and exists (
      select 1 from line_deficit ld
      where ld.source_document_id = d.id
        and ld.remaining_qty > 0.000000001
    )
)
select
  f.source_document_id,
  f.doc_type,
  f.doc_number,
  f.old_status,
  f.remaining_qty,
  f.estimated_unbilled_amount
from flagged f;

insert into public.document_status_backup_20261216 (
  source_document_id, doc_type, doc_number, old_status, new_status,
  reason, remaining_qty, estimated_unbilled_amount
)
select
  f.source_document_id,
  f.doc_type,
  f.doc_number,
  f.old_status,
  'sent'::public.document_status,
  'false converted: only partial active coverage',
  f.remaining_qty,
  f.estimated_unbilled_amount
from _repair_false_sources f
on conflict (source_document_id) do nothing;

update public.documents d
set status = 'sent'::public.document_status
from _repair_false_sources f
where d.id = f.source_document_id
  and d.doc_type in ('quotation', 'delivery_note')
  and d.status = 'converted'::public.document_status;

-- 2. Quotations still `converted` after DN restoration: keep them only if
--    directly covered by an active positive reference row, fully covered by
--    direct detail invoice lines, or fully covered by combined direct +
--    eligible delivered DN quantities when all their DNs are still converted.
--    Otherwise restore to `sent` (this covers cascade-only quotations broken
--    by step 1 and partial-delivery cascades). Zero-line / all-zero
--    quotations remain covered.
create temp table _repair_broken_quote_cascade on commit drop as
with remaining_quotations as (
  select q.id
  from public.documents q
  where q.doc_type = 'quotation'
    and q.status = 'converted'
    and not exists (
      select 1
      from public.document_line_items li
      join public.documents inv on inv.id = li.document_id
      where li.source_document_id = q.id
        and li.source_line_item_id is null
        and coalesce(li.quantity, 0) > 0
        and inv.doc_type = 'invoice'
        and inv.status not in ('voided', 'draft')
    )
    and exists (
      select 1
      from public.document_line_items src
      where src.document_id = q.id
        and coalesce(src.quantity, 0) > 0.000000001
        and (
          select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
          from public.document_line_items li
          join public.documents inv on inv.id = li.document_id
          where li.source_document_id = q.id
            and li.source_line_item_id = src.id
            and inv.doc_type = 'invoice'
            and inv.status not in ('voided', 'draft')
        ) < coalesce(src.quantity, 0) - 0.000000001
    )
    and not (
      exists (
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
      and not exists (
        select 1
        from public.document_line_items src
        where src.document_id = q.id
          and coalesce(src.quantity, 0) > 0.000000001
          and (
            (
              select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
              from public.document_line_items li
              join public.documents inv on inv.id = li.document_id
              where li.source_document_id = q.id
                and li.source_line_item_id = src.id
                and inv.doc_type = 'invoice'
                and inv.status not in ('voided', 'draft')
            )
            +
            (
              select coalesce(sum(greatest(coalesce(dnl.quantity, 0), 0)), 0)
              from public.document_line_items dnl
              join public.documents dn on dn.id = dnl.document_id
              where dnl.source_document_id = q.id
                and dnl.source_line_item_id = src.id
                and dn.user_id = q.user_id
                and dn.doc_type = 'delivery_note'
                and dn.status in ('sent', 'converted', 'overdue')
            )
          ) < coalesce(src.quantity, 0) - 0.000000001
      )
    )
)
select
  q.id as source_document_id,
  q.doc_type,
  q.doc_number,
  q.status as old_status
from remaining_quotations rq
join public.documents q on q.id = rq.id;

insert into public.document_status_backup_20261216 (
  source_document_id, doc_type, doc_number, old_status, new_status,
  reason, remaining_qty, estimated_unbilled_amount
)
select
  t.source_document_id,
  t.doc_type,
  t.doc_number,
  t.old_status,
  'sent'::public.document_status,
  'cascade broken after restoring false-converted delivery note',
  null,
  null
from _repair_broken_quote_cascade t
on conflict (source_document_id) do nothing;

update public.documents q
set status = 'sent'::public.document_status
from _repair_broken_quote_cascade t
where q.id = t.source_document_id
  and q.doc_type = 'quotation'
  and q.status = 'converted'::public.document_status;

commit;

-- ============================================================
-- MANUAL RESTORE TEMPLATE — historical reference-mode partial cases
-- (NOT executed; owner approval required after reviewing AUDIT SECTION B)
--
-- The repair above deliberately does NOT auto-restore these, because a
-- positive reference summary row cannot prove full vs partial coverage.
--
-- Pick a source from AUDIT SECTION B only after manual verification that
-- its reference-row invoice billed less than the full source. Restoring a
-- source to `sent` while a partial reference invoice is still active is
-- not enough to continue billing: the fixed create_invoice_from_sources
-- rejects billing a sent source that still has an active positive
-- reference row. In practice either void/reissue the partial reference
-- invoice (normal void revert will also release its source), or decide on
-- a manual correction with the owner before changing statuses.
--
-- Template (replace the ids, review the audit totals, run inside a
-- transaction, and keep the backup row for rollback):
--
-- begin;
--   insert into public.document_status_backup_20261216 (
--     source_document_id, doc_type, doc_number, old_status, new_status,
--     reason, remaining_qty, estimated_unbilled_amount
--   )
--   select d.id, d.doc_type, d.doc_number, d.status,
--          'sent'::public.document_status,
--          'manual review: historical partial reference-mode conversion',
--          <total_remaining_qty>, <estimated_unbilled_amount>
--   from public.documents d
--   where d.id = '<source_document_id>'::uuid
--     and d.status = 'converted'
--   on conflict (source_document_id) do nothing;
--
--   update public.documents
--   set status = 'sent'::public.document_status
--   where id = '<source_document_id>'::uuid
--     and status = 'converted'::public.document_status;
--
--   -- If a quotation was converted only through the restored DN's
--   -- cascade (and is not directly covered), restore it too after review:
--   -- update public.documents
--   -- set status = 'sent'::public.document_status
--   -- where id = '<quotation_id>'::uuid
--   --   and doc_type = 'quotation'
--   --   and status = 'converted'::public.document_status;
-- commit;
-- ============================================================

-- ============================================================
-- 2026-12-18 — Transactional deal-page unlink paths
-- (delivery-note unlink on invoices + billing-note unlink).
--
-- BUGS FIXED
--   1. `handleConfirmUnlinkDeliveryNotes` (deals/[id].tsx) created one
--      new deal per DN, re-parented the DNs, released
--      `invoice_delivery_notes`, and set the invoice `voided` with
--      separate non-atomic client requests. It skipped:
--        • stock restoration (`restoreStockOnVoid`),
--        • source restoration (`revert_invoice_sources` — quotation
--          cascade and coverage-aware DN statuses),
--        • paid / partially_paid / in_billing / receipt / billing-note
--          guards,
--        • `voided_reason` consistency.
--   2. `handleUnlinkAllInvoices` created a new deal per linked invoice,
--      re-parented them, hard-deleted `billing_note_invoices`, and set
--      the billing note `voided` directly — violating the Phase 5A
--      keep-invoice-deals rule, leaving receipts attached, and offering
--      the action for paid / partially_paid notes.
--
-- WHAT THIS MIGRATION DOES
--   Adds two SECURITY DEFINER RPCs (no schema or existing-function
--   changes — `revert_invoice_sources` from
--   sql/20261216_fix_invoice_source_coverage.sql is called as-is):
--
--   1. `unlink_invoice_delivery_notes(p_invoice_id, p_user_id,
--      p_delivery_note_ids default null, p_reason default null)`:
--        • Auth: workspace membership + `canVoidDocuments`; invoice
--          row locked FOR UPDATE; validates workspace / doc_type /
--          status.
--        • Only `sent` / `overdue` source invoices with active DN
--          links are allowed. Rejects paid, partially_paid, generated,
--          in_billing, draft, etc.; rejects non-voided receipts linked
--          via `receipt_invoices` or `documents.converted_from_id`;
--          rejects active billing-note links.
--        • Locks active `invoice_delivery_notes` rows and all source
--          documents (DNs, quotation(s), line sources) in deterministic
--          ascending id order, matching `revert_invoice_sources`.
--        • If `p_delivery_note_ids` is supplied, it must be exactly the
--          invoice's active linked DN set (no duplicates, no unrelated
--          ids, workspace/type validated) — no silent partial unlink.
--        • Does NOT create deals and does NOT change any DN `deal_id`.
--          Preserves DN history; links are released via `released_at`
--          by `revert_invoice_sources` (never hard-deleted).
--        • Voids the invoice with `voided_at` and a non-empty
--          `voided_reason` (default `แยกใบส่งของออกจากใบแจ้งหนี้`).
--        • Restores stock exactly like `restoreStockOnVoid` in
--          `src/lib/stock.ts`: active `auto_out` movements on the
--          invoice (skipping any already reversed by a `return_in`
--          with `parent_movement_id`), sorted item locks, round3/round2
--          math, `nextAverageCost`, and a `return_in` movement per
--          reversal with `parent_movement_id`, `document_id = invoice`,
--          and reason `Restore stock from voided document <doc_number>`.
--          Invoices under `stock_deduct_trigger = 'delivery_note'`
--          have no invoice `auto_out`, so nothing is reversed (the DN
--          keeps its own deduction).
--        • Calls `revert_invoice_sources` after voiding (same order as
--          `voidDocumentWithSideEffects`) so DN / quotation statuses
--          are restored via Phase 1 coverage rules (including
--          reference-mode coverage) and links are released.
--
--   2. `unlink_billing_note_invoices(p_billing_note_id, p_user_id,
--      p_reason default null)`:
--        • Auth: workspace membership + `canVoidDocuments`; billing
--          note locked FOR UPDATE; validates workspace / doc_type /
--          status.
--        • Allows only `draft` / `sent` / `overdue` billing notes.
--          Rejects already voided, paid, partially_paid, generated,
--          etc. Rejects any active receipt linked to the note or its
--          linked invoices (via `receipt_invoices` /
--          `source_billing_note_id` or `documents.converted_from_id`).
--        • Rejects linked invoices in paid / partially_paid / generated
--          / draft / converted / issued states, or held by another
--          active billing note.
--        • Releases every active `billing_note_invoices` row via
--          `released_at = now()` (never hard-deletes; keeps history and
--          the duplicate-active-link guard semantics).
--        • Restores linked invoices `in_billing -> sent` only (and only
--          when no other active billing-note link / receipt remains).
--          Never creates deals and never changes `deal_id`.
--        • Voids the billing note with `voided_at` and a non-empty
--          `voided_reason` (default `แยกใบแจ้งหนี้ออกจากใบวางบิล`).
--          No stock effect.
--
-- PERMISSIONS / TRIGGERS
--   Both RPCs are granted to `authenticated` only (revoked from
--   public). The existing `trg_enforce_document_action_permission`
--   trigger still enforces per-document status permissions on the
--   writes (invoice/DN/quotation send permissions for status flips).
--   Owner and default manager roles have those permissions; a narrower
--   custom role with only `canVoidDocuments` will get a trigger error
--   and the whole transaction rolls back. All validation happens
--   before any write and every write is in one transaction, so failures
--   never leave partial state.
--
-- APPLY MANUALLY in the Supabase SQL editor (sql/ files are not
-- auto-applied). Safe to re-run (create or replace).
--
-- ROLLBACK: sql/20261218_fix_deal_unlink_transactional_ROLLBACK.sql
--   (drops the two new functions; no prior function/schema changes
--   were made by this migration).
-- ============================================================


-- ---------------------------------------------------------------------------
-- 1. Invoice → delivery-note unlink (voids the invoice atomically)
-- ---------------------------------------------------------------------------
create or replace function public.unlink_invoice_delivery_notes(
  p_invoice_id uuid,
  p_user_id uuid,
  p_delivery_note_ids uuid[] default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.documents%rowtype;
  v_dn public.documents%rowtype;
  v_item public.items%rowtype;
  v_movement record;
  v_reason text;
  v_voided_at timestamptz;
  v_doc_number text;
  v_link_id uuid;
  v_dn_id uuid;
  v_source_doc_id uuid;
  v_requested_ids uuid[] := '{}'::uuid[];
  v_active_link_dn_ids uuid[] := '{}'::uuid[];
  v_target_ids uuid[] := '{}'::uuid[];
  v_base numeric;
  v_unit_cost numeric;
  v_move_value numeric;
  v_new_stock numeric;
  v_new_stock_value numeric;
  v_avg_cost numeric;
  v_restored_count integer := 0;
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;
  if not public.client_workspace_can(p_user_id, 'canVoidDocuments') then
    raise exception 'คุณไม่มีสิทธิ์แยกใบส่งของออกจากใบแจ้งหนี้ (ต้องมีสิทธิ์ยกเลิกเอกสาร)';
  end if;

  if p_invoice_id is null then
    raise exception 'Invoice id is required';
  end if;

  select * into v_invoice
  from public.documents
  where id = p_invoice_id
  for update;

  if not found then
    raise exception 'Invoice % not found', p_invoice_id;
  end if;
  if v_invoice.user_id <> p_user_id then
    raise exception 'Not authorized';
  end if;
  if v_invoice.doc_type <> 'invoice' then
    raise exception 'เอกสารนี้ไม่ใช่ใบแจ้งหนี้';
  end if;
  if v_invoice.status::text = 'voided' then
    raise exception 'ใบแจ้งหนี้นี้ถูกยกเลิกแล้ว';
  end if;
  if v_invoice.status::text not in ('sent', 'overdue') then
    raise exception 'ไม่สามารถแยกใบส่งของออกจากใบแจ้งหนี้ได้ในสถานะ "%" — กรุณาจัดการการรับเงิน ใบเสร็จ หรือใบวางบิลก่อน',
      v_invoice.status::text;
  end if;

  -- Active receipts referencing this invoice (confirmed/generated links
  -- via receipt_invoices, or any non-voided receipt pointing at it).
  if exists (
    select 1
    from public.receipt_invoices ri
    join public.documents r on r.id = ri.receipt_id
    where ri.invoice_id = p_invoice_id
      and ri.user_id = p_user_id
      and r.user_id = p_user_id
      and r.doc_type = 'receipt'
      and r.status::text <> 'voided'
  ) or exists (
    select 1
    from public.documents r
    where r.user_id = p_user_id
      and r.doc_type = 'receipt'
      and r.converted_from_id = p_invoice_id
      and r.status::text <> 'voided'
  ) then
    raise exception 'ใบแจ้งหนี้มีใบเสร็จที่ยังใช้งานอยู่ — กรุณาจัดการหรือยกเลิกใบเสร็จก่อน';
  end if;

  -- An invoice held by an active billing note must be unlinked there first.
  if exists (
    select 1
    from public.billing_note_invoices bi
    where bi.invoice_id = p_invoice_id
      and bi.user_id = p_user_id
      and bi.released_at is null
  ) then
    raise exception 'ใบแจ้งหนี้ถูกผูกกับใบวางบิลที่ยังใช้งานอยู่ — กรุณาแยกออกจากใบวางบิลก่อน';
  end if;

  -- Lock active DN links in deterministic order, then read the active set.
  for v_link_id in
    select idn.id
    from public.invoice_delivery_notes idn
    where idn.invoice_id = p_invoice_id
      and idn.user_id = p_user_id
      and idn.released_at is null
    order by idn.id
    for update
  loop
    perform 1;
  end loop;

  select coalesce(array_agg(distinct idn.delivery_note_id order by idn.delivery_note_id), '{}'::uuid[])
    into v_active_link_dn_ids
  from public.invoice_delivery_notes idn
  where idn.invoice_id = p_invoice_id
    and idn.user_id = p_user_id
    and idn.released_at is null
    and idn.delivery_note_id is not null;

  if cardinality(v_active_link_dn_ids) = 0 then
    raise exception 'ไม่พบใบส่งของที่ผูกกับใบแจ้งหนี้นี้';
  end if;

  if p_delivery_note_ids is not null then
    select coalesce(array_agg(distinct t.id order by t.id), '{}'::uuid[])
      into v_requested_ids
    from unnest(p_delivery_note_ids) as t(id)
    where t.id is not null;

    if cardinality(v_requested_ids) = 0
       or cardinality(v_requested_ids) <> cardinality(p_delivery_note_ids) then
      raise exception 'รายการใบส่งของที่ระบุไม่ถูกต้องหรือมีค่าซ้ำกัน';
    end if;
    if v_requested_ids is distinct from v_active_link_dn_ids then
      raise exception 'รายการใบส่งของไม่ตรงกับใบส่งของที่ผูกกับใบแจ้งหนี้';
    end if;
    v_target_ids := v_requested_ids;
  else
    v_target_ids := v_active_link_dn_ids;
  end if;

  -- Lock every source document (all links, line sources and legacy
  -- converted_from_id pointer) in ascending id order, matching
  -- revert_invoice_sources so concurrent create/revert cannot deadlock or
  -- observe a stale source status.
  for v_source_doc_id in
    select d.id
    from public.documents d
    where d.user_id = p_user_id
      and d.id in (
        select idn.delivery_note_id
        from public.invoice_delivery_notes idn
        where idn.invoice_id = p_invoice_id
          and idn.user_id = p_user_id
          and idn.delivery_note_id is not null
        union
        select li.source_document_id
        from public.document_line_items li
        where li.document_id = p_invoice_id
          and li.user_id = p_user_id
          and li.source_document_id is not null
        union
        select v_invoice.converted_from_id
        where v_invoice.converted_from_id is not null
      )
    order by d.id
    for update
  loop
    perform 1;
  end loop;

  -- Validate the target delivery notes belong to this workspace.
  foreach v_dn_id in array v_target_ids loop
    select * into v_dn
    from public.documents
    where id = v_dn_id
    for update;

    if not found then
      raise exception 'Delivery note % not found', v_dn_id;
    end if;
    if v_dn.user_id <> p_user_id then
      raise exception 'Not authorized';
    end if;
    if v_dn.doc_type <> 'delivery_note' then
      raise exception 'เอกสาร % ไม่ใช่ใบส่งของ', v_dn_id;
    end if;
  end loop;

  v_reason := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'แยกใบส่งของออกจากใบแจ้งหนี้');
  v_voided_at := now();

  update public.documents
  set status = 'voided',
      voided_at = v_voided_at,
      voided_reason = v_reason
  where id = p_invoice_id
    and user_id = p_user_id
    and status::text in ('sent', 'overdue');

  -- Stock restoration — mirrors restoreStockOnVoid (src/lib/stock.ts):
  -- restore each active invoice auto_out once, in deterministic order,
  -- skipping movements already reversed by an existing return_in.
  v_doc_number := coalesce(nullif(v_invoice.doc_number, ''), p_invoice_id::text);

  for v_source_doc_id in
    select distinct m.item_id
    from public.stock_movements m
    where m.document_id = p_invoice_id
      and m.user_id = p_user_id
      and m.movement_type = 'auto_out'
      and m.item_id is not null
      and not exists (
        select 1
        from public.stock_movements r
        where r.parent_movement_id = m.id
          and r.user_id = p_user_id
          and r.movement_type = 'return_in'
      )
    order by m.item_id
  loop
    perform 1
    from public.items
    where id = v_source_doc_id
      and user_id = p_user_id
    for update;
  end loop;

  for v_movement in
    select m.*
    from public.stock_movements m
    where m.document_id = p_invoice_id
      and m.user_id = p_user_id
      and m.movement_type = 'auto_out'
      and m.item_id is not null
      and not exists (
        select 1
        from public.stock_movements r
        where r.parent_movement_id = m.id
          and r.user_id = p_user_id
          and r.movement_type = 'return_in'
      )
    order by m.created_at asc, m.id asc
  loop
    select * into v_item
    from public.items
    where id = v_movement.item_id
      and user_id = p_user_id
    for update;

    continue when not found;

    v_base := round(abs(coalesce(v_movement.qty_base, 0)), 3);
    continue when v_base <= 0;

    v_new_stock := round(coalesce(v_item.stock_count, 0) + v_base, 3);
    v_unit_cost := round(coalesce(v_movement.unit_cost, v_item.avg_cost, 0), 2);
    v_move_value := round(
      case
        when v_movement.movement_value is not null then abs(v_movement.movement_value)
        else v_base * v_unit_cost
      end,
      2
    );
    v_new_stock_value := round(coalesce(v_item.stock_value, 0) + v_move_value, 2);
    v_avg_cost := case
      when v_new_stock <= 0 or v_new_stock_value <= 0 then 0
      else round(v_new_stock_value / v_new_stock, 2)
    end;

    update public.items
    set stock_count = v_new_stock,
        stock_value = v_new_stock_value,
        avg_cost = v_avg_cost
    where id = v_movement.item_id
      and user_id = p_user_id;

    insert into public.stock_movements (
      item_id, user_id, movement_type, qty_base, qty_carton, carton_unit,
      balance_after, unit_cost, movement_value, balance_value_after,
      reason, document_id, parent_movement_id
    ) values (
      v_movement.item_id,
      p_user_id,
      'return_in',
      v_base,
      case when v_movement.qty_carton is not null then abs(v_movement.qty_carton) else null end,
      nullif(v_movement.carton_unit, ''),
      v_new_stock,
      v_unit_cost,
      v_move_value,
      v_new_stock_value,
      'Restore stock from voided document ' || v_doc_number,
      p_invoice_id,
      v_movement.id
    );

    v_restored_count := v_restored_count + 1;
  end loop;

  -- Restore source statuses and release the invoice's DN links. Runs after
  -- the invoice is voided (same order as voidDocumentWithSideEffects).
  perform public.revert_invoice_sources(p_invoice_id, p_user_id);

  return jsonb_build_object(
    'invoice_id', p_invoice_id,
    'doc_number', v_invoice.doc_number,
    'status', 'voided',
    'voided_at', v_voided_at,
    'voided_reason', v_reason,
    'delivery_note_ids', to_jsonb(v_target_ids),
    'released_link_count', cardinality(v_target_ids),
    'restored_stock_movements', v_restored_count
  );
end;
$$;

revoke execute on function public.unlink_invoice_delivery_notes(uuid, uuid, uuid[], text) from public;
grant execute on function public.unlink_invoice_delivery_notes(uuid, uuid, uuid[], text) to authenticated;


-- ---------------------------------------------------------------------------
-- 2. Billing note → invoice unlink (voids the billing note atomically)
-- ---------------------------------------------------------------------------
create or replace function public.unlink_billing_note_invoices(
  p_billing_note_id uuid,
  p_user_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.documents%rowtype;
  v_invoice public.documents%rowtype;
  v_reason text;
  v_voided_at timestamptz;
  v_link_id uuid;
  v_invoice_id uuid;
  v_invoice_ids uuid[] := '{}'::uuid[];
  v_restored_ids uuid[] := '{}'::uuid[];
  v_released_count bigint := 0;
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;
  if not public.client_workspace_can(p_user_id, 'canVoidDocuments') then
    raise exception 'คุณไม่มีสิทธิ์แยกใบแจ้งหนี้ออกจากใบวางบิล (ต้องมีสิทธิ์ยกเลิกเอกสาร)';
  end if;

  if p_billing_note_id is null then
    raise exception 'Billing note id is required';
  end if;

  select * into v_note
  from public.documents
  where id = p_billing_note_id
  for update;

  if not found then
    raise exception 'Billing note % not found', p_billing_note_id;
  end if;
  if v_note.user_id <> p_user_id then
    raise exception 'Not authorized';
  end if;
  if v_note.doc_type <> 'billing_note' then
    raise exception 'เอกสารนี้ไม่ใช่ใบวางบิล';
  end if;
  if v_note.status::text = 'voided' then
    raise exception 'ใบวางบิลนี้ถูกยกเลิกแล้ว';
  end if;
  if v_note.status::text not in ('draft', 'sent', 'overdue') then
    raise exception 'ไม่สามารถแยกใบแจ้งหนี้ออกจากใบวางบิลได้ในสถานะ "%" — กรุณาจัดการการรับเงินหรือใบเสร็จก่อน',
      v_note.status::text;
  end if;

  -- Lock active links deterministically, then collect the linked invoices.
  for v_link_id in
    select bi.id
    from public.billing_note_invoices bi
    where bi.billing_note_id = p_billing_note_id
      and bi.user_id = p_user_id
      and bi.released_at is null
    order by bi.id
    for update
  loop
    perform 1;
  end loop;

  select coalesce(array_agg(distinct bi.invoice_id order by bi.invoice_id), '{}'::uuid[])
    into v_invoice_ids
  from public.billing_note_invoices bi
  where bi.billing_note_id = p_billing_note_id
    and bi.user_id = p_user_id
    and bi.released_at is null
    and bi.invoice_id is not null;

  if cardinality(v_invoice_ids) = 0 then
    raise exception 'ไม่พบใบแจ้งหนี้ที่ผูกกับใบวางบิลนี้';
  end if;

  -- Active receipts against the note or any of its linked invoices.
  if exists (
    select 1
    from public.receipt_invoices ri
    join public.documents r on r.id = ri.receipt_id
    where ri.user_id = p_user_id
      and r.user_id = p_user_id
      and r.doc_type = 'receipt'
      and r.status::text <> 'voided'
      and (
        ri.source_billing_note_id = p_billing_note_id
        or ri.invoice_id = any(v_invoice_ids)
      )
  ) or exists (
    select 1
    from public.documents r
    where r.user_id = p_user_id
      and r.doc_type = 'receipt'
      and r.status::text <> 'voided'
      and (
        r.converted_from_id = p_billing_note_id
        or r.converted_from_id = any(v_invoice_ids)
      )
  ) then
    raise exception 'ใบวางบิลหรือใบแจ้งหนี้ที่เกี่ยวข้องมีใบเสร็จที่ยังใช้งานอยู่ — กรุณาจัดการหรือยกเลิกใบเสร็จก่อน';
  end if;

  -- Lock linked invoices in ascending id order and validate every one
  -- before any write.
  foreach v_invoice_id in array v_invoice_ids loop
    select * into v_invoice
    from public.documents
    where id = v_invoice_id
    for update;

    if not found then
      raise exception 'Invoice % not found', v_invoice_id;
    end if;
    if v_invoice.user_id <> p_user_id then
      raise exception 'Not authorized';
    end if;
    if v_invoice.doc_type <> 'invoice' then
      raise exception 'เอกสาร % ไม่ใช่ใบแจ้งหนี้', v_invoice_id;
    end if;
    if v_invoice.status::text not in ('sent', 'in_billing', 'overdue', 'voided') then
      raise exception 'ใบแจ้งหนี้ % อยู่ในสถานะ "%" — ไม่สามารถแยกออกจากใบวางบิลได้',
        coalesce(v_invoice.doc_number, v_invoice_id::text),
        v_invoice.status::text;
    end if;
    if exists (
      select 1
      from public.billing_note_invoices bi
      where bi.invoice_id = v_invoice_id
        and bi.user_id = p_user_id
        and bi.released_at is null
        and bi.billing_note_id <> p_billing_note_id
    ) then
      raise exception 'ใบแจ้งหนี้ % ถูกผูกกับใบวางบิลอื่นที่ยังใช้งานอยู่',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;
  end loop;

  v_reason := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'แยกใบแจ้งหนี้ออกจากใบวางบิล');
  v_voided_at := now();

  -- Release links (never hard-delete; keeps history and frees invoices for
  -- the duplicate-active-link guard).
  update public.billing_note_invoices
  set released_at = v_voided_at
  where billing_note_id = p_billing_note_id
    and user_id = p_user_id
    and released_at is null;
  get diagnostics v_released_count = row_count;

  -- Restore invoices to sent ONLY from in_billing and only when no other
  -- active billing-note link / receipt remains. deal_id is never touched.
  select coalesce(array_agg(d.id order by d.id), '{}'::uuid[])
    into v_restored_ids
  from public.documents d
  where d.id = any(v_invoice_ids)
    and d.user_id = p_user_id
    and d.doc_type = 'invoice'
    and d.status::text = 'in_billing'
    and not exists (
      select 1
      from public.billing_note_invoices bi
      where bi.invoice_id = d.id
        and bi.released_at is null
    )
    and not exists (
      select 1
      from public.receipt_invoices ri
      join public.documents r on r.id = ri.receipt_id
      where ri.invoice_id = d.id
        and ri.user_id = p_user_id
        and r.user_id = p_user_id
        and r.doc_type = 'receipt'
        and r.status::text <> 'voided'
    )
    and not exists (
      select 1
      from public.documents r
      where r.user_id = p_user_id
        and r.doc_type = 'receipt'
        and r.converted_from_id = d.id
        and r.status::text <> 'voided'
    );

  if cardinality(v_restored_ids) > 0 then
    update public.documents d
    set status = 'sent'
    where d.id = any(v_restored_ids)
      and d.user_id = p_user_id
      and d.doc_type = 'invoice'
      and d.status::text = 'in_billing';
  end if;

  update public.documents
  set status = 'voided',
      voided_at = v_voided_at,
      voided_reason = v_reason
  where id = p_billing_note_id
    and user_id = p_user_id
    and status::text in ('draft', 'sent', 'overdue');

  return jsonb_build_object(
    'billing_note_id', p_billing_note_id,
    'doc_number', v_note.doc_number,
    'status', 'voided',
    'voided_at', v_voided_at,
    'voided_reason', v_reason,
    'released_invoice_ids', to_jsonb(v_invoice_ids),
    'invoices_returned_to_sent', to_jsonb(v_restored_ids),
    'released_link_count', v_released_count
  );
end;
$$;

revoke execute on function public.unlink_billing_note_invoices(uuid, uuid, text) from public;
grant execute on function public.unlink_billing_note_invoices(uuid, uuid, text) to authenticated;

notify pgrst, 'reload schema';

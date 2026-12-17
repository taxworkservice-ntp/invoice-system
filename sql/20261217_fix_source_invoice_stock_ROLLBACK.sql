-- ============================================================
-- ROLLBACK for sql/20261217_fix_source_invoice_stock.sql
--
-- Restores the EXACT prior definitions and grants of:
--   - public.deduct_stock_for_document(uuid, uuid)
--       from supabase/migrations/20260830141000_transactional_invoice_from_sources.sql:9-134
--   - public.create_invoice_from_sources(uuid, jsonb, jsonb, uuid[])
--       from sql/20261218_fix_quotation_cascade_coverage.sql:36-466
--       (Phase 4A latest: Phase 1 body + fixed quotation cascade coverage)
--   - public.return_stock_for_credit_note(uuid, uuid)
--       from supabase/migrations/20260830143000_save_adjustment_note_rpc.sql:8-80
--   - public.save_adjustment_note(uuid, jsonb, jsonb)
--       from sql/20260903_po_task_propagation.sql:169-368 (latest prior body)
--
-- This removes:
--   - source-line item_id / item_type / base_quantity / qty_carton /
--     carton_unit derivation in create_invoice_from_sources;
--   - workspace membership auth, item/document workspace scoping, active
--     source/derived-quotation-DN auto_out guards and reference-mode stock
--     expansion in deduct_stock_for_document;
--   - credit-note base_quantity preservation, workspace item scoping and
--     referenced-invoice active-auto_out return gate in save_adjustment_note
--     and return_stock_for_credit_note.
--
-- APPLY / ROLLBACK ORDER
--   Forward order (manual Supabase SQL editor):
--     1. sql/20261216_fix_invoice_source_coverage.sql (Phase 1)
--     2. sql/20261218_fix_quotation_cascade_coverage.sql (Phase 4A latest
--        create/revert base)
--     3. sql/20261217_fix_source_invoice_stock.sql (Phase 2: this forward)
--     4. Phase 5A/5B and other migrations are independent, in particular
--        sql/20261217_billing_note_atomic_links.sql and
--        sql/20261218_fix_deal_unlink_transactional.sql; read-only audits run
--        after the relevant forwards.
--   Rollback order:
--     1. Run THIS whole file manually FIRST. It restores the Phase 4A
--        cascade-fixed create_invoice_from_sources plus the original
--        deduct/return/save bodies — leaving Phase 4A active.
--     2. Only AFTER this rollback, if also rolling back Phase 4A, run
--        sql/20261218_fix_quotation_cascade_coverage_ROLLBACK.sql. NEVER run
--        the 4A rollback before this Phase 2 rollback: doing so would
--        replace create_invoice_from_sources with the older Phase 1 body and
--        drop the fixed quotation cascade coverage.
--     3. Phase 5A/5B rollbacks are independent. Optionally roll back the
--        deployed client (CreditNoteForm base_quantity payload and
--        baseQuantityState/applyQuantityChange helpers); older SQL safely
--        ignores the extra client field.
--     4. Function rollback does NOT undo stock_movements or invoice line
--        item_id/base_quantity values already written by the forward
--        migration. Review sql/20261217_audit_source_invoice_stock.sql
--        before running; any data correction needs a separate owner-approved
--        script.
-- ============================================================

create or replace function public.deduct_stock_for_document(
  p_document_id uuid,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_trigger text;
  v_doc public.documents%rowtype;
  v_line public.document_line_items%rowtype;
  v_item record;
  v_base numeric;
  v_new_stock numeric;
  v_final_stock numeric;
  v_unit_cost numeric;
  v_move_value numeric;
  v_final_value numeric;
  v_requested numeric;
  v_available numeric;
  v_warnings jsonb := '[]'::jsonb;
  v_reason text;
begin
  select coalesce(stock_deduct_trigger, 'invoice')
    into v_trigger
  from public.client_profiles
  where user_id = p_user_id;

  select * into v_doc from public.documents where id = p_document_id;
  if not found then
    return jsonb_build_object('warnings', v_warnings);
  end if;

  if not (
    (coalesce(v_trigger, 'invoice') = 'invoice'
      and v_doc.doc_type in ('invoice', 'tax_invoice_receipt'))
    or (v_trigger = 'delivery_note' and v_doc.doc_type = 'delivery_note')
  ) then
    return jsonb_build_object('warnings', v_warnings);
  end if;

  -- Idempotency guard, matching the TypeScript implementation.
  if exists (
    select 1 from public.stock_movements
    where document_id = p_document_id
      and movement_type = 'auto_out'
  ) then
    return jsonb_build_object('warnings', v_warnings);
  end if;

  for v_line in
    select * from public.document_line_items
    where document_id = p_document_id
  loop
    continue when v_line.item_type <> 'product' or v_line.item_id is null;

    select stock_count, avg_cost, stock_value, carton_unit, qty_per_carton
      into v_item
    from public.items
    where id = v_line.item_id;
    continue when not found;

    v_base := round(coalesce(v_line.base_quantity, v_line.quantity, 0), 3);
    v_new_stock := round(v_item.stock_count - v_base, 3);
    v_final_stock := greatest(0, v_new_stock);
    v_unit_cost := round(coalesce(v_item.avg_cost, 0), 2);
    v_move_value := round(v_base * v_unit_cost, 2);
    v_final_value := case
      when v_final_stock <= 0 then 0
      else greatest(0, round(coalesce(v_item.stock_value, 0) - v_move_value, 2))
    end;

    if v_new_stock < 0 then
      if v_line.carton_unit is not null and v_line.unit = v_line.carton_unit and v_line.qty_carton is not null then
        v_requested := v_line.qty_carton;
        v_available := case
          when coalesce(v_item.qty_per_carton, 0) > 0
            then round(v_item.stock_count / v_item.qty_per_carton, 3)
          else v_item.stock_count
        end;
      else
        v_requested := v_line.quantity;
        v_available := v_item.stock_count;
      end if;
      v_warnings := v_warnings || jsonb_build_object(
        'itemName', v_line.item_name,
        'requested', v_requested,
        'available', v_available,
        'unit', v_line.unit
      );
    end if;

    update public.items
    set stock_count = v_final_stock,
        stock_value = v_final_value,
        avg_cost = case
          when v_final_stock <= 0 or v_final_value <= 0 then 0
          else round(v_final_value / v_final_stock, 2)
        end
    where id = v_line.item_id;

    v_reason := case v_doc.doc_type
      when 'delivery_note' then 'ใบส่งของ'
      when 'tax_invoice_receipt' then 'ใบกำกับภาษี/ใบเสร็จรับเงิน'
      else 'ใบแจ้งหนี้'
    end;

    insert into public.stock_movements (
      item_id, user_id, movement_type, qty_base, qty_carton, carton_unit,
      balance_after, unit_cost, movement_value, balance_value_after,
      reason, document_id
    ) values (
      v_line.item_id, p_user_id, 'auto_out', -v_base,
      case when v_line.qty_carton is not null then -v_line.qty_carton else null end,
      v_line.carton_unit,
      v_final_stock, v_unit_cost, v_move_value, v_final_value,
      'ตัดสต็อกจาก' || v_reason || ' ' || coalesce(v_doc.doc_number, ''),
      p_document_id
    );
  end loop;

  return jsonb_build_object('warnings', v_warnings);
end;
$$;

create or replace function public.create_invoice_from_sources(
  p_user_id uuid,
  p_document jsonb,
  p_lines jsonb,
  p_source_ids uuid[]
)
returns table (deal_id uuid, document_id uuid, warnings jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal_id uuid;
  v_document_id uuid;
  v_customer_id uuid;
  v_doc_number text;
  v_source_id uuid;
  v_source public.documents%rowtype;
  v_line jsonb;
  v_src_line public.document_line_items%rowtype;
  v_billed numeric;
  v_remaining numeric;
  v_all_covered boolean;
  v_qt_id uuid;
  v_warnings jsonb;
  v_has_ref_line boolean := false;
  v_ref_source_ids uuid[] := '{}';
  v_detail_source_ids uuid[] := '{}';
  -- Initialize to '{}' not NULL: a NULL array makes `x @> array[..]` NULL,
  -- so the append-guard below would never fire and the collection stays empty.
  v_source_deal_ids uuid[] := '{}';
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;
  if not public.client_workspace_can(p_user_id, 'canSendFinancialDocuments') then
    raise exception 'You do not have permission to issue this document';
  end if;

  if (p_document->>'doc_type') is distinct from 'invoice'
     or coalesce(p_document->>'status', '') <> 'sent' then
    raise exception 'This RPC only creates sent invoices';
  end if;

  if p_source_ids is null or cardinality(p_source_ids) = 0 then
    raise exception 'Select at least one source document';
  end if;

  v_customer_id := nullif(p_document->>'customer_id', '')::uuid;
  if v_customer_id is null or not exists (
    select 1 from public.customers
    where id = v_customer_id and user_id = p_user_id
  ) then
    raise exception 'Customer not found';
  end if;

  -- Lock every source document in deterministic ascending id order (the
  -- same order revert_invoice_sources uses) and validate state. Sorted
  -- locking prevents deadlocks between concurrent billing/revert calls.
  for v_source_id in
    select src.id from unnest(p_source_ids) as src(id) order by src.id
  loop
    select * into v_source
    from public.documents
    where id = v_source_id
    for update;

    if not found then
      raise exception 'Source document % not found', v_source_id;
    end if;
    if v_source.user_id <> p_user_id then
      raise exception 'Not authorized';
    end if;
    if v_source.doc_type not in ('quotation', 'delivery_note') then
      raise exception 'Source % must be a quotation or delivery note', v_source_id;
    end if;
    if v_source.status <> 'sent' then
      raise exception 'Source % is no longer available for billing',
        coalesce(v_source.doc_number, v_source_id::text);
    end if;
    -- A `sent` source with an active positive reference-mode invoice is a
    -- legacy inconsistent state; never bill it a second time.
    if exists (
      select 1
      from public.document_line_items li
      join public.documents d on d.id = li.document_id
      where li.source_document_id = v_source_id
        and li.source_line_item_id is null
        and coalesce(li.quantity, 0) > 0
        and d.doc_type = 'invoice'
        and d.status not in ('voided', 'draft')
    ) then
      raise exception 'เอกสารต้นทาง % ถูกออกบิลแบบอ้างอิงไว้แล้ว',
        coalesce(v_source.doc_number, v_source_id::text);
    end if;
    if v_source.customer_id is not null and v_source.customer_id <> v_customer_id then
      raise exception 'Source % belongs to a different customer — one invoice per customer',
        coalesce(v_source.doc_number, v_source_id::text);
    end if;
    if v_source.deal_id is not null
       and not (v_source_deal_ids @> array[v_source.deal_id]) then
      v_source_deal_ids := v_source_deal_ids || array[v_source.deal_id];
    end if;
  end loop;

  -- Resolve the deal: explicit -> the sources' single shared deal -> create
  -- one. Multiple source deals are allowed (periodic billing); the invoice
  -- then lives in a new deal while each source stays in its own.
  v_deal_id := nullif(p_document->>'deal_id', '')::uuid;
  if v_deal_id is null and cardinality(v_source_deal_ids) = 1 then
    v_deal_id := v_source_deal_ids[1];
  end if;
  if v_deal_id is null then
    insert into public.deals (user_id, customer_id, title)
    values (p_user_id, v_customer_id, nullif(trim(coalesce(p_document->>'title', '')), ''))
    returning id into v_deal_id;
  elsif not exists (
    select 1 from public.deals
    where id = v_deal_id and user_id = p_user_id
  ) then
    raise exception 'Deal not found';
  end if;

  -- Validate every payload line under lock:
  --  • lineage source ids must belong to this invoice;
  --  • detail rows re-check remaining quantities;
  --  • collect which sources use reference rows vs detail rows.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if nullif(trim(coalesce(v_line->>'source_document_id', '')), '') is not null then
      v_source_id := (v_line->>'source_document_id')::uuid;
      if v_source_id is null or not (p_source_ids @> array[v_source_id]) then
        raise exception 'Line references a document that is not part of this invoice';
      end if;
      if nullif(trim(coalesce(v_line->>'source_line_item_id', '')), '') is null then
        -- Null source_line_item_id: either a qty-0 detail group marker or a
        -- positive reference-mode summary row.
        if coalesce((v_line->>'quantity')::numeric, 0) > 0 then
          v_has_ref_line := true;
          if not (v_ref_source_ids @> array[v_source_id]) then
            v_ref_source_ids := v_ref_source_ids || array[v_source_id];
          end if;
        end if;
      else
        if not (v_detail_source_ids @> array[v_source_id]) then
          v_detail_source_ids := v_detail_source_ids || array[v_source_id];
        end if;
      end if;
    end if;

    continue when nullif(trim(coalesce(v_line->>'source_line_item_id', '')), '') is null;

    v_source_id := (v_line->>'source_document_id')::uuid;
    if v_source_id is null or not (p_source_ids @> array[v_source_id]) then
      raise exception 'Line references a document that is not part of this invoice';
    end if;

    select * into v_src_line
    from public.document_line_items dli
    where dli.id = (v_line->>'source_line_item_id')::uuid
      and dli.document_id = v_source_id;
    if not found then
      raise exception 'Source line % not found', v_line->>'source_line_item_id';
    end if;

    -- Non-negative detail sum (matches client/audit coverage math).
    select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
      into v_billed
    from public.document_line_items li
    join public.documents d on d.id = li.document_id
    where li.source_document_id = v_source_id
      and li.source_line_item_id = v_src_line.id
      and d.doc_type = 'invoice'
      and d.status not in ('voided', 'draft');

    v_remaining := coalesce(v_src_line.quantity, 0) - v_billed;
    if coalesce((v_line->>'quantity')::numeric, 0) > v_remaining + 0.000000001 then
      raise exception 'จำนวนที่จะออกบิลของ "%" มากกว่ายอดคงเหลือ (%)',
        coalesce(v_line->>'item_name', ''),
        trim_scale(greatest(0, v_remaining));
    end if;
  end loop;

  -- Reference-mode guard: a reference row is a single summary line with no
  -- per-line quantities. The RPC cannot infer full coverage from that row
  -- alone, so it requires the updated client's explicit attestation and
  -- only allows it when the source has no prior active billing coverage and
  -- no detail rows for the same source in this payload.
  if v_has_ref_line then
    if lower(coalesce(p_document->>'reference_full_coverage', '')) <> 'true' then
      raise exception 'โหมดอ้างอิงออกได้เฉพาะเมื่อออกบิลเต็มจำนวนเอกสารต้นทาง กรุณาอัปเดตหน้าและใช้โหมดรายละเอียด';
    end if;

    foreach v_source_id in array v_ref_source_ids loop
      if v_detail_source_ids @> array[v_source_id] then
        raise exception 'ไม่สามารถใช้โหมดอ้างอิงร่วมกับรายการรายละเอียดของเอกสารต้นทางเดียวกันได้';
      end if;

      select * into v_source
      from public.documents
      where id = v_source_id;

      if exists (
        select 1
        from public.document_line_items li
        join public.documents d on d.id = li.document_id
        where li.source_document_id = v_source_id
          and coalesce(li.quantity, 0) > 0
          and d.doc_type = 'invoice'
          and d.status not in ('voided', 'draft')
      ) then
        raise exception 'เอกสารต้นทาง % มีการออกบิลไปแล้วบางส่วน ไม่สามารถใช้โหมดอ้างอิงได้ กรุณาใช้โหมดรายละเอียด',
          coalesce(v_source.doc_number, v_source_id::text);
      end if;
    end loop;
  end if;

  v_doc_number := nullif(trim(coalesce(p_document->>'doc_number', '')), '');
  if v_doc_number is null then
    v_doc_number := public.generate_doc_number(
      p_user_id,
      'invoice'::public.document_type,
      coalesce(nullif(p_document->>'issue_date', '')::date, current_date)
    );
  end if;

  insert into public.documents (
    user_id, deal_id, customer_id, doc_type, doc_number, status, issue_date,
    vat_registered, vat_rate, wht_rate, discount_percent, discount_amount,
    subtotal, vat_amount, total_amount, wht_amount, net_payable, note,
    show_dn_variance, dn_appendix, customer_po_number, task_name, converted_from_id,
    print_title_variant
  ) values (
    p_user_id, v_deal_id, v_customer_id, 'invoice', v_doc_number, 'sent',
    coalesce(nullif(p_document->>'issue_date', '')::date, current_date),
    coalesce((p_document->>'vat_registered')::boolean, false),
    coalesce((p_document->>'vat_rate')::numeric, 7),
    coalesce((p_document->>'wht_rate')::numeric, 0),
    coalesce((p_document->>'discount_percent')::numeric, 0),
    coalesce((p_document->>'discount_amount')::numeric, 0),
    coalesce((p_document->>'subtotal')::numeric, 0),
    coalesce((p_document->>'vat_amount')::numeric, 0),
    coalesce((p_document->>'total_amount')::numeric, 0),
    coalesce((p_document->>'wht_amount')::numeric, 0),
    coalesce((p_document->>'net_payable')::numeric, 0),
    nullif(p_document->>'note', ''),
    coalesce((p_document->>'show_dn_variance')::boolean, false),
    coalesce((p_document->>'dn_appendix')::boolean, false),
    nullif(p_document->>'customer_po_number', ''),
    nullif(p_document->>'task_name', ''),
    nullif(p_document->>'converted_from_id', '')::uuid,
    nullif(p_document->>'print_title_variant', '')
  ) returning id into v_document_id;

  insert into public.document_line_items (
    document_id, user_id, item_id, item_name, line_note, item_sku, item_type,
    unit, unit_price, quantity, base_quantity, discount_percent, discount_amount,
    qty_carton, carton_unit, line_total, source_document_id, source_line_item_id,
    source_delivered_qty, source_unit_price, sort_order
  )
  select
    v_document_id, p_user_id,
    nullif(line->>'item_id', '')::uuid,
    coalesce(line->>'item_name', ''),
    nullif(line->>'line_note', ''),
    nullif(line->>'item_sku', ''),
    coalesce(nullif(line->>'item_type', '')::public.item_type, 'product'::public.item_type),
    coalesce(nullif(line->>'unit', ''), 'ชิ้น'),
    coalesce((line->>'unit_price')::numeric, 0),
    coalesce((line->>'quantity')::numeric, 0),
    (line->>'base_quantity')::numeric,
    coalesce((line->>'discount_percent')::numeric, 0),
    coalesce((line->>'discount_amount')::numeric, 0),
    (line->>'qty_carton')::numeric,
    nullif(line->>'carton_unit', ''),
    coalesce((line->>'line_total')::numeric, 0),
    nullif(line->>'source_document_id', '')::uuid,
    nullif(line->>'source_line_item_id', '')::uuid,
    (line->>'source_delivered_qty')::numeric,
    (line->>'source_unit_price')::numeric,
    coalesce((line->>'sort_order')::int, 0)
  from jsonb_array_elements(p_lines) as line;

  -- Link delivery-note sources. so_header is a frozen snapshot of the DN's
  -- dn_so_header at billing time — later DN edits never change this invoice.
  insert into public.invoice_delivery_notes (
    invoice_id, delivery_note_id, user_id, delivery_note_number, issue_date,
    subtotal, vat_amount, total_amount, so_header
  )
  select
    v_document_id, d.id, p_user_id, coalesce(d.doc_number, d.id::text), d.issue_date,
    coalesce(nullif(d.subtotal, 0), (
      select coalesce(sum(li.line_total), 0)
      from public.document_line_items li
      where li.document_id = d.id
    )),
    coalesce(d.vat_amount, 0),
    coalesce(nullif(d.total_amount, 0), coalesce(nullif(d.subtotal, 0), (
      select coalesce(sum(li.line_total), 0)
      from public.document_line_items li
      where li.document_id = d.id
    ))),
    nullif(btrim(coalesce(d.dn_so_header, '')), '')
  from public.documents d
  where d.id = any(p_source_ids)
    and d.doc_type = 'delivery_note';

  -- Flip each source: converted only when actually fully billed.
  --  • A real reference-mode billing row is a POSITIVE quantity row with
  --    source_line_item_id NULL. Zero-qty detail group markers share the
  --    null line shape but must never count as coverage.
  --  • Otherwise use line-to-line coverage across active invoice lines,
  --    which keeps partial detail billing `sent` for later invoices.
  foreach v_source_id in array p_source_ids loop
    if exists (
      select 1
      from public.document_line_items li
      join public.documents d on d.id = li.document_id
      where li.source_document_id = v_source_id
        and li.source_line_item_id is null
        and coalesce(li.quantity, 0) > 0
        and d.doc_type = 'invoice'
        and d.status not in ('voided', 'draft')
    ) then
      v_all_covered := true;
    else
      select not exists (
        select 1
        from public.document_line_items src
        where src.document_id = v_source_id
          and (
            select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
            from public.document_line_items li
            join public.documents d on d.id = li.document_id
            where li.source_document_id = v_source_id
              and li.source_line_item_id = src.id
              and d.doc_type = 'invoice'
              and d.status not in ('voided', 'draft')
          ) < coalesce(src.quantity, 0) - 0.000000001
      ) into v_all_covered;
    end if;

    update public.documents as d
    set status = (case when v_all_covered then 'converted' else 'sent' end)::public.document_status,
        deal_id = coalesce(d.deal_id, v_deal_id)
    where d.id = v_source_id
      and d.user_id = p_user_id;
  end loop;

  -- Cascade: a quotation is done only when ALL of its delivery notes are
  -- converted AND the quotation itself is covered: every positive-quantity
  -- quotation line is fully covered by active (non-voided, non-draft)
  -- invoice detail/reference lines and/or eligible (non-voided sent,
  -- converted, overdue) delivery-note lines. Direct and delivered quantities
  -- are summed and clamped at the quoted quantity; zero-quantity lines need
  -- no billing. A positive active reference-mode invoice row covers the
  -- whole quotation.
  for v_qt_id in
    select distinct d.converted_from_id
    from public.documents d
    where d.id = any(p_source_ids)
      and d.doc_type = 'delivery_note'
      and d.converted_from_id is not null
  loop
    if exists (
      select 1 from public.documents dn
      where dn.user_id = p_user_id
        and dn.doc_type = 'delivery_note'
        and dn.converted_from_id = v_qt_id
    ) and not exists (
      select 1 from public.documents dn
      where dn.user_id = p_user_id
        and dn.doc_type = 'delivery_note'
        and dn.converted_from_id = v_qt_id
        and dn.status <> 'converted'
    ) and (
      exists (
        select 1
        from public.document_line_items li
        join public.documents d on d.id = li.document_id
        where li.source_document_id = v_qt_id
          and li.source_line_item_id is null
          and coalesce(li.quantity, 0) > 0
          and d.doc_type = 'invoice'
          and d.status not in ('voided', 'draft')
      )
      or not exists (
        select 1
        from public.document_line_items src
        where src.document_id = v_qt_id
          and coalesce(src.quantity, 0) > 0.000000001
          and (
            (
              select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
              from public.document_line_items li
              join public.documents d on d.id = li.document_id
              where li.source_document_id = v_qt_id
                and li.source_line_item_id = src.id
                and d.doc_type = 'invoice'
                and d.status not in ('voided', 'draft')
            )
            +
            (
              select coalesce(sum(greatest(coalesce(dnl.quantity, 0), 0)), 0)
              from public.document_line_items dnl
              join public.documents dn on dn.id = dnl.document_id
              where dnl.source_document_id = v_qt_id
                and dnl.source_line_item_id = src.id
                and dn.user_id = p_user_id
                and dn.doc_type = 'delivery_note'
                and dn.status in ('sent', 'converted', 'overdue')
            )
          ) < coalesce(src.quantity, 0) - 0.000000001
      )
    ) then
      update public.documents
      set status = 'converted'
      where id = v_qt_id
        and user_id = p_user_id
        and doc_type = 'quotation';
    end if;
  end loop;

  select (public.deduct_stock_for_document(v_document_id, p_user_id) ->> 'warnings')::jsonb
    into v_warnings;

  return query select v_deal_id, v_document_id, coalesce(v_warnings, '[]'::jsonb);
end;
$$;

revoke execute on function public.create_invoice_from_sources(uuid, jsonb, jsonb, uuid[]) from public;
grant execute on function public.create_invoice_from_sources(uuid, jsonb, jsonb, uuid[]) to authenticated;

create or replace function public.return_stock_for_credit_note(
  p_document_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc record;
  v_line public.document_line_items%rowtype;
  v_item record;
  v_base numeric;
  v_new_stock numeric;
  v_unit_cost numeric;
  v_move_value numeric;
  v_new_value numeric;
begin
  select doc_number into v_doc from public.documents where id = p_document_id;
  if not found then
    return;
  end if;

  -- Idempotency guard, matching the TypeScript implementation.
  if exists (
    select 1 from public.stock_movements
    where document_id = p_document_id
      and movement_type = 'return_in'
  ) then
    return;
  end if;

  for v_line in
    select * from public.document_line_items
    where document_id = p_document_id
  loop
    continue when v_line.item_type <> 'product' or v_line.item_id is null;

    select stock_count, avg_cost, stock_value into v_item
    from public.items where id = v_line.item_id;
    continue when not found;

    v_base := round(coalesce(v_line.base_quantity, v_line.quantity, 0), 3);
    continue when v_base <= 0;

    v_new_stock := round(v_item.stock_count + v_base, 3);
    v_unit_cost := round(coalesce(v_item.avg_cost, 0), 2);
    v_move_value := round(v_base * v_unit_cost, 2);
    v_new_value := round(coalesce(v_item.stock_value, 0) + v_move_value, 2);

    update public.items
    set stock_count = v_new_stock,
        stock_value = v_new_value,
        avg_cost = case
          when v_new_stock <= 0 or v_new_value <= 0 then 0
          else round(v_new_value / v_new_stock, 2)
        end
    where id = v_line.item_id;

    insert into public.stock_movements (
      item_id, user_id, movement_type, qty_base, qty_carton, carton_unit,
      balance_after, unit_cost, movement_value, balance_value_after,
      reason, document_id
    ) values (
      v_line.item_id, p_user_id, 'return_in', v_base, null, v_line.carton_unit,
      v_new_stock, v_unit_cost, v_move_value, v_new_value,
      trim('รับคืนสินค้าจากใบลดหนี้ ' || coalesce(v_doc.doc_number, '')),
      p_document_id
    );
  end loop;
end;
$$;

create or replace function public.save_adjustment_note(p_user_id uuid, p_document jsonb, p_lines jsonb)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_doc_type text;
  v_status text;
  v_target_id uuid;
  v_customer_id uuid;
  v_doc_number text;
  v_ref_id uuid;
  v_invoice_total numeric;
  v_existing_credits numeric;
  v_remaining numeric;
  v_new_total numeric;
  v_line jsonb;
  v_idx int := 0;
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;

  v_doc_type := p_document->>'doc_type';
  if v_doc_type not in ('credit_note', 'debit_note') then
    raise exception 'This RPC only saves credit or debit notes';
  end if;

  v_status := coalesce(nullif(p_document->>'status', ''), 'draft');
  if v_status not in ('draft', 'issued') then
    raise exception 'Invalid adjustment note status';
  end if;

  v_target_id := nullif(p_document->>'id', '')::uuid;

  if v_status = 'draft' then
    if not public.client_workspace_can(p_user_id, 'canCreateEditDocuments') then
      raise exception 'You do not have permission to create document drafts';
    end if;
  else
    if not public.client_workspace_can(p_user_id, public.document_type_permission(v_doc_type)) then
      raise exception 'You do not have permission to issue this document';
    end if;
  end if;

  v_ref_id := nullif(p_document->>'converted_from_id', '')::uuid;

  if v_target_id is null then
    v_customer_id := nullif(p_document->>'customer_id', '')::uuid;
    if v_customer_id is null or not exists (
      select 1 from public.customers
      where id = v_customer_id and user_id = p_user_id
    ) then
      raise exception 'Customer not found';
    end if;
  else
    -- Draft edit: the target must be this workspace's own draft note.
    if not exists (
      select 1 from public.documents
      where id = v_target_id
        and user_id = p_user_id
        and doc_type = v_doc_type::public.document_type
        and status = 'draft'
    ) then
      raise exception 'Can only edit draft adjustment notes';
    end if;
  end if;

  -- Over-credit guard, enforced server-side under a row lock on the invoice:
  -- cumulative active credits against the source must not exceed its total.
  if v_doc_type = 'credit_note' and v_ref_id is not null then
    select coalesce(total_amount, 0)
      into v_invoice_total
    from public.documents
    where id = v_ref_id
      and user_id = p_user_id
      and doc_type in ('invoice', 'tax_invoice_receipt')
    for update;

    if found then
      select coalesce(sum(d.total_amount), 0)
        into v_existing_credits
      from public.documents d
      where d.user_id = p_user_id
        and d.doc_type = 'credit_note'
        and d.converted_from_id = v_ref_id
        and d.status <> 'voided'
        and d.id <> coalesce(v_target_id, '00000000-0000-0000-0000-000000000000'::uuid);

      v_new_total := coalesce((p_document->>'total_amount')::numeric, 0);
      v_remaining := v_invoice_total - v_existing_credits;
      if v_invoice_total > 0 and v_new_total > v_remaining + 0.01 then
        raise exception 'ยอดใบลดหนี้รวมเกินกว่าที่จะลดได้ — วงเงินคงเหลือที่ลดได้ ฿%',
          to_char(greatest(0, v_remaining), 'FM999,999,999,990.00');
      end if;
    end if;
  end if;

  if v_target_id is null then
    v_doc_number := nullif(trim(coalesce(p_document->>'doc_number', '')), '');
    if v_doc_number is null then
      v_doc_number := public.generate_doc_number(
        p_user_id,
        v_doc_type::public.document_type,
        coalesce(nullif(p_document->>'issue_date', '')::date, current_date)
      );
    end if;

    insert into public.documents (
      user_id, deal_id, customer_id, doc_type, doc_number, status, issue_date,
      vat_registered, vat_rate, wht_rate, discount_percent, discount_amount,
      subtotal, vat_amount, total_amount, wht_amount, net_payable, note,
      customer_po_number, task_name,
      converted_from_id
    ) values (
      p_user_id,
      nullif(p_document->>'deal_id', '')::uuid,
      v_customer_id,
      v_doc_type::public.document_type,
      v_doc_number,
      v_status::public.document_status,
      coalesce(nullif(p_document->>'issue_date', '')::date, current_date),
      coalesce((p_document->>'vat_registered')::boolean, false),
      coalesce((p_document->>'vat_rate')::numeric, 7),
      coalesce((p_document->>'wht_rate')::numeric, 0),
      coalesce((p_document->>'discount_percent')::numeric, 0),
      coalesce((p_document->>'discount_amount')::numeric, 0),
      coalesce((p_document->>'subtotal')::numeric, 0),
      coalesce((p_document->>'vat_amount')::numeric, 0),
      coalesce((p_document->>'total_amount')::numeric, 0),
      coalesce((p_document->>'wht_amount')::numeric, 0),
      coalesce((p_document->>'net_payable')::numeric, 0),
      nullif(p_document->>'note', ''),
      nullif(p_document->>'customer_po_number', ''),
      nullif(p_document->>'task_name', ''),
      v_ref_id
    )
    returning id into v_target_id;
  else
    update public.documents
    set status = v_status::public.document_status,
        issue_date = coalesce(nullif(p_document->>'issue_date', '')::date, issue_date),
        vat_registered = coalesce((p_document->>'vat_registered')::boolean, vat_registered),
        vat_rate = coalesce((p_document->>'vat_rate')::numeric, vat_rate),
        wht_rate = coalesce((p_document->>'wht_rate')::numeric, wht_rate),
        discount_percent = coalesce((p_document->>'discount_percent')::numeric, discount_percent),
        discount_amount = coalesce((p_document->>'discount_amount')::numeric, discount_amount),
        subtotal = coalesce((p_document->>'subtotal')::numeric, subtotal),
        vat_amount = coalesce((p_document->>'vat_amount')::numeric, vat_amount),
        total_amount = coalesce((p_document->>'total_amount')::numeric, total_amount),
        wht_amount = coalesce((p_document->>'wht_amount')::numeric, wht_amount),
        net_payable = coalesce((p_document->>'net_payable')::numeric, net_payable),
        note = nullif(p_document->>'note', ''),
        customer_po_number = nullif(p_document->>'customer_po_number', ''),
        task_name = nullif(p_document->>'task_name', ''),
        converted_from_id = coalesce(v_ref_id, converted_from_id)
    where id = v_target_id
      and user_id = p_user_id;

    delete from public.document_line_items where document_id = v_target_id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    insert into public.document_line_items (
      document_id, user_id, item_id, item_name, line_note, item_sku, item_type,
      unit, unit_price, quantity, base_quantity, discount_percent, discount_amount,
      qty_carton, carton_unit, line_total, sort_order
    ) values (
      v_target_id, p_user_id,
      nullif(v_line->>'item_id', '')::uuid,
      coalesce(v_line->>'item_name', ''),
      nullif(v_line->>'line_note', ''),
      nullif(v_line->>'item_sku', ''),
      coalesce(nullif(v_line->>'item_type', '')::public.item_type, 'product'::public.item_type),
      coalesce(nullif(v_line->>'unit', ''), 'ชิ้น'),
      coalesce((v_line->>'unit_price')::numeric, 0),
      coalesce((v_line->>'quantity')::numeric, 0),
      coalesce((v_line->>'quantity')::numeric, 0),
      coalesce((v_line->>'discount_percent')::numeric, 0),
      coalesce((v_line->>'discount_amount')::numeric, 0),
      null,
      null,
      coalesce((v_line->>'line_total')::numeric, 0),
      v_idx
    );
    v_idx := v_idx + 1;
  end loop;

  -- Issuing a credit note returns credited products to stock, atomically.
  if v_status = 'issued' and v_doc_type = 'credit_note' then
    perform public.return_stock_for_credit_note(v_target_id, p_user_id);
  end if;

  return v_target_id;
end;
$function$;

revoke execute on function public.save_adjustment_note(uuid, jsonb, jsonb) from public;
grant execute on function public.save_adjustment_note(uuid, jsonb, jsonb) to authenticated;

revoke execute on function public.deduct_stock_for_document(uuid, uuid) from public;
grant execute on function public.deduct_stock_for_document(uuid, uuid) to authenticated;
revoke execute on function public.return_stock_for_credit_note(uuid, uuid) from public;
grant execute on function public.return_stock_for_credit_note(uuid, uuid) to authenticated;

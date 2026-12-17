-- ============================================================
-- 2026-12-18 — Quotation cascade requires genuine quotation coverage
--
-- APPLY ORDER
--   1. Apply `sql/20261216_fix_invoice_source_coverage.sql` first (Phase 1).
--   2. Apply THIS file in the Supabase SQL editor (manual-apply convention).
--   3. Optionally run the read-only audits
--      `sql/20261216_audit_false_converted_sources.sql` and
--      `sql/20261217_audit_sent_but_covered_sources.sql`.
--   4. Only with owner approval, run
--      `sql/20261216_repair_false_converted_sources_OWNER_APPROVAL.sql`.
--
-- WHAT THIS MIGRATION DOES
--   `create_invoice_from_sources` and `revert_invoice_sources` keep the
--   exact Phase 1 bodies except the quotation cascade block: a quotation is
--   marked/kept `converted` only when ALL of its delivery notes are
--   converted AND the quotation itself is covered. Every positive quotation
--   line must be fully covered by active (non-voided, non-draft) invoice
--   detail lines and/or eligible (non-voided sent/converted/overdue)
--   delivery-note lines, with direct + delivered quantities summed and
--   clamped at the quoted quantity. A positive active reference-mode invoice
--   row covers the whole quotation; zero/all-zero-line quotations are
--   vacuously covered. Partial delivery cascades therefore leave the
--   quotation `sent` for later continuation instead of producing a
--   `converted` dead-end with unbilled quantity.
--
--   Signature, grants, permissions, validation, stock call and the Phase 1
--   invoice/revert coverage rules are unchanged.
--
-- ROLLBACK ORDER
--   1. Run `sql/20261218_fix_quotation_cascade_coverage_ROLLBACK.sql` to
--      restore the exact Phase 1 definitions of both functions + grants.
--   2. Statuses already changed by the fixed functions are not undone.
-- ============================================================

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




create or replace function public.revert_invoice_sources(
  p_invoice_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.documents%rowtype;
  v_source_ids uuid[];
  v_qt_ids uuid[];
  v_sid uuid;
  v_qt_id uuid;
  v_dn_covered boolean;
  v_qt_covered boolean;
begin
  select * into v_invoice
  from public.documents
  where id = p_invoice_id
  for update;

  if not found then
    return;
  end if;
  if v_invoice.user_id <> p_user_id or v_invoice.doc_type <> 'invoice' then
    raise exception 'Not authorized';
  end if;

  -- Collect every source: line-item tracing, delivery-note links, and the
  -- legacy single converted_from_id pointer.
  v_source_ids := '{}'::uuid[];
  for v_sid in
    select distinct li.source_document_id
    from public.document_line_items li
    where li.document_id = p_invoice_id
      and li.source_document_id is not null
    union
    select distinct idn.delivery_note_id
    from public.invoice_delivery_notes idn
    where idn.invoice_id = p_invoice_id
      and idn.delivery_note_id is not null
    union
    select v_invoice.converted_from_id
    where v_invoice.converted_from_id is not null
  loop
    if exists (
      select 1 from public.documents d
      where d.id = v_sid
        and d.user_id = p_user_id
        and d.doc_type in ('quotation', 'delivery_note')
    ) and not (v_source_ids @> array[v_sid]) then
      v_source_ids := v_source_ids || array[v_sid];
    end if;
  end loop;

  if cardinality(v_source_ids) = 0 then
    return;
  end if;

  -- Lock every affected source document in deterministic ascending id order
  -- BEFORE releasing links or reading coverage. create_invoice_from_sources
  -- locks its source documents in the same order, so a concurrent create
  -- cannot commit a new source status between our coverage read and update.
  for v_sid in
    select d.id
    from public.documents d
    where d.id = any(v_source_ids)
      and d.user_id = p_user_id
    order by d.id
    for update
  loop
    perform 1;
  end loop;

  -- Release this invoice's delivery-note links.
  update public.invoice_delivery_notes
  set released_at = now()
  where invoice_id = p_invoice_id
    and released_at is null;

  -- Delivery notes: recompute actual coverage across remaining ACTIVE
  -- invoices. An active positive reference row covers the whole DN;
  -- otherwise sum non-negative line-to-line detail quantities per DN line.
  -- Converted DNs still fully covered stay/set converted; under-covered ones
  -- restore to sent. A zero-line DN has no unbilled quantity: NOT EXISTS over
  -- an empty line set is vacuously full coverage, matching create.
  for v_sid in
    select unnest(v_source_ids) as id
  loop
    if not exists (
      select 1 from public.documents d
      where d.id = v_sid
        and d.doc_type = 'delivery_note'
    ) then
      continue;
    end if;

    if exists (
      select 1
      from public.document_line_items li
      join public.documents d on d.id = li.document_id
      where li.source_document_id = v_sid
        and li.source_line_item_id is null
        and coalesce(li.quantity, 0) > 0
        and d.doc_type = 'invoice'
        and d.status not in ('voided', 'draft')
    ) then
      v_dn_covered := true;
    else
      select not exists (
        select 1
        from public.document_line_items src
        where src.document_id = v_sid
          and (
            select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
            from public.document_line_items li
            join public.documents d on d.id = li.document_id
            where li.source_document_id = v_sid
              and li.source_line_item_id = src.id
              and d.doc_type = 'invoice'
              and d.status not in ('voided', 'draft')
          ) < coalesce(src.quantity, 0) - 0.000000001
      ) into v_dn_covered;
    end if;

    update public.documents
    set status = (case when v_dn_covered then 'converted' else 'sent' end)::public.document_status
    where id = v_sid
      and user_id = p_user_id
      and doc_type = 'delivery_note'
      and status in ('sent', 'converted');
  end loop;

  -- Quotations: directly billed via active positive reference row or full
  -- non-negative line-to-line detail coverage, or fully covered by the
  -- all-DNs-converted cascade. DNs were updated above, so a DN restored to
  -- sent breaks the cascade. A zero-line quotation has no unbilled quantity
  -- and is vacuously full, matching create (unless an active reference row
  -- or cascade already covers it).
  v_qt_ids := '{}'::uuid[];
  for v_qt_id in
    select distinct d.converted_from_id
    from public.documents d
    where d.id = any(v_source_ids)
      and d.doc_type = 'delivery_note'
      and d.converted_from_id is not null
  loop
    if not (v_qt_ids @> array[v_qt_id]) then
      v_qt_ids := v_qt_ids || array[v_qt_id];
    end if;
  end loop;
  for v_sid in
    select unnest(v_source_ids) as id
  loop
    if exists (
      select 1 from public.documents d
      where d.id = v_sid and d.doc_type = 'quotation'
    ) and not (v_qt_ids @> array[v_sid]) then
      v_qt_ids := v_qt_ids || array[v_sid];
    end if;
  end loop;

  foreach v_qt_id in array v_qt_ids loop
    v_qt_covered := false;

    -- Reference-mode summary billing for the quotation itself.
    if exists (
      select 1
      from public.document_line_items li
      join public.documents d on d.id = li.document_id
      where li.source_document_id = v_qt_id
        and li.source_line_item_id is null
        and coalesce(li.quantity, 0) > 0
        and d.doc_type = 'invoice'
        and d.status not in ('voided', 'draft')
    ) then
      v_qt_covered := true;
    end if;

    -- Detail line-to-line coverage for the quotation's own lines (vacuously
    -- full for a zero-line quotation, matching create).
    if not v_qt_covered then
      select not exists (
        select 1
        from public.document_line_items src
        where src.document_id = v_qt_id
          and (
            select coalesce(sum(greatest(coalesce(li.quantity, 0), 0)), 0)
            from public.document_line_items li
            join public.documents d on d.id = li.document_id
            where li.source_document_id = v_qt_id
              and li.source_line_item_id = src.id
              and d.doc_type = 'invoice'
              and d.status not in ('voided', 'draft')
          ) < coalesce(src.quantity, 0) - 0.000000001
      ) into v_qt_covered;
    end if;

    -- Cascade: all delivery notes generated from the quotation are converted,
    -- AND the quotation itself is genuinely covered (same rules as create).
    -- Direct and delivered quantities are summed and clamped at the quoted
    -- quantity; reference-mode rows and zero-quantity quotations are handled
    -- as above.
    if not v_qt_covered
       and exists (
         select 1 from public.documents dn
         where dn.user_id = p_user_id
           and dn.doc_type = 'delivery_note'
           and dn.converted_from_id = v_qt_id
       )
       and not exists (
         select 1 from public.documents dn
         where dn.user_id = p_user_id
           and dn.doc_type = 'delivery_note'
           and dn.converted_from_id = v_qt_id
           and dn.status <> 'converted'
       )
       and (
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
      v_qt_covered := true;
    end if;

    update public.documents
    set status = (case when v_qt_covered then 'converted' else 'sent' end)::public.document_status
    where id = v_qt_id
      and user_id = p_user_id
      and doc_type = 'quotation'
      and status in ('sent', 'converted');
  end loop;
end;
$$;

revoke execute on function public.revert_invoice_sources(uuid, uuid) from public;
grant execute on function public.revert_invoice_sources(uuid, uuid) to authenticated;

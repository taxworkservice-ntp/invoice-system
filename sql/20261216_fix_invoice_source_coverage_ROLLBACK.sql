-- ============================================================
-- ROLLBACK for sql/20261216_fix_invoice_source_coverage.sql
--
-- Restores the EXACT prior definitions of:
--   - public.create_invoice_from_sources(uuid, jsonb, jsonb, uuid[])
--     from sql/20260915_document_print_title_variant.sql:14-313
--   - public.revert_invoice_sources(uuid, uuid)
--     from supabase/migrations/20260830144000_revert_invoice_sources_rpc.sql:47-187
-- including the authenticated execute grants.
--
-- This also rolls back the forward follow-up hardening (deterministic
-- sorted source locks, non-negative detail-quantity sums, vacuous zero-line
-- coverage alignment) because those live inside the same two function
-- bodies; the audit/repair SQL files are read-only/owner-approved separate
-- scripts and are not function definitions.
--
-- APPLY ORDER / NOTES
--   1. Run this whole file manually in the Supabase SQL editor.
--   2. This intentionally restores the pre-fix behaviour (the partial
--      detail-marker false conversion and link-only / ref-blind revert).
--      Roll back the deployed client as well if you need the old UI; the
--      new client's p_document.reference_full_coverage field is ignored
--      safely by the old create_invoice_from_sources.
--   3. Function rollback does NOT undo document status changes already
--      written by the fixed functions or by the optional repair SQL.
--      Restore repair statuses from the repair backup table if needed.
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

  -- Lock every source document and validate state.
  foreach v_source_id in array p_source_ids loop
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

  -- Re-validate remaining quantities under lock: billed = quantities on
  -- active (non-voided, non-draft) invoice lines referencing each source line.
  for v_line in select * from jsonb_array_elements(p_lines) loop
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

    select coalesce(sum(li.quantity), 0)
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

  -- Flip each source: converted when fully billed. Ref-mode billing (an
  -- active invoice line referencing the whole source with source_line_item_id
  -- NULL) always bills the entire document — treat it as full coverage so the
  -- source drops out of every unbilled queue. Otherwise fall back to
  -- line-to-line coverage, which supports partial billing.
  foreach v_source_id in array p_source_ids loop
    if exists (
      select 1
      from public.document_line_items li
      join public.documents d on d.id = li.document_id
      where li.source_document_id = v_source_id
        and li.source_line_item_id is null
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
            select coalesce(sum(li.quantity), 0)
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

  -- Cascade: a quotation whose delivery notes are ALL converted is done.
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

  -- Release this invoice's delivery-note links.
  update public.invoice_delivery_notes
  set released_at = now()
  where invoice_id = p_invoice_id
    and released_at is null;

  -- Delivery notes revert to 'sent' when no active invoice link remains.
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

    if not exists (
      select 1 from public.invoice_delivery_notes idn
      where idn.delivery_note_id = v_sid
        and idn.released_at is null
    ) then
      update public.documents
      set status = 'sent'
      where id = v_sid
        and user_id = p_user_id
        and doc_type = 'delivery_note'
        and status = 'converted';
    end if;
  end loop;

  -- Quotations are restored only when no longer fully billed by ACTIVE
  -- invoices (other partial invoices may legitimately keep them consumed).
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
    if exists (
      select 1
      from public.document_line_items src
      where src.document_id = v_qt_id
        and (
          select coalesce(sum(li.quantity), 0)
          from public.document_line_items li
          join public.documents d on d.id = li.document_id
          where li.source_document_id = v_qt_id
            and li.source_line_item_id = src.id
            and d.doc_type = 'invoice'
            and d.status not in ('voided', 'draft')
        ) < coalesce(src.quantity, 0) - 0.000000001
    ) then
      update public.documents
      set status = 'sent'
      where id = v_qt_id
        and user_id = p_user_id
        and doc_type = 'quotation'
        and status = 'converted';
    end if;
  end loop;
end;
$$;

revoke execute on function public.revert_invoice_sources(uuid, uuid) from public;
grant execute on function public.revert_invoice_sources(uuid, uuid) to authenticated;

-- ============================================================
-- 2026-12-17 — BillingNoteForm atomic links, keep invoice deals,
-- and draft editing RPC.
--
-- BUGS FIXED
--   BillingNoteForm bypassed create_billing_note_with_links and wrote
--   documents / billing_note_invoices / invoice updates as separate
--   non-atomic requests. It also always created a new deal when no
--   dealId/currentDeal was supplied and re-parented every selected
--   invoice to that deal (`deal_id = resolvedDealId`), silently pulling
--   invoices out of their original deals. Deselected invoices were reset
--   to sent but kept the changed deal_id. A failure mid-sequence could
--   leave orphan links/statuses.
--
-- WHAT THIS MIGRATION DOES
--   1. `create_billing_note_with_links` (same signature/return shape):
--        Re-normalizes the canonical definition from
--        sql/20260903_po_task_propagation.sql (which itself includes the
--        keep-invoice-deals rule from
--        supabase/migrations/20260831134000_billing_note_keep_invoice_deals.sql).
--        The only behavioural addition is `p_document.auto_doc_number`:
--        when absent it defaults to true (old callers still generate a
--        number as before); when explicitly false, a null/empty
--        doc_number stays null so the form can keep the existing draft
--        "no number yet" behaviour and assign one on preview/override.
--        Deal resolution remains: explicit deal_id -> invoices' single
--        shared deal -> new deal for the billing run. Invoices keep their
--        own deal_id; only deal-less invoices adopt the note's deal.
--   2. `update_billing_note_with_links` (new RPC):
--        Atomically saves an existing DRAFT billing note (custom doc
--        number, issue/due dates, VAT/WHT, totals, note, PO/task),
--        reconciles its `billing_note_invoices` links (add/remove), flips
--        newly added selected invoices from sent -> in_billing, restores
--        deselected invoices to sent ONLY from in_billing (paid /
--        partially_paid are never downgraded), and lets deal-less
--        selected invoices adopt the note's deal. Existing invoice
--        deal_ids are NEVER overwritten. Non-draft (paid/sent/etc.)
--        notes are rejected so read-only/paid notes can never regress.
--        Removed draft links are hard-deleted (same semantics as
--        deleteDraftDocument); voided notes still use released_at via
--        documentVoid, which the guard `released_at is null` expects.
--        Deal resolution: explicit p_document.deal_id -> existing note's
--        deal_id -> invoices' single shared deal -> new deal.
--        All affected invoice rows are locked in ascending id order and
--        the whole function runs in one transaction, so failures roll
--        back completely.
--
-- APPLY MANUALLY in the Supabase SQL editor (sql/ files are not
-- auto-applied). Safe to re-run (create or replace). This migration
-- makes NO schema changes.
--
-- ROLLBACK: sql/20261217_billing_note_atomic_links_ROLLBACK.sql
--   (restores the exact 20260903 create_billing_note_with_links body and
--   drops update_billing_note_with_links).
-- ============================================================

-- ---------------------------------------------------------------------------
-- 1. create_billing_note_with_links — canonical latest (normalized over
--    sql/20260903_po_task_propagation.sql). Signature & return unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.create_billing_note_with_links(p_user_id uuid, p_document jsonb, p_invoice_ids uuid[])
 returns table(deal_id uuid, document_id uuid)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_deal_id uuid;
  v_document_id uuid;
  v_customer_id uuid;
  v_doc_number text;
  v_invoice_id uuid;
  v_invoice public.documents%rowtype;
  -- Initialize to '{}' not NULL: a NULL array makes `x @> array[..]` NULL,
  -- so the append-guard below would never fire and the collection stays empty.
  v_invoice_deal_ids uuid[] := '{}';
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;
  if not public.client_workspace_can(p_user_id, 'canCreateEditDocuments') then
    raise exception 'You do not have permission to create document drafts';
  end if;

  v_customer_id := nullif(p_document->>'customer_id', '')::uuid;
  if v_customer_id is null then
    raise exception 'Customer is required';
  end if;
  if not exists (
    select 1 from public.customers
    where id = v_customer_id and user_id = p_user_id
  ) then
    raise exception 'Customer not found';
  end if;

  if p_invoice_ids is null or cardinality(p_invoice_ids) = 0 then
    raise exception 'Select at least one invoice';
  end if;

  -- Lock and validate every invoice: same workspace and customer, still
  -- sent, and not already held by an active billing note.
  foreach v_invoice_id in array p_invoice_ids loop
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
    if v_invoice.doc_type <> 'invoice' or v_invoice.status <> 'sent' then
      raise exception 'ใบแจ้งหนี้ % ไม่พร้อมวางบิล (สถานะปัจจุบันไม่ใช่ส่งแล้ว)',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;
    if v_invoice.customer_id is not null and v_invoice.customer_id <> v_customer_id then
      raise exception 'ใบแจ้งหนี้ % เป็นของลูกค้าอื่น — หนึ่งใบวางบิลต่อหนึ่งลูกค้า',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;
    if exists (
      select 1 from public.billing_note_invoices bi
      where bi.invoice_id = v_invoice_id
        and bi.released_at is null
    ) then
      raise exception 'ใบแจ้งหนี้ % ถูกผูกกับใบวางบิลที่ยังใช้งานอยู่',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;
    if v_invoice.deal_id is not null
       and not (v_invoice_deal_ids @> array[v_invoice.deal_id]) then
      v_invoice_deal_ids := v_invoice_deal_ids || array[v_invoice.deal_id];
    end if;
  end loop;

  -- Resolve (or create) the deal the billing note lives on: explicit ->
  -- the invoices' single shared deal -> a new deal for the billing run.
  -- Invoices themselves are not re-parented (see the update below).
  v_deal_id := nullif(p_document->>'deal_id', '')::uuid;
  if v_deal_id is null and cardinality(v_invoice_deal_ids) = 1 then
    v_deal_id := v_invoice_deal_ids[1];
  end if;
  if v_deal_id is null then
    insert into public.deals (user_id, customer_id, title)
    values (p_user_id, v_customer_id, nullif(trim(coalesce(p_document->>'title', '')), ''))
    returning id into v_deal_id;
  else
    if not exists (
      select 1 from public.deals
      where id = v_deal_id and user_id = p_user_id
    ) then
      raise exception 'Deal not found';
    end if;
  end if;

  v_doc_number := nullif(trim(coalesce(p_document->>'doc_number', '')), '');
  -- Backward compatible: generate when the flag is absent; the form passes
  -- auto_doc_number=false on plain draft save to keep doc_number NULL until
  -- preview/override.
  if v_doc_number is null
     and coalesce((p_document->>'auto_doc_number')::boolean, true) then
    v_doc_number := public.generate_doc_number(
      p_user_id,
      'billing_note'::public.document_type,
      coalesce(nullif(p_document->>'issue_date', '')::date, current_date)
    );
  end if;

  insert into public.documents (
    user_id, deal_id, customer_id, doc_type, doc_number, status, issue_date,
    due_date, vat_registered, vat_rate, wht_rate, subtotal, vat_amount,
    total_amount, wht_amount, net_payable, note,
    customer_po_number, task_name
  ) values (
    p_user_id, v_deal_id, v_customer_id, 'billing_note', v_doc_number, 'draft',
    coalesce(nullif(p_document->>'issue_date', '')::date, current_date),
    nullif(p_document->>'due_date', '')::date,
    coalesce((p_document->>'vat_registered')::boolean, false),
    coalesce((p_document->>'vat_rate')::numeric, 7),
    coalesce((p_document->>'wht_rate')::numeric, 0),
    coalesce((p_document->>'subtotal')::numeric, 0),
    coalesce((p_document->>'vat_amount')::numeric, 0),
    coalesce((p_document->>'total_amount')::numeric, 0),
    coalesce((p_document->>'wht_amount')::numeric, 0),
    coalesce((p_document->>'net_payable')::numeric, 0),
    nullif(p_document->>'note', ''),
    nullif(p_document->>'customer_po_number', ''),
    nullif(p_document->>'task_name', '')
  ) returning id into v_document_id;

  insert into public.billing_note_invoices (
    billing_note_id, invoice_id, user_id, invoice_number, issue_date,
    subtotal, vat_amount, total_amount
  )
  select
    v_document_id, d.id, p_user_id, coalesce(d.doc_number, d.id::text), d.issue_date,
    d.subtotal, d.vat_amount, d.total_amount
  from public.documents d
  where d.id = any(p_invoice_ids);

  -- Flip to in_billing without re-parenting: adopt deal-less invoices into
  -- the billing note's deal; invoices keep their original deal otherwise.
  update public.documents as d
  set status = 'in_billing',
      deal_id = coalesce(d.deal_id, v_deal_id)
  where d.id = any(p_invoice_ids)
    and d.user_id = p_user_id
    and d.status = 'sent';

  return query select v_deal_id, v_document_id;
end;
$function$;

revoke execute on function public.create_billing_note_with_links(uuid, jsonb, uuid[]) from public;
grant execute on function public.create_billing_note_with_links(uuid, jsonb, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. update_billing_note_with_links — atomic edit of an existing draft.
-- ---------------------------------------------------------------------------
create or replace function public.update_billing_note_with_links(
  p_user_id uuid,
  p_document jsonb,
  p_invoice_ids uuid[]
)
returns table (deal_id uuid, document_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal_id uuid;
  v_document_id uuid;
  v_customer_id uuid;
  v_doc_number text;
  v_invoice_id uuid;
  v_invoice public.documents%rowtype;
  v_note public.documents%rowtype;
  v_selected_ids uuid[];
  v_existing_link_ids uuid[] := '{}';
  v_deselected_ids uuid[] := '{}';
  v_affected_ids uuid[] := '{}';
  v_invoice_deal_ids uuid[] := '{}';
  v_was_linked boolean;
begin
  if not public.is_client_workspace_member(p_user_id) then
    raise exception 'Not authorized';
  end if;
  if not public.client_workspace_can(p_user_id, 'canCreateEditDocuments') then
    raise exception 'You do not have permission to edit document drafts';
  end if;

  v_document_id := nullif(trim(coalesce(p_document->>'id', '')), '')::uuid;
  if v_document_id is null then
    raise exception 'Billing note id is required';
  end if;

  select * into v_note
  from public.documents
  where id = v_document_id
  for update;

  if not found then
    raise exception 'Billing note not found';
  end if;
  if v_note.user_id <> p_user_id then
    raise exception 'Not authorized';
  end if;
  if v_note.doc_type <> 'billing_note' then
    raise exception 'Document % is not a billing note', v_document_id;
  end if;
  if v_note.status <> 'draft' then
    raise exception 'แก้ไขได้เฉพาะใบวางบิลฉบับร่างเท่านั้น';
  end if;

  v_customer_id := nullif(trim(coalesce(p_document->>'customer_id', '')), '')::uuid;
  if v_customer_id is null then
    raise exception 'Customer is required';
  end if;
  if not exists (
    select 1 from public.customers
    where id = v_customer_id and user_id = p_user_id
  ) then
    raise exception 'Customer not found';
  end if;
  if v_note.customer_id is distinct from v_customer_id then
    raise exception 'ไม่สามารถเปลี่ยนลูกค้าของใบวางบิลได้';
  end if;

  if p_invoice_ids is null or cardinality(p_invoice_ids) = 0 then
    raise exception 'Select at least one invoice';
  end if;

  v_selected_ids := array(
    select distinct t.id
    from unnest(p_invoice_ids) as t(id)
    order by t.id
  );

  -- Invoices currently held by this draft note (active links only).
  select coalesce(array_agg(distinct bi.invoice_id order by bi.invoice_id), '{}'::uuid[])
    into v_existing_link_ids
  from public.billing_note_invoices bi
  where bi.billing_note_id = v_document_id
    and bi.released_at is null;

  -- Lock every invoice this save touches in deterministic id order so
  -- concurrent billing-note saves cannot interleave stale status/link reads.
  v_affected_ids := array(
    select distinct t.id
    from unnest(v_selected_ids || v_existing_link_ids) as t(id)
    order by t.id
  );
  foreach v_invoice_id in array v_affected_ids loop
    perform 1 from public.documents where id = v_invoice_id for update;
  end loop;

  -- Validate every selected invoice under lock: same workspace/customer,
  -- still editable (sent for newly added; not voided for already linked),
  -- and not held by another active billing note.
  foreach v_invoice_id in array v_selected_ids loop
    select * into v_invoice
    from public.documents
    where id = v_invoice_id;

    if not found then
      raise exception 'Invoice % not found', v_invoice_id;
    end if;
    if v_invoice.user_id <> p_user_id then
      raise exception 'Not authorized';
    end if;
    if v_invoice.doc_type <> 'invoice' then
      raise exception 'เอกสาร % ไม่ใช่ใบแจ้งหนี้',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;
    if v_invoice.customer_id is not null and v_invoice.customer_id <> v_customer_id then
      raise exception 'ใบแจ้งหนี้ % เป็นของลูกค้าอื่น — หนึ่งใบวางบิลต่อหนึ่งลูกค้า',
        coalesce(v_invoice.doc_number, v_invoice_id::text);
    end if;

    v_was_linked := v_existing_link_ids @> array[v_invoice_id];
    if not v_was_linked then
      if v_invoice.status <> 'sent' then
        raise exception 'ใบแจ้งหนี้ % ไม่พร้อมวางบิล (สถานะปัจจุบันไม่ใช่ส่งแล้ว)',
          coalesce(v_invoice.doc_number, v_invoice_id::text);
      end if;
      if exists (
        select 1 from public.billing_note_invoices bi
        where bi.invoice_id = v_invoice_id
          and bi.released_at is null
      ) then
        raise exception 'ใบแจ้งหนี้ % ถูกผูกกับใบวางบิลที่ยังใช้งานอยู่',
          coalesce(v_invoice.doc_number, v_invoice_id::text);
      end if;
    else
      if v_invoice.status = 'voided' then
        raise exception 'ใบแจ้งหนี้ % ถูกยกเลิกแล้ว — ไม่สามารถเก็บไว้ในใบวางบิลได้',
          coalesce(v_invoice.doc_number, v_invoice_id::text);
      end if;
    end if;

    if v_invoice.deal_id is not null
       and not (v_invoice_deal_ids @> array[v_invoice.deal_id]) then
      v_invoice_deal_ids := v_invoice_deal_ids || array[v_invoice.deal_id];
    end if;
  end loop;

  -- Deal resolution: explicit deal_id -> existing note's deal -> the
  -- invoices' single shared deal -> a new deal for the billing run.
  -- Invoices are never re-parented; only deal-less selected invoices adopt it.
  v_deal_id := nullif(trim(coalesce(p_document->>'deal_id', '')), '')::uuid;
  if v_deal_id is null then
    v_deal_id := v_note.deal_id;
  end if;
  if v_deal_id is null and cardinality(v_invoice_deal_ids) = 1 then
    v_deal_id := v_invoice_deal_ids[1];
  end if;
  if v_deal_id is null then
    insert into public.deals (user_id, customer_id, title)
    values (p_user_id, v_customer_id, nullif(trim(coalesce(p_document->>'title', '')), ''))
    returning id into v_deal_id;
  else
    if not exists (
      select 1 from public.deals
      where id = v_deal_id and user_id = p_user_id
    ) then
      raise exception 'Deal not found';
    end if;
  end if;

  -- Preserve the existing doc_number when the caller omitted the key
  -- (direct API use); the form sends null to keep / set an unnumbered draft.
  if (p_document ? 'doc_number') then
    v_doc_number := nullif(trim(coalesce(p_document->>'doc_number', '')), '');
  else
    v_doc_number := v_note.doc_number;
  end if;

  update public.documents
  set deal_id = v_deal_id,
      doc_number = v_doc_number,
      issue_date = coalesce(nullif(p_document->>'issue_date', '')::date, issue_date),
      due_date = case
        when (p_document ? 'due_date') then nullif(p_document->>'due_date', '')::date
        else due_date
      end,
      vat_registered = coalesce((p_document->>'vat_registered')::boolean, vat_registered),
      vat_rate = coalesce((p_document->>'vat_rate')::numeric, vat_rate),
      wht_rate = coalesce((p_document->>'wht_rate')::numeric, wht_rate),
      subtotal = coalesce((p_document->>'subtotal')::numeric, subtotal),
      vat_amount = coalesce((p_document->>'vat_amount')::numeric, vat_amount),
      total_amount = coalesce((p_document->>'total_amount')::numeric, total_amount),
      wht_amount = coalesce((p_document->>'wht_amount')::numeric, wht_amount),
      net_payable = coalesce((p_document->>'net_payable')::numeric, net_payable),
      note = case
        when (p_document ? 'note') then nullif(p_document->>'note', '')
        else note
      end,
      customer_po_number = case
        when (p_document ? 'customer_po_number') then nullif(p_document->>'customer_po_number', '')
        else customer_po_number
      end,
      task_name = case
        when (p_document ? 'task_name') then nullif(p_document->>'task_name', '')
        else task_name
      end
  where id = v_document_id
    and user_id = p_user_id
    and status = 'draft';

  -- Invoices removed from this draft: remember them before replacing links
  -- so only they can be restored to sent below.
  select coalesce(array_agg(distinct bi.invoice_id order by bi.invoice_id), '{}'::uuid[])
    into v_deselected_ids
  from public.billing_note_invoices bi
  where bi.billing_note_id = v_document_id
    and bi.released_at is null
    and not (bi.invoice_id = any(v_selected_ids));

  -- Hard-delete the draft's existing link rows (same semantics as
  -- deleteDraftDocument) and insert the current selection; the unique
  -- (billing_note_id, invoice_id) constraint and active-link trigger both
  -- stay satisfied. Voided notes continue to use released_at.
  delete from public.billing_note_invoices
  where billing_note_id = v_document_id;

  insert into public.billing_note_invoices (
    billing_note_id, invoice_id, user_id, invoice_number, issue_date,
    subtotal, vat_amount, total_amount
  )
  select
    v_document_id, d.id, p_user_id, coalesce(d.doc_number, d.id::text), d.issue_date,
    d.subtotal, d.vat_amount, d.total_amount
  from public.documents d
  where d.id = any(v_selected_ids);

  -- Restore removed invoices only from in_billing, and only when no other
  -- active billing note holds them. paid / partially_paid are never reset,
  -- and deal_id is untouched.
  update public.documents as d
  set status = 'sent'
  where d.id = any(v_deselected_ids)
    and d.user_id = p_user_id
    and d.doc_type = 'invoice'
    and d.status = 'in_billing'
    and not exists (
      select 1 from public.billing_note_invoices bi
      where bi.invoice_id = d.id
        and bi.released_at is null
    );

  -- Newly selected invoices flip sent -> in_billing; kept linked invoices
  -- with in_billing/paid/partially_paid status are left untouched.
  update public.documents as d
  set status = 'in_billing',
      deal_id = coalesce(d.deal_id, v_deal_id)
  where d.id = any(v_selected_ids)
    and d.user_id = p_user_id
    and d.status = 'sent';

  -- Deal-less kept invoices may adopt the note's deal; non-null deal_id is
  -- never overwritten.
  update public.documents as d
  set deal_id = v_deal_id
  where d.id = any(v_selected_ids)
    and d.user_id = p_user_id
    and d.deal_id is null
    and d.status <> 'sent';

  return query select v_deal_id, v_document_id;
end;
$$;

revoke execute on function public.update_billing_note_with_links(uuid, jsonb, uuid[]) from public;
grant execute on function public.update_billing_note_with_links(uuid, jsonb, uuid[]) to authenticated;

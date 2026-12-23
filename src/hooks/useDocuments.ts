import { useState, useEffect, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";
import type {
  Document,
  DocumentLineItem,
  BillingNoteInvoice,
  InvoiceDeliveryNote,
  ReceiptInvoice,
} from "../types";

export function useDocuments(userId: string | undefined) {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetch = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);

    // Paged: an unpaged select stops at 1000 rows, so a busy workspace would
    // silently lose the tail of its document list.
    let docs: Document[];
    try {
      docs = (await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("documents")
          .select("*, customer:customer_id(code, name)")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .order("id")
          .range(from, to),
      )) as unknown as Document[];
    } catch (err) {
      setError((err as Error).message || "โหลดเอกสารไม่สำเร็จ");
      setDocuments([]);
      setLoading(false);
      return;
    }

    {
      const docIds = docs.map((doc) => doc.id).filter(Boolean);

      if (docIds.length === 0) {
        setDocuments(docs);
        setLoading(false);
        return;
      }

      const lineItems = await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("document_line_items")
          .select("*")
          .in("document_id", docIds)
          .order("sort_order", { ascending: true })
          .order("id")
          .range(from, to),
      );

      const lineItemsByDoc = new Map<string, DocumentLineItem[]>();
      for (const item of lineItems as unknown as DocumentLineItem[]) {
        const existing = lineItemsByDoc.get(item.document_id) || [];
        existing.push(item);
        lineItemsByDoc.set(item.document_id, existing);
      }

      setDocuments(
        docs.map((doc) => ({
          ...doc,
          line_items: lineItemsByDoc.get(doc.id) || [],
        })) as Document[],
      );
    }
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    fetch();
  }, [fetch]);

  return { documents, loading, error, refetch: fetch };
}

export async function getDocumentDetail(documentId: string) {
  // Both reads depend only on documentId, so fetch them together instead of
  // serially — the document row gates nothing the line items need. Error
  // semantics are unchanged: a document error throws, a line-item error is
  // ignored (falls back to an empty list).
  const [documentResult, lineItemsResult] = await Promise.all([
    supabase.from("documents").select("*, customer:customer_id(*)").eq("id", documentId).single(),
    supabase
      .from("document_line_items")
      .select("*")
      .eq("document_id", documentId)
      .order("sort_order", { ascending: true }),
  ]);

  const { data, error } = documentResult;
  if (error) throw error;

  const doc = data as unknown as Document;

  doc.line_items = (lineItemsResult.data || []) as DocumentLineItem[];

  if (doc.doc_type === "receipt") {
    const { data: receiptInvoices } = await supabase
      .from("receipt_invoices")
      .select("*")
      .eq("receipt_id", documentId)
      .order("issue_date", { ascending: true });
    doc.receipt_invoices = (receiptInvoices || []) as ReceiptInvoice[];
  }

  if (
    doc.line_items.length === 0 &&
    doc.doc_type === "receipt" &&
    (!doc.receipt_invoices || doc.receipt_invoices.length === 0) &&
    doc.deal_id
  ) {
    const { data: dealDocs } = await supabase
      .from("documents")
      .select("id, doc_type")
      .eq("deal_id", doc.deal_id)
      .order("created_at", { ascending: true });

    if (dealDocs) {
      const billingNote = dealDocs.find((d: any) => d.doc_type === "billing_note");
      const invoiceDoc = dealDocs.find((d: any) => d.doc_type === "invoice");

      let sourceIds: string[] = [];
      if (billingNote) {
        const { data: linked } = await supabase
          .from("billing_note_invoices")
          .select("invoice_id")
          .eq("billing_note_id", billingNote.id);
        sourceIds = [(linked || []).map((r: any) => r.invoice_id)].flat();
        if (sourceIds.length === 0) sourceIds = [billingNote.id];
      } else if (invoiceDoc) {
        sourceIds = [invoiceDoc.id];
      }

      if (sourceIds.length > 0) {
        const { data: sourceItems } = await supabase
          .from("document_line_items")
          .select("*")
          .in("document_id", sourceIds)
          .order("sort_order", { ascending: true });
        doc.line_items = (sourceItems || []) as DocumentLineItem[];
      }
    }
  }

  if (doc.doc_type === "billing_note") {
    const { data: invoices } = await supabase
      .from("billing_note_invoices")
      .select("*")
      .eq("billing_note_id", documentId);
    doc.billing_invoices = (invoices || []) as BillingNoteInvoice[];
  }

  if (doc.doc_type === "invoice") {
    const { data: deliveryNotes } = await supabase
      .from("invoice_delivery_notes")
      .select("*")
      .eq("invoice_id", documentId)
      .order("issue_date", { ascending: true });
    doc.invoice_delivery_notes = (deliveryNotes || []) as InvoiceDeliveryNote[];
  }

  return doc;
}

export async function saveDocument(doc: Partial<Document>): Promise<Document> {
  const { data, error } = doc.id
    ? await supabase.from("documents").update(doc).eq("id", doc.id).select("*").single()
    : await supabase.from("documents").insert(doc).select("*").single();

  if (error) throw error;
  return data as unknown as Document;
}

export async function saveLineItems(items: Partial<DocumentLineItem>[]) {
  const { error } = await supabase.from("document_line_items").insert(items);
  if (error) throw error;
}

export async function deleteLineItems(documentId: string) {
  const { error } = await supabase
    .from("document_line_items")
    .delete()
    .eq("document_id", documentId);
  if (error) throw error;
}

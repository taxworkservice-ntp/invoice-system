import { expect, test, type Page } from "@playwright/test";
import { api } from "./helpers/env";
import {
  createCustomer,
  createDeal,
  createDocument,
  createLineItems,
  deleteDealCascade,
  getUserId,
  today,
  uid,
} from "./helpers/data";

/** Accordion wizard: click ถัดไป through the steps until the final step. */
async function advanceWizard(page: Page, clicks: number) {
  for (let index = 0; index < clicks; index += 1) {
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
  }
}

test.describe.serial("invoice from quotation journey", () => {
  let dealId: string;
  const extraDealIds: string[] = [];

  test.beforeAll(async () => {
    const cust = await createCustomer(`E2E Cust INV ${Date.now()}`);
    const deal = await createDeal(cust.id);
    dealId = deal.id;
    const userId = await getUserId();
    const qt = await createDocument({
      id: uid(),
      deal_id: dealId,
      customer_id: cust.id,
      doc_type: "quotation",
      doc_number: "QT-E2E-INV",
      status: "sent",
      issue_date: today(),
      subtotal: 2000,
      vat_amount: 140,
      total_amount: 2140,
      net_payable: 2140,
    });
    await createLineItems([
      {
        document_id: qt.id,
        user_id: userId,
        item_name: "E2E Item",
        item_type: "service",
        unit: "งวด",
        unit_price: 1000,
        quantity: 2,
        base_quantity: 2,
        line_total: 2000,
        sort_order: 0,
      },
    ]);
  });

  test("convert sent quotation → form renders all five steps", async ({ page }) => {
    const { data: qt } = await (
      await api()
    )
      .from("documents")
      .select("id")
      .eq("doc_number", "QT-E2E-INV")
      .single();
    await page.goto(`/documents/new?type=invoice_from_quotation&quotationId=${qt!.id}`);

    await expect(
      page.getByText("ขั้นที่ 1 จาก 5 · ลูกค้าและรอบเอกสาร", { exact: true }),
    ).toBeVisible();
    for (const step of [
      "ลูกค้าและรอบเอกสาร",
      "เลือกใบเสนอราคา",
      "รายการที่จะออกบิล",
      "ตัวเลือกเอกสาร",
      "สรุปและบันทึก",
    ]) {
      await expect(page.getByText(step).first()).toBeVisible();
    }
  });

  test("reference mode is disabled with a Thai reason when quotation quantity is reduced", async ({ page }) => {
    const cust = await createCustomer(`E2E Cust QPART ${Date.now()}`);
    const deal = await createDeal(cust.id);
    extraDealIds.push(deal.id);
    const userId = await getUserId();
    const qtNumber = `QT-E2E-QPART-${Date.now()}`;
    const qt = await createDocument({
      id: uid(),
      deal_id: deal.id,
      customer_id: cust.id,
      doc_type: "quotation",
      doc_number: qtNumber,
      status: "sent",
      issue_date: today(),
      subtotal: 500,
      vat_amount: 0,
      total_amount: 500,
      net_payable: 500,
    });
    await createLineItems([
      {
        document_id: qt.id,
        user_id: userId,
        item_name: "Partial Service",
        item_type: "service",
        unit: "งวด",
        unit_price: 100,
        quantity: 5,
        base_quantity: 5,
        line_total: 500,
        sort_order: 0,
      },
    ]);

    await page.goto(`/documents/new?type=invoice_from_quotation&quotationId=${qt.id}`);
    // Accordion wizard: step 1 (customer) → step 2 (quotation) → step 3 (lines).
    await advanceWizard(page, 2);
    const qty = page.locator('input[inputmode="decimal"]').first();
    await qty.fill("3");
    await qty.blur();
    await advanceWizard(page, 2);
    await page.getByRole("button", { name: "ตรวจสอบและสร้างใบแจ้งหนี้" }).click();

    const dialog = page.getByRole("dialog", { name: "ยืนยันสร้างใบแจ้งหนี้" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: /รายละเอียดสินค้า/ })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: /อ้างอิงใบเสนอราคา/ })).toBeDisabled();
    await expect(
      dialog.getByText(/ใช้ได้เฉพาะเมื่อออกบิลเต็มจำนวนเอกสารต้นทาง/).first(),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "ย้อนกลับไปแก้ไข" }).click();
    await expect(dialog).toBeHidden();
  });

  test("reference mode creates one summary row for a full quotation", async ({ page }) => {
    const cust = await createCustomer(`E2E Cust QREF ${Date.now()}`);
    const deal = await createDeal(cust.id);
    extraDealIds.push(deal.id);
    const userId = await getUserId();
    const qtNumber = `QT-E2E-QREF-${Date.now()}`;
    const qt = await createDocument({
      id: uid(),
      deal_id: deal.id,
      customer_id: cust.id,
      doc_type: "quotation",
      doc_number: qtNumber,
      status: "sent",
      issue_date: today(),
      subtotal: 3000,
      vat_amount: 0,
      total_amount: 3000,
      net_payable: 3000,
    });
    await createLineItems([
      {
        document_id: qt.id,
        user_id: userId,
        item_name: "Full Service",
        item_type: "service",
        unit: "งวด",
        unit_price: 600,
        quantity: 5,
        base_quantity: 5,
        line_total: 3000,
        sort_order: 0,
      },
    ]);

    await page.goto(`/documents/new?type=invoice_from_quotation&quotationId=${qt.id}`);
    await advanceWizard(page, 4);
    await page.getByRole("button", { name: "ตรวจสอบและสร้างใบแจ้งหนี้" }).click();
    const dialog = page.getByRole("dialog", { name: "ยืนยันสร้างใบแจ้งหนี้" });
    await expect(dialog.getByRole("radio", { name: /อ้างอิงใบเสนอราคา/ })).toBeEnabled();
    await dialog.getByText("อ้างอิงใบเสนอราคา", { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: /อ้างอิงใบเสนอราคา/ })).toBeChecked();
    await dialog.getByRole("button", { name: "ยืนยันสร้างใบแจ้งหนี้" }).click();
    await page.waitForURL(/\/deals\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

    const sb = await api();
    const { data: invoices } = await sb
      .from("documents")
      .select("id")
      .eq("deal_id", deal.id)
      .eq("doc_type", "invoice")
      .order("created_at", { ascending: false })
      .limit(1);
    expect(invoices).toHaveLength(1);
    const { data: lines } = await sb
      .from("document_line_items")
      .select("*")
      .eq("document_id", invoices![0].id);
    expect(lines).toHaveLength(1);
    expect(lines![0].item_name).toContain(qtNumber);
    expect(Number(lines![0].quantity)).toBe(1);
    expect(Number(lines![0].unit_price)).toBe(3000);
    expect(Number(lines![0].line_total)).toBe(3000);
    expect(lines![0].source_document_id).toBe(qt.id);
    expect(lines![0].source_line_item_id).toBeNull();
    const { data: updatedQt } = await sb
      .from("documents")
      .select("status")
      .eq("id", qt.id)
      .single();
    expect(updatedQt!.status).toBe("converted");
  });

  test("create + send invoice from deal page", async ({ page }) => {
    const { data: qt } = await (
      await api()
    )
      .from("documents")
      .select("id")
      .eq("doc_number", "QT-E2E-INV")
      .single();
    await page.goto(`/documents/new?type=invoice_from_quotation&quotationId=${qt!.id}`);
    await advanceWizard(page, 4);
    // The review modal confirms detail mode, then the form inserts the
    // invoice with status "sent" (create + send in one tap).
    await page.getByRole("button", { name: "ตรวจสอบและสร้างใบแจ้งหนี้" }).click();
    const dialog = page.getByRole("dialog", { name: "ยืนยันสร้างใบแจ้งหนี้" });
    await expect(dialog.getByRole("radio", { name: /รายละเอียดสินค้า/ })).toBeChecked();
    await dialog.getByRole("button", { name: "ยืนยันสร้างใบแจ้งหนี้" }).click();
    await page.waitForURL(/\/deals\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    await expect(page.getByText("รอวางบิล")).toBeVisible();
    // Sent invoice -> next action is billing note creation.
    await expect(page.getByRole("button", { name: /^ออกใบวางบิล/ })).toBeVisible();
  });

  test.afterAll(async () => {
    if (dealId) await deleteDealCascade(dealId).catch(() => undefined);
    for (const extraDealId of extraDealIds) {
      await deleteDealCascade(extraDealId).catch(() => undefined);
    }
  });
});

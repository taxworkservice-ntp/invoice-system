import { expect } from "@playwright/test";
import { test } from "@playwright/test";
import { createCustomer, createDeal, createDocument, createLineItems, deleteDealCascade, getUserId, today, uid } from "./helpers/data";
import { linePriceInput } from "./helpers/locators";

test.describe.serial("deal + quotation journey", () => {
  let customerId: string;
  let dealId: string;
  const name = `E2E Cust QT ${Date.now()}`;

  test("create deal with quotation draft via form", async ({ page }) => {
    const cust = await createCustomer(name);
    customerId = cust.id;

    await page.goto("/deals/new?type=quotation");
    await page.getByRole("button", { name: "เลือกลูกค้า" }).click();
    await page.getByPlaceholder("ค้นหาชื่อ รหัส หรือเลขผู้เสียภาษี").fill(name);
    await page.getByText(name).first().click();

    // Accordion wizard: customer → date → lines.
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await page.getByRole("button", { name: "วันนี้", exact: true }).click();
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();

    // Add a line item: the name and the price live in the shared line
    // editor (components/documents/LineItemEditorModal.tsx).
    await page.getByRole("button", { name: "เพิ่มสินค้าหรือบริการ" }).click();
    const editor = page.locator("div.fixed.inset-0").filter({
      has: page.getByRole("heading", { name: "เพิ่มรายการ" }),
    });
    await expect(editor).toBeVisible();
    await editor.getByPlaceholder(/พิมพ์ชื่อสินค้าหรือบริการ/).fill("E2E Service Item");
    await editor.getByLabel(/ราคา\/หน่วย/).fill("150");
    await editor.getByRole("button", { name: "บันทึก", exact: true }).click();
    await expect(editor).toBeHidden();

    // Lines → additional → review, then save from the sticky footer.
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();

    // Confirm modal "ยืนยันการบันทึก" appears first; save inside it.
    // Scope to the sticky action bar so the step header button never matches.
    await page
      .locator(".sticky-action")
      .getByRole("button", { name: "ตรวจสอบและบันทึก", exact: true })
      .click();
    const confirmModal = page.locator("div.fixed.inset-0").filter({
      has: page.getByRole("heading", { name: "ยืนยันการบันทึก" }),
    });
    await confirmModal.getByRole("button", { name: "บันทึก", exact: true }).click();

    // Deal URLs are UUIDs — /deals/new must NOT match.
    await page.waitForURL(
      /\/deals\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    dealId = page.url().split("/deals/")[1].split(/[?#]/)[0];

    // Draft stage on the deal page: pill "ร่าง" + send action available.
    // ("รอส่งใบเสนอราคา" is the home-pipeline hint, never shown on /deals/{id}.)
    await expect(page.getByText("ร่าง", { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: "ส่งใบเสนอราคาให้ลูกค้า" }),
    ).toBeVisible();
  });

  test("send quotation from deal page", async ({ page }) => {
    await page.goto(`/deals/${dealId}`);
    await page.getByRole("button", { name: "ส่งใบเสนอราคาให้ลูกค้า" }).click();
    await expect(page.getByText("รอลูกค้าตอบ")).toBeVisible();
  });

  test("แก้ไขฉบับร่าง reopens edit form prefilled and saves in place", async ({ page }) => {
    // Reset: recreate a fresh draft deal for this test.
    const cust = await createCustomer(name);
    const freshDeal = await createDeal(cust.id, `E2E QT Edit ${Date.now()}`);
    const doc = await createDocument({
      id: uid(),
      user_id: await getUserId(),
      deal_id: freshDeal.id,
      customer_id: cust.id,
      doc_type: "quotation",
      status: "draft",
      issue_date: today(),
      total_amount: 150,
      subtotal: 150,
    });
    await createLineItems([
      {
        id: uid(),
        document_id: doc.id,
        user_id: await getUserId(),
        item_name: "E2E Edit Item",
        item_type: "service",
        unit: "ชิ้น",
        unit_price: 150,
        quantity: 1,
        line_total: 150,
        sort_order: 0,
      },
    ]);

    await page.goto(`/deals/${freshDeal.id}`);
    await page.getByRole("button", { name: "แก้ไขฉบับร่าง" }).click();

    // Edit form opens prefilled (title + item name present).
    await expect(page.getByText("แก้ไขร่างใบเสนอราคา").first()).toBeVisible();
    // Accordion wizard: customer → date (both valid from the draft) → lines.
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await expect(page.getByText("E2E Edit Item").first()).toBeVisible();
    // The price is edited in the shared line editor.
    await page.getByRole("button", { name: "แก้ไขรายการนี้" }).click();
    const editor = page.locator("div.fixed.inset-0").filter({
      has: page.getByRole("heading", { name: "แก้ไขรายการ" }),
    });
    await expect(editor).toBeVisible();
    const priceInput = linePriceInput(page);
    await priceInput.fill("250");
    await editor.getByRole("button", { name: "บันทึก", exact: true }).click();
    await expect(editor).toBeHidden();

    // Lines → additional → review, then save the draft.
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await page.getByRole("button", { name: "ถัดไป", exact: true }).click();
    await page.getByRole("button", { name: "บันทึกร่าง", exact: true }).click();
    const confirmModal = page.locator("div.fixed.inset-0").filter({
      has: page.getByRole("heading", { name: "ยืนยันการบันทึก" }),
    });
    await confirmModal.getByRole("button", { name: "บันทึก", exact: true }).click();

    // Back on the deal page, still draft, amount updated in place.
    await page.waitForURL(new RegExp(`/deals/${freshDeal.id}`));
    await expect(page.getByText("ร่าง", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/฿?250(?:\.00)?/).first()).toBeVisible();
    await deleteDealCascade(freshDeal.id);
  });

  test.afterAll(async () => {
    if (dealId) await deleteDealCascade(dealId).catch(() => undefined);
  });
});

// silence unused imports in helpers for this spec
void expect; void createDocument; void createLineItems; void today; void uid;

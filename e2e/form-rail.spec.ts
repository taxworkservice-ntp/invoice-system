import { expect, test } from "@playwright/test";

/**
 * Non-delivery-note deal-form modes keep the guide rail (same steps and
 * states on quotation, invoice and utility bill). Delivery notes moved to
 * the calmer 4-step wizard — its own compact header replaces the rail and
 * the mobile strip.
 */
test.describe("deal form — guide rail on every mode", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  const expected: { type: string; steps: string[] }[] = [
    {
      type: "quotation",
      steps: ["ลูกค้า", "วันที่", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
    },
    {
      type: "invoice",
      steps: ["ลูกค้า", "วันที่", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
    },
    {
      type: "utility_bill",
      steps: ["ลูกค้า", "รอบบิล", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
    },
  ];

  for (const { type, steps } of expected) {
    test(`${type}: rail lists its own steps and scrolls`, async ({ page }) => {
      await page.goto(`/deals/new?type=${type}`);

      const rail = page.getByRole("navigation", { name: "ขั้นตอน" });
      await expect(rail).toBeVisible();
      for (const label of steps) {
        await expect(rail.getByRole("button", { name: new RegExp(label) })).toBeVisible();
      }

      // Clicking the last step still takes the officer to that section.
      await page.evaluate(() => window.scrollTo(0, 0));
      await rail.getByRole("button", { name: new RegExp(steps[steps.length - 1]) }).click();
      await expect
        .poll(async () => page.evaluate(() => window.scrollY), { timeout: 5000 })
        .toBeGreaterThan(0);
    });
  }

  test("delivery_note: compact wizard header replaces the rail", async ({ page }) => {
    await page.goto("/deals/new?type=delivery_note");

    await expect(page.getByText("ขั้นที่ 1 จาก 4 · ลูกค้าและวันที่ส่ง")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "ขั้นตอนใบส่งของ" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "ถัดไป" })).toBeVisible();
  });

  test("mobile shows the strip instead of the rail", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/deals/new?type=quotation");
    await expect(page.locator('[aria-label="ความคืบหน้า"]')).toBeVisible();
    await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
  });
});

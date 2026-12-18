import { expect, test } from "@playwright/test";

/**
 * Deal-form wizard layout across its modes.
 *
 * Non-delivery-note modes (quotation, invoice, utility bill) use the same
 * compact header + one-page accordion as the migrated document forms: no guide
 * rail, no mobile progress strip, and validated forward navigation. Delivery
 * notes keep their standalone four-step wizard.
 */
test.describe("deal form — accordion wizard on every mode", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  const expected: {
    type: string;
    steps: string[];
    progressLabel: string;
  }[] = [
    {
      type: "quotation",
      steps: ["ลูกค้า", "วันที่ออกเอกสาร", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
      progressLabel: "ขั้นตอนใบเสนอราคา",
    },
    {
      type: "invoice",
      steps: ["ลูกค้า", "วันที่ออกเอกสาร", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
      progressLabel: "ขั้นตอนใบแจ้งหนี้",
    },
    {
      type: "utility_bill",
      steps: ["ลูกค้า", "รอบบิล", "รายการ", "รายละเอียดเพิ่มเติม", "ตรวจสอบและบันทึก"],
      progressLabel: "ขั้นตอนออกบิลประจำรอบ",
    },
  ];

  for (const { type, steps, progressLabel } of expected) {
    test(`${type}: compact header + five accordion steps, no rail`, async ({ page }) => {
      await page.goto(`/deals/new?type=${type}`);

      await expect(
        page.getByText(`ขั้นที่ 1 จาก 5 · ${steps[0]}`, { exact: true }),
      ).toBeVisible();
      const progress = page.getByRole("progressbar", { name: progressLabel });
      await expect(progress).toBeVisible();
      await expect(progress).toHaveAttribute("aria-valuemax", "5");
      await expect(progress).toHaveAttribute("aria-valuenow", "1");
      await expect(progress).toHaveAttribute("aria-valuetext", steps[0]);

      // The old desktop rail and mobile strip are gone for non-DN forms.
      await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
      await expect(page.locator('[aria-label="ความคืบหน้า"]')).toHaveCount(0);

      for (const [index, label] of steps.entries()) {
        await expect(
          page.getByRole("button", {
            name: new RegExp(`^ขั้นตอนที่ ${index + 1}: ${label}`),
          }),
        ).toBeVisible();
      }

      // The step-5 header's accessible name is distinct from the final save
      // button label so the two can never collide.
      await expect(
        page.getByRole("button", { name: "ตรวจสอบและบันทึก", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^ขั้นตอนที่ 5: ตรวจสอบและบันทึก/ }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "ถัดไป", exact: true })).toBeVisible();
    });

    test(`${type}: a future step validates earlier steps and stays on the failing step`, async ({
      page,
    }) => {
      await page.goto(`/deals/new?type=${type}`);

      const lastStep = page.getByRole("button", {
        name: new RegExp(`^ขั้นตอนที่ 5: ${steps[steps.length - 1]}`),
      });
      await lastStep.click();

      const alert = page.locator("#deal-step-error");
      await expect(alert).toBeVisible();
      await expect(alert).toHaveAttribute("role", "alert");
      await expect(alert).toContainText("กรุณาเลือกลูกค้า");
      await expect(alert).toBeFocused();
      await expect(
        page.getByText(`ขั้นที่ 1 จาก 5 · ${steps[0]}`, { exact: true }),
      ).toBeVisible();
    });
  }

  test("delivery_note: compact wizard header replaces the rail", async ({ page }) => {
    await page.goto("/deals/new?type=delivery_note");

    await expect(page.getByText("ขั้นที่ 1 จาก 4 · ลูกค้าและวันที่ส่ง")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "ขั้นตอนใบส่งของ" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "ถัดไป" })).toBeVisible();
  });

  test("mobile shows the accordion without the old strip or horizontal overflow", async ({
    page,
  }) => {
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/deals/new?type=quotation");
      await expect(
        page.getByText("ขั้นที่ 1 จาก 5 · ลูกค้า", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "ขั้นตอนใบเสนอราคา" })).toBeVisible();
      await expect(page.locator('[aria-label="ความคืบหน้า"]')).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^ขั้นตอนที่ 5: ตรวจสอบและบันทึก/ }),
      ).toBeVisible();
      await expect(page.getByRole("region", { name: "ลูกค้า" })).toBeVisible();
      await expect(page.getByRole("button", { name: "ถัดไป", exact: true })).toBeVisible();
      const pageOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(pageOverflow, `${width}px page has no horizontal overflow`).toBeLessThanOrEqual(0);
    }
  });
});

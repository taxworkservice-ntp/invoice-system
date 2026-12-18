import { expect, test } from "@playwright/test";

/**
 * Form width regression.
 *
 * Every deal form — including the non-DN accordion wizard modes — is a
 * single-column layout with the shell owning width. The content must fill the
 * page (not collapse to a narrow column) and no guide rail may come back.
 */
const MODES = ["quotation", "invoice", "utility_bill", "delivery_note"];

test.describe("deal form — desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const type of MODES) {
    test(`${type}: content column fills the page`, async ({ page }) => {
      await page.goto(`/deals/new?type=${type}`);

      const card = page.locator("#deal-customer");
      await expect(card).toBeVisible();

      const box = await card.boundingBox();
      const viewport = page.viewportSize();
      expect(box).not.toBeNull();
      expect(viewport).not.toBeNull();

      // Well beyond the collapsed width (~570px became ~40% of 1440).
      const ratio = (box!.width + box!.x) / viewport!.width;
      expect(ratio, `${type} form spans the page`).toBeGreaterThan(0.7);

      await expect(page.getByRole("navigation", { name: "ขั้นตอน" })).toHaveCount(0);
      await expect(page.getByRole("progressbar")).toBeVisible();
    });
  }
});

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`GOS payment directory connects both views at ${width}px`, async ({ page, context }, testInfo) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/e2e/acquisition-management?view=payments");
    const directory = page.getByTestId("gos-payment-directory");
    await expect(directory.getByText("已到期", { exact: false })).toBeVisible();
    await expect(directory.getByRole("button", { name: "複製付款連結" })).toHaveCount(1);
    await directory.getByRole("button", { name: "複製付款連結" }).click();
    const sharedUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(sharedUrl).toBe("https://example.test/kpay/strawberry-3");
    await expect(directory.getByRole("button", { name: "複製付款連結" })).toBeVisible();
    await testInfo.attach("按療程優惠", { body: await directory.screenshot({ animations: "disabled" }), contentType: "image/png" });

    const partnerView = directory.getByRole("button", { name: "按合作人" });
    await partnerView.focus();
    await page.keyboard.press("Enter");
    await expect(partnerView).toHaveAttribute("aria-pressed", "true");
    await expect(directory.getByRole("heading", { name: "KOL · Chloe（示範）" })).toBeVisible();
    await expect(directory.getByText("付款分頁未有對應連結")).toBeVisible();
    await directory.getByRole("button", { name: "複製付款連結" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sharedUrl);
    await expect(directory.getByRole("button", { name: "複製付款連結" })).toBeVisible();
    await testInfo.attach("按合作人", { body: await directory.screenshot({ animations: "disabled" }), contentType: "image/png" });

    const search = directory.getByRole("searchbox", { name: "搜尋 KOL、KOC 或優惠" });
    await search.fill("不存在");
    await expect(directory.getByRole("status")).toHaveText("搵唔到符合搜尋嘅合作人或優惠。");
    await search.fill("chloe");
    await expect(directory.getByRole("heading", { name: "KOL · Chloe（示範）" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const audit = await new AxeBuilder({ page }).include('[data-testid="gos-payment-directory"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(audit.violations).toEqual([]);
  });
}

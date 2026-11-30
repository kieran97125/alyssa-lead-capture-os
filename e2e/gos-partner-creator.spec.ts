import { expect, test } from "@playwright/test";
import { fixtureIds } from "../src/app/e2e/acquisition-management/fixtureData";

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`partner offer retains the right treatment, resizes its banner and submits the draft at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/e2e/acquisition-management?view=partner");
    const submit = page.getByRole("button", { name: "生成專屬登記頁草稿" });
    await expect(submit).toBeDisabled();
    const treatment = page.locator('select[name="treatmentId"]');
    const source = page.locator('select[name="templatePageId"]');
    await expect(source).toHaveValue("official");
    await page.locator(`input[value="${fixtureIds.faceOffer}"]`).check();
    await treatment.selectOption(fixtureIds.body);
    await expect(page.locator('input[name="packageIds"]:checked')).toHaveCount(0);
    await expect(source).toHaveValue("");
    await treatment.selectOption(fixtureIds.face);
    await page.locator('select[name="kind"]').selectOption("koc");
    await page.locator('input[name="displayName"]').fill("測試合作人");
    await page.locator(`input[value="${fixtureIds.faceOffer}"]`).check();
    await page.locator('input[type=file]').setInputFiles("public/report-assets/brands/gos-beauty.png");
    await expect(page.getByAltText("專屬 Banner 預覽")).toBeVisible();
    await expect(submit).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await submit.focus();
    await page.keyboard.press("Enter");
    const output = page.getByTestId("acquisition-submitted");
    await expect(output).toBeVisible();
    const saved = JSON.parse((await output.textContent())!);
    expect(saved).toMatchObject({ kind: "koc", offers: [fixtureIds.faceOffer], treatment: fixtureIds.face, template: "official", banner: { type: "image/webp" } });
    expect(saved.banner.size).toBeGreaterThan(0);
    expect(saved.banner.size).toBeLessThanOrEqual(700_000);
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`GOS-only Affiliate navigation and header at ${viewport.width}px`, async ({page}) => {
    await page.setViewportSize(viewport);
    for (const purpose of ["gos", "other", "owner", "legacy-admin"]) {
      const permitted = purpose === "gos" || purpose === "owner";
      await page.goto("/e2e/acquisition-management?view=affiliate-nav&purpose=" + purpose);
      const headerEntry = page.locator("header").getByRole("link", {name:"GOS Affiliate Management", exact:true});
      await expect(headerEntry).toHaveCount(permitted ? 1 : 0);
      if (permitted) {
        await expect(headerEntry).toBeVisible();
        await expect(headerEntry).toHaveAttribute("href","/campaigns/partners");
      }
      if (viewport.width < 768) await page.getByRole("button",{name:"開啟主選單",exact:true}).click();
      const nav = page.getByRole("navigation", {name:"主要功能"});
      const entry = nav.getByRole("link",{name:"GOS Affiliate Management",exact:true});
      await expect(entry).toHaveCount(permitted ? 1 : 0);
      if (permitted) await expect(entry).toHaveAttribute("href","/campaigns/partners");
      await expect(nav.getByRole("link",{name:"表格及廣告頁",exact:true})).toBeVisible();
    }
  });
}

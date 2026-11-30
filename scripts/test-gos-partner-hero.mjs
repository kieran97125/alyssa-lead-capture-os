import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

// Use the exact production Storybook build without a network listener or a live registration.
const staticRoot = resolve("storybook-static");
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
  ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };
try {
  for (const [name, width, height] of [["mobile", 390, 844], ["desktop", 1440, 1000]]) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-HK", reducedMotion: "reduce" });
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      const file = resolve(staticRoot, "." + decodeURIComponent(url.pathname));
      if (url.hostname !== "story.localhost" || !file.startsWith(staticRoot + sep)) return route.abort();
      try { await route.fulfill({ body: await readFile(file), contentType: mime[extname(file)] || "application/octet-stream" }); }
      catch { await route.fulfill({ status: 404 }); }
    });
    const page = await context.newPage();
    await page.goto("http://story.localhost/iframe.html?id=acquisition-gos-partner-registration--registration&viewMode=story");
    const hero = page.locator("header#hero");
    await hero.waitFor();
    await hero.locator("img").evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
    assert.equal(await hero.getByRole("heading", { level: 1 }).textContent(), "療程體驗預約");
    assert.equal(await hero.getByRole("img", { name: "GOS Beauty" }).count(), 1);
    const banner = hero.locator("picture img");
    assert.ok(await banner.isVisible());
    assert.ok(await banner.evaluate(el => el.currentSrc.endsWith("/gos-beauty/studio.webp")));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const cta = hero.getByRole("link", { name: "立即登記預約" });
    await cta.focus();
    await page.keyboard.press("Enter");
    assert.ok(page.url().endsWith("#lead-form"));
    const result = await new AxeBuilder({ page }).include("#hero").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    assert.deepEqual(result.violations.map(v => v.id), []);
    if (process.env.GOS_PARTNER_VISUAL_DIR) {
      await mkdir(process.env.GOS_PARTNER_VISUAL_DIR, { recursive: true });
      await hero.screenshot({ path: resolve(process.env.GOS_PARTNER_VISUAL_DIR, name + ".png"), animations: "disabled" });
    }
    console.log(name + ": branded hero, responsive banner, keyboard registration, no overflow and no scoped WCAG A/AA violations.");
    await context.close();
  }
} finally {
  await browser.close();
}

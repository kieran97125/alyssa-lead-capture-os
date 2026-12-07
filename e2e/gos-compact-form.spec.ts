import { expect, test, type Page } from "@playwright/test";
import { buildSubmittedSuccessRedirectUrl } from "../src/lib/data/brandDefaults";

const formToken = "gos-compact-form-test";
const formId = "gos-form-id";
const treatmentId = "gos-treatment-id";
const packageId = "gos-package-id";
const branchId = "gos-branch-id";
const gosThankYouUrl = "https://www.gosbeauty.com/thank-you";

function futureBookingDate(offsetDays: number) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function selectFirstAvailableBookingDateFromOpenDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "選擇預約日期" });
  await expect(dialog).toBeVisible();

  const dayButton = dialog
    .locator('[data-day] button:not([disabled]):visible')
    .first();
  await expect(dayButton).toBeVisible();

  const bookingDate = await dayButton.evaluate((button) =>
    button.closest("[data-day]")?.getAttribute("data-day") ?? ""
  );
  expect(bookingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

  await dayButton.click();
  return bookingDate;
}

function publicFormConfig() {
  return {
    ok: true,
    form: {
      id: formId,
      public_form_token: formToken,
      default_treatment_id: treatmentId,
      default_package_id: packageId,
      default_branch_id: branchId,
      allowed_domains: ["http://127.0.0.1:3000"],
      conversion_mode: "form_submit_pixel",
    },
    brand: {
      id: "gos-brand-id",
      name: "GOS Beauty",
      slug: "gos-beauty",
    },
    treatments: [
      {
        id: treatmentId,
        name: "女士全身柔滑脫毛護理",
        description: "GOS Beauty 新客限定護理",
      },
    ],
    packages: [
      {
        id: packageId,
        treatment_id: treatmentId,
        name: "新客體驗優惠",
        promo_price: 688,
        payment_required: false,
      },
    ],
    branches: [
      {
        id: branchId,
        name: "荔枝角店",
        is_default: true,
      },
    ],
  };
}

function customerChoiceConfig() {
  const packages = [
    ["two-year-s", "兩年激脫計劃", "SMALL", 980],
    ["two-year-m", "兩年激脫計劃", "MEDIUM", 1390],
    ["two-year-l", "兩年激脫計劃", "LARGE", 1880],
    ["two-year-xl", "兩年激脫計劃", "X-LARGE", 2380],
    ["permanent-s", "永久脫毛", "SMALL", 1980],
    ["permanent-m", "永久脫毛", "MEDIUM", 2780],
    ["permanent-l", "永久脫毛", "LARGE", 3680],
    ["permanent-xl", "永久脫毛", "X-LARGE", 4680],
  ].map(([id, groupName, name, price], index) => ({
    id,
    treatment_id: treatmentId,
    group_name: groupName,
    name,
    promo_price: price,
    payment_required: false,
    display_order: index,
  }));

  return {
    ...publicFormConfig(),
    form: {
      ...publicFormConfig().form,
      default_package_id: "two-year-m",
      package_selection_mode: "customer_choice",
    },
    packages,
  };
}

function pixelConfiguredForm() {
  return {
    ...publicFormConfig(),
    brand: {
      ...publicFormConfig().brand,
      meta_pixel_id: "123456789012345",
    },
  };
}

function redirectConfiguredForm(treatment = "strawberry-hydrating", value = 228) {
  const config = publicFormConfig();

  return {
    ...config,
    form: {
      ...config.form,
      conversion_mode: "thank_you_redirect",
      success_redirect_url: `${gosThankYouUrl}?submitted=1&treatment=${treatment}&value=${value}`,
    },
    treatments: [{ ...config.treatments[0], slug: treatment }],
    packages: [{ ...config.packages[0], promo_price: value, payment_required: true }],
  };
}

test("submitted redirect replaces the default value with the selected package value", () => {
  const redirect = buildSubmittedSuccessRedirectUrl({
    successRedirectUrl: `${gosThankYouUrl}?submitted=1&treatment=laser-hair-removal&value=1390`,
    leadId: "gos-selected-package-lead",
    eventId: "gos-selected-package-event",
    formId,
    value: 4680,
  });

  expect(redirect).not.toBeNull();
  const url = new URL(redirect || gosThankYouUrl);
  expect(url.searchParams.get("value")).toBe("4680");
  expect(url.searchParams.get("lead_id")).toBe("gos-selected-package-lead");
  expect(url.searchParams.get("event_id")).toBe("gos-selected-package-event");
  expect(url.searchParams.get("form_id")).toBe(formId);
});

test("GOS compact form shows the configured item and submits the short booking flow", async ({
  page,
}) => {
  let submittedPayload: Record<string, unknown> | null = null;
  let bookingDate = "";

  await page.route(`**/api/public/forms/${formToken}`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(publicFormConfig()),
    });
  });
  await page.route("**/api/public/events", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("**/api/public/leads", async (route) => {
    submittedPayload = route.request().postDataJSON() as Record<
      string,
      unknown
    >;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        lead_id: "gos-test-lead",
        event_id: "gos-test-event",
        form_id: formId,
        conversion_mode: "form_submit_pixel",
        value: 688,
        currency: "HKD",
      }),
    });
  });

  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(
    `/embed/${formToken}?brand=gos-beauty&form_id=${formId}`,
    { waitUntil: "domcontentloaded" }
  );

  const formRoot = page.locator("[data-launchhub-form-root]");
  await expect(formRoot).toHaveAttribute("data-public-form-layout", "compact");
  await expect(
    page.getByRole("heading", { name: "輕鬆預約你的護理" })
  ).toBeVisible();
  await expect(page.getByLabel("預約項目")).toContainText(
    "女士全身柔滑脫毛護理"
  );
  await expect(page.getByLabel("預約項目")).toContainText("新客體驗優惠");
  await expect(page.getByLabel("預約項目")).toContainText("HK$688");
  await expect(page.getByLabel("姓名")).toBeVisible();
  await expect(page.getByLabel("聯絡電話")).toBeVisible();
  await expect(page.getByLabel("預約日期")).toBeVisible();
  await expect(page.getByLabel("預約時間")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(20);
  await expect(page.getByRole("radio", { name: "11:00" })).toBeDisabled();
  await expect(page.getByRole("radio", { name: "12:00" })).toBeVisible();
  await expect(page.getByLabel("電郵地址（必填）")).toHaveAttribute("required", "");
  await expect(page.getByLabel("療程")).toHaveCount(0);
  await expect(page.getByLabel("套餐")).toHaveCount(0);
  await expect(page.getByLabel("分店")).toHaveCount(0);

  const nameBox = await page.getByLabel("姓名").boundingBox();
  const phoneBox = await page.getByLabel("聯絡電話").boundingBox();
  expect(nameBox).not.toBeNull();
  expect(phoneBox).not.toBeNull();
  expect(Math.abs((nameBox?.y ?? 0) - (phoneBox?.y ?? 0))).toBeLessThan(4);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth
    )
  ).toBe(true);

  await page.getByLabel("姓名").fill("GOS Test");
  await page.getByLabel("聯絡電話").fill("91234567");
  await page.getByLabel("預約日期").click();
  await expect(
    page.getByRole("dialog", { name: "選擇預約日期" })
  ).toBeVisible();
  bookingDate = await selectFirstAvailableBookingDateFromOpenDialog(page);
  await expect(
    page.getByRole("dialog", { name: "選擇預約日期" })
  ).toHaveCount(0);
  await page.getByRole("radio", { name: "16:00" }).click();
  await page
    .getByRole("checkbox", { name: "我已閱讀並同意相關條款。" })
    .check();
  const submit = page.getByRole("button", { name: "提交預約 →" });
  const email = page.getByLabel("電郵地址（必填）");
  await submit.click();
  await expect(email).toBeFocused();
  expect(await email.evaluate(input => (input as HTMLInputElement).validity.valueMissing)).toBe(true);
  await email.fill("invalid-address");
  await submit.click();
  expect(await email.evaluate(input => (input as HTMLInputElement).validity.typeMismatch)).toBe(true);
  expect(submittedPayload).toBeNull();
  await email.fill("gos-fixture@example.test");
  await submit.click();

  await expect(
    page.getByRole("heading", { name: "已收到你的預約" })
  ).toBeVisible();
  expect(submittedPayload).toMatchObject({
    form_token: formToken,
    form_id: formId,
    customer_name: "GOS Test",
    phone: "91234567",
    email: "gos-fixture@example.test",
    appointment_date: bookingDate,
    appointment_time: "16:00",
    treatment_id: treatmentId,
    package_id: packageId,
    branch_id: branchId,
    legalConsentAccepted: true,
  });
});

test("GOS early slots follow the selected day and clear an invalidated choice", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00+08:00"));
  await page.route(`**/api/public/forms/${formToken}`, route =>
    route.fulfill({ json: publicFormConfig() })
  );
  await page.route("**/api/public/events", route => route.fulfill({ json: { ok: true } }));
  await page.goto(`/embed/${formToken}?brand=gos-beauty&form_id=${formId}`);
  const hours = page.getByRole("radiogroup", { name: "預約時間" });
  const eleven = hours.getByRole("radio", { name: "11:00", exact: true });
  const halfPast = hours.getByRole("radio", { name: "11:30", exact: true });
  await expect(hours).toHaveAccessibleDescription(/星期六、日及香港公眾假期可選 11:00 或 11:30/);
  await expect(eleven).toBeDisabled();
  for (const day of ["05", "06", "25"]) {
    await page.getByRole("button", { name: "預約日期" }).click();
    await page.locator(`[data-day="2026-12-${day}"] button`).click();
    await expect(halfPast).toBeEnabled();
    await eleven.click();
    await expect(eleven).toBeChecked();
    await expect(hours.getByRole("radio", { name: "18:30" })).toBeEnabled();
    await expect(hours.getByRole("radio", { name: "19:00" })).toHaveCount(0);
  }
  await page.getByRole("button", { name: "預約日期" }).click();
  await page.locator('[data-day="2026-12-07"] button').click();
  await expect(eleven).toBeDisabled();
  await expect(eleven).not.toBeChecked();
  await expect(halfPast).toBeDisabled();
  await expect(hours.getByRole("radio", { name: "12:00" })).toBeEnabled();
  await expect(hours.getByRole("radio", { name: "20:30" })).toBeEnabled();
});

test("GOS compact form stacks contact fields on mobile without overflow", async ({
  page,
}) => {
  await page.route(`**/api/public/forms/${formToken}`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(publicFormConfig()),
    });
  });
  await page.route("**/api/public/events", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `/embed/${formToken}?brand=gos-beauty&form_id=${formId}`,
    { waitUntil: "domcontentloaded" }
  );

  await expect(page.getByLabel("姓名")).toBeVisible();
  const mobileLayout = await page.evaluate(() => {
    const name = document.querySelector<HTMLInputElement>(
      'input[autocomplete="name"]'
    );
    const phone = document.querySelector<HTMLInputElement>(
      'input[autocomplete="tel"]'
    );

    return {
      stacked:
        Boolean(name && phone) &&
        Math.abs(
          (name?.getBoundingClientRect().left ?? 0) -
            (phone?.getBoundingClientRect().left ?? 0)
        ) < 4 &&
        (phone?.getBoundingClientRect().top ?? 0) >
          (name?.getBoundingClientRect().bottom ?? 0),
      noOverflow:
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    };
  });

  expect(mobileLayout.stacked).toBe(true);
  expect(mobileLayout.noOverflow).toBe(true);

  // The host website can give a phone form a narrower iframe than the screen.
  for (const width of [245, 264, 301, 390, 708]) {
    await page.setViewportSize({ width, height: 825 });
    await page.getByRole("button", { name: "預約日期", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "選擇預約日期" });
    const grid = dialog.getByRole("grid");
    await expect(grid).toBeVisible();
    const dialogBox = (await dialog.boundingBox())!;
    const gridBox = (await grid.boundingBox())!;
    expect(gridBox.x).toBeGreaterThanOrEqual(dialogBox.x);
    expect(gridBox.x + gridBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1);
    const sunday = grid.locator(
      "tr td:last-child:not([data-selected]):not([aria-selected=true]) button:enabled"
    ).first();
    await sunday.click();
    await expect(dialog).toBeHidden();
  }
});

test("GOS compact form lets customers choose one of eight configured pricing items", async ({
  page,
}) => {
  let submittedPayload: Record<string, unknown> | null = null;
  let bookingDate = "";
  const customerChoiceBase = customerChoiceConfig();
  const customerChoiceRedirectConfig = {
    ...customerChoiceBase,
    form: {
      ...customerChoiceBase.form,
      conversion_mode: "thank_you_redirect",
      success_redirect_url: `${gosThankYouUrl}?submitted=1&treatment=laser-hair-removal&value=1390`,
    },
  };

  await page.route(`**/api/public/forms/${formToken}`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(customerChoiceRedirectConfig),
    });
  });
  await page.route("**/api/public/events", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("**/api/public/leads", async (route) => {
    submittedPayload = route.request().postDataJSON() as Record<
      string,
      unknown
    >;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        lead_id: "gos-choice-lead",
        event_id: "gos-choice-event",
        form_id: formId,
        conversion_mode: "thank_you_redirect",
        success_redirect_url: `${gosThankYouUrl}?submitted=1&treatment=laser-hair-removal&value=1390`,
        value: 4680,
        currency: "HKD",
      }),
    });
  });
  await page.route(`${gosThankYouUrl}**`, async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GOS Thank You</title><h1>GOS Thank You</h1>",
    });
  });

  await page.goto(
    `/embed/${formToken}?brand=gos-beauty&form_id=${formId}`,
    { waitUntil: "domcontentloaded" }
  );

  const itemSelect = page.getByLabel("選擇預約項目");
  const itemSummary = page.getByRole("region", { name: "預約項目" });
  await expect(itemSelect).toBeVisible();
  await expect(itemSelect.locator("option")).toHaveCount(8);
  await expect(itemSelect.locator("optgroup")).toHaveCount(2);
  await expect(itemSummary).toContainText("MEDIUM");
  await expect(itemSummary).toContainText("HK$1390");

  await itemSelect.selectOption("permanent-xl");
  await expect(itemSummary).toContainText("X-LARGE");
  await expect(itemSummary).toContainText("HK$4680");

  await page.getByLabel("姓名").fill("GOS Choice");
  await page.getByLabel("聯絡電話").fill("98765432");
  await page.getByLabel("電郵地址（必填）").fill("gos-fixture@example.test");
  await page.getByLabel("預約日期").click();
  bookingDate = await selectFirstAvailableBookingDateFromOpenDialog(page);
  await page.getByRole("radio", { name: "18:00" }).click();
  await page
    .getByRole("checkbox", { name: "我已閱讀並同意相關條款。" })
    .check();
  await page.getByRole("button", { name: "提交預約 →" }).click();

  await expect(page).toHaveURL(/^https:\/\/www\.gosbeauty\.com\/thank-you\?/);
  await expect(page.getByRole("heading", { name: "GOS Thank You" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("value")).toBe("4680");
  expect(submittedPayload).toMatchObject({
    treatment_id: treatmentId,
    package_id: "permanent-xl",
  });
});

test("GOS form uses the brand Pixel from LaunchHub after a successful lead", async ({
  page,
}) => {
  let bookingDate = "";
  await page.route(`**/api/public/forms/${formToken}`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(pixelConfiguredForm()),
    });
  });
  await page.route("**/api/public/events", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("**/api/public/leads", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        lead_id: "gos-pixel-lead",
        event_id: "gos-pixel-event",
        form_id: formId,
        conversion_mode: "form_submit_pixel",
        value: 688,
        currency: "HKD",
      }),
    });
  });

  await page.goto(
    `/embed/${formToken}?brand=gos-beauty&form_id=${formId}`,
    { waitUntil: "domcontentloaded" }
  );
  await page.getByLabel("姓名").fill("GOS Pixel");
  await page.getByLabel("聯絡電話").fill("92345678");
  await page.getByLabel("電郵地址（必填）").fill("gos-fixture@example.test");
  await page.getByLabel("預約日期").click();
  bookingDate = await selectFirstAvailableBookingDateFromOpenDialog(page);
  await page.getByRole("radio", { name: "16:00" }).click();
  await page
    .getByRole("checkbox", { name: "我已閱讀並同意相關條款。" })
    .check();
  await page.getByRole("button", { name: "提交預約 →" }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __launchhubMetaPixelLastBeaconUrl?: string | null;
            }
          ).__launchhubMetaPixelLastBeaconUrl || ""
      )
    )
    .toContain("id=123456789012345");
  const pixelRequestUrl = await page.evaluate(
    () =>
      (
        window as typeof window & {
          __launchhubMetaPixelLastBeaconUrl?: string | null;
        }
      ).__launchhubMetaPixelLastBeaconUrl || ""
  );
  const pixelUrl = new URL(pixelRequestUrl);
  expect(pixelUrl.searchParams.get("ev")).toBe("CompleteRegistration");
  expect(pixelUrl.searchParams.get("cd[value]")).toBe("688");
  expect(pixelUrl.searchParams.get("cd[currency]")).toBe("HKD");
});

test("GOS online registration prepares for payment and uses the official thank-you page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const bookingDate = futureBookingDate(4);
  const officialFinalRedirect = `${gosThankYouUrl}?submitted=1&treatment=strawberry-hydrating&value=228&lead_id=gos-redirect-lead&event_id=gos-redirect-event&form_id=${formId}`;

  await page.route(`**/api/public/forms/${formToken}`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(redirectConfiguredForm()),
    });
  });
  await page.route("**/api/public/events", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("**/api/public/leads", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        lead_id: "gos-redirect-lead",
        event_id: "gos-redirect-event",
        form_id: formId,
        conversion_mode: "thank_you_redirect",
        value: 228,
        currency: "HKD",
        success_redirect_url: `${gosThankYouUrl}?submitted=1&treatment=strawberry-hydrating&value=228`,
        final_redirect_url: officialFinalRedirect,
      }),
    });
  });
  await page.route(`${gosThankYouUrl}**`, async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GOS Thank You</title><h1>GOS Thank You</h1>",
    });
  });

  // A Wix installation runs outside React. A static same-origin host keeps the
  // real loader test independent of the login page's asynchronous hydration.
  await page.route("**/e2e/gos-embed-host", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><title>Legacy GOS embed host</title></head><body>
        <div id="gos-redirect-test-target"></div>
        <script
          src="/embed/alyssa-form.js?redirect-test=legacy-install"
          data-form-token="${formToken}"
          data-brand="gos-beauty"
          data-form-id="${formId}"
          data-conversion-mode="thank_you_redirect"
          data-success-redirect-url="https://go.beautytrialhk.com/thank-you"
          data-target="#gos-redirect-test-target">
        </script>
      </body></html>`,
    });
  });
  await page.goto("/e2e/gos-embed-host", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveTitle("Legacy GOS embed host");

  const iframe = page.locator('iframe[title="Campaign registration form"]');
  await expect(iframe).toBeVisible({ timeout: 15_000 });
  expect(await iframe.getAttribute("src")).toContain(`/embed/${formToken}`);

  const form = page.frameLocator('iframe[title="Campaign registration form"]');
  await expect(form.getByLabel("姓名")).toBeVisible({ timeout: 15_000 });
  await expect(form.getByLabel("偏好時間")).toBeVisible();
  await expect(form.getByText("付款後，客服會與你確認時段。")).toBeVisible();
  await form.getByLabel("姓名").fill("GOS Redirect");
  await form.getByLabel("聯絡電話").fill("93456789");
  await form.getByLabel("電郵地址（必填）").fill("gos-fixture@example.test");
  await form.getByLabel("偏好日期").click();
  await expect(form.getByRole("dialog", { name: "選擇偏好日期" })).toBeVisible();
  await form.locator(`[data-day="${bookingDate}"] button`).first().click();
  await form.getByRole("radio", { name: "18:00" }).click();
  await form
    .getByRole("checkbox", { name: "我已閱讀並同意相關條款。" })
    .check();
  await form.getByRole("button", { name: "提交登記・下一步付款" }).click();

  await expect(page).toHaveURL(/^https:\/\/www\.gosbeauty\.com\/thank-you\?/);
  await expect(page.getByRole("heading", { name: "GOS Thank You" })).toBeVisible();

  const redirectUrl = new URL(page.url());
  expect(redirectUrl.searchParams.get("submitted")).toBe("1");
  expect(redirectUrl.searchParams.get("lead_id")).toBe("gos-redirect-lead");
  expect(redirectUrl.searchParams.get("form_id")).toBe(formId);
  expect(redirectUrl.searchParams.get("value")).toBe("228");
});

for (const [treatment, value] of [["wart-mole-removal", 198], ["laser-hair-removal", 1390]] as const) {
  test(`GOS ${treatment} HK$${value} permits registration without promising online payment`, async ({ page }) => {
    await page.route(`**/api/public/forms/${formToken}`, async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(redirectConfiguredForm(treatment, value)),
      });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/embed/${formToken}?brand=gos-beauty&form_id=${formId}`);
    await expect(page.getByLabel("預約日期")).toBeVisible();
    await expect(page.getByRole("button", { name: "提交預約 →" })).toBeVisible();
    await expect(page.getByRole("button", { name: "提交登記・下一步付款" })).toHaveCount(0);
  });
}

for (const cached of [false, true]) {
  test(`GOS enquiry submits without an appointment with ${cached ? "previously cached" : "current"} config`, async ({ page }) => {
    const config = publicFormConfig();
    const token = cached ? "gos-beauty-general-enquiry-test" : formToken;
    const form = { ...config.form, public_form_token: token };
    const enquiry = cached ? config.treatments[0] : { ...config.treatments[0], slug: "general-treatment-enquiry" };
    await page.route(`**/api/public/forms/${token}`, route =>
      route.fulfill({ json: { ...config, form, treatments: [enquiry] } })
    );
    await page.route("**/api/public/events", route => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/public/leads", route => route.fulfill({
      json: { ok: true, lead_id: "enquiry-test", form_id: formId, conversion_mode: "form_submit_pixel", value: 0 },
    }));
    await page.goto(`/embed/${token}?brand=gos-beauty&form_id=${formId}`);
    await expect(page.getByText("心水日期（選填）")).toBeVisible();
    await page.getByLabel("姓名").fill("Test Enquiry");
    await page.getByLabel("聯絡電話").fill("00001126");
    await page.getByLabel("電郵地址（必填）").fill("gos-fixture@example.test");
    await page.getByRole("checkbox").check();
    const submitted = page.waitForRequest(request =>
      request.url().endsWith("/api/public/leads") && request.method() === "POST"
    );
    await page.getByRole("button", { name: "提交療程查詢" }).click();
    expect((await submitted).postDataJSON()).toMatchObject({
      treatment_id: treatmentId, email: "gos-fixture@example.test", appointment_date: "", appointment_time: "",
    });
  });
}

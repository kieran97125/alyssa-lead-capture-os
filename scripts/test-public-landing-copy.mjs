import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(filename, mocks = {}) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(`../${filename}`, import.meta.url), "utf8"), {
    fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function("require", "module", "exports", code)(name => mocks[name] ?? require(name), loaded, loaded.exports);
  return loaded.exports;
}
const copyModule = load("src/lib/landingPages/publicCopy.ts");
const base = { brandName: "GOS Beauty", treatmentName: "合成測試療程", packageName: "測試優惠", branchName: "測試分店", currency: "HKD" };
assert.equal(copyModule.getPublicOfferCopy({ ...base, promoPrice: 588 }).formTitle, "登記 HK$588 優惠");
assert.equal(copyModule.getPublicOfferCopy({ ...base, promoPrice: null, originalPrice: 880 }).priceLabel, "HK$880");
for (const promoPrice of [0, -1, "invalid", Infinity]) {
  const copy = copyModule.getPublicOfferCopy({ ...base, promoPrice, originalPrice: 880 });
  assert.equal(copy.priceLabel, "預約查詢", "Explicit invalid/zero promo must never advertise original paid amount");
  assert.ok(!JSON.stringify(copy).includes("880"));
}
for (const originalPrice of [0, -1, "invalid", Infinity, null]) {
  assert.equal(copyModule.getPublicOfferCopy({ ...base, originalPrice }).priceLabel, "預約查詢");
}
assert.ok(!JSON.stringify(copyModule.getPublicOfferCopy(base)).includes("首次"), "Generic renderer cannot assume new-customer eligibility");

let requestHost = "public.example.test";
let config;
let page;
const formRenders = [];
const trackingRenders = [];
const mocks = {
  "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ host: requestHost, "x-forwarded-proto": "https" }) },
  "next/navigation": { redirect: url => { throw new Error("redirect:" + url); }, notFound: () => { throw new Error("not_found"); } },
  "@/components/alyssa/MetaPixelPageView": { MetaPixelPageView: () => { trackingRenders.push("pixel"); return React.createElement("span", { "data-tracking": "pixel" }); } },
  "@/components/alyssa/PublicLpAttributionCapture": { PublicLpAttributionCapture: () => { trackingRenders.push("attribution"); return React.createElement("span", { "data-tracking": "attribution" }); } },
  "@/components/alyssa/MotionReveal": { MotionReveal: ({ children }) => React.createElement("div", {}, children), MotionAnchor: ({ children, ...props }) => React.createElement("a", props, children) },
  "@/components/alyssa/PublicLeadForm": { PublicLeadForm: props => { formRenders.push(props); return React.createElement("form", { "data-brand": props.brandSlug, "data-preview": props.previewMode ? "true" : undefined }); } },
  "@/lib/brandThemes": { publicThemeStyle: () => ({}), resolvePublicBrandTheme: ({ brandSlug }) => ({ key: brandSlug }) },
  "@/lib/data/configuration": { getConfigurationData: async () => config },
  "@/lib/attribution/publicAttributionCookie": {
    PUBLIC_ATTRIBUTION_COOKIE_NAME: "synthetic", createPublicAttributionCookiePayload: () => null,
    normalizePublicAttributionFields: value => value, hasPublicAttributionTracking: () => false,
    publicAttributionParamKeys: [], decodePublicAttributionCookie: () => null,
  },
  "@/lib/data/landingPages": { getLandingPageContext: () => ({}), getResolvedLandingPageContentSections: () => [] },
  "@/lib/data/landingPageStore": { getCanonicalLandingPageSlug: value => value, getPublishedLandingPageBySlug: async () => page, isIneffableLandingPageSlug: () => false },
  "@/lib/legal/consent": { IMAGE_REFERENCE_FOOTER_NOTE: "", getBrandLegalProfile: value => value, getLegalFooterLinks: () => [], getLegalFooterText: value => value.brandName },
  "@/lib/metaPixel/configuration": { resolveBrandPixelId: () => "123456789" },
  "@/lib/landingPages/publicCopy": copyModule,
  "@/lib/acquisition/gosPartnerBrand": load("src/lib/acquisition/gosPartnerBrand.ts"),
  "@/lib/acquisition/partnerPromotion": load("src/lib/acquisition/partnerPromotion.ts"),
  "@/lib/acquisition/previewFormConfig": load("src/lib/acquisition/previewFormConfig.ts"),
};
mocks["@/components/acquisition/GosPartnerHero"] = load("src/components/acquisition/GosPartnerHero.tsx", mocks);
const view = load("src/components/acquisition/LandingPageView.tsx", mocks);
mocks["@/components/acquisition/LandingPageView"] = view;
const route = load("src/app/lp/[slug]/page.tsx", mocks);
for (const [slug, name, promoPrice] of [["gos", "GOS Beauty", 888], ["ineffable", "Ineffable Beauty", 588], ["alyssa", "Alyssa Aesthetics", 780], ["am", "Alyssa Medical", 1280]]) {
  for (const image of ["", "/synthetic-offer.png"]) {
    config = {
      brands: [{ id: "b", name, slug }],
      treatments: [{ id: "t", brandId: "b", name: "測試療程", description: "已核實療程介紹", status: "active" }],
      packages: [{ id: "p", treatmentId: "t", name: "合成優惠", promoPrice, originalPrice: 2000, currency: "HKD", status: "active" }],
      branches: [{ id: "r", brandId: "b", name: "測試分店", status: "active" }],
      forms: [{ id: "f", brandId: "b", publicFormToken: "synthetic", defaultTreatmentId: "t", defaultPackageId: "p", defaultBranchId: "r", packageSelectionMode: "fixed", allowedDomains: [] }],
      formPackages: [], formBranches: [],
    };
    page = { id: "lp", slug: "synthetic-page", formId: "f", brandId: "b", treatmentId: "t", packageId: "p", branchId: "r", heroTitle: "", heroSubtitle: "", offerImageUrl: image };
    const element = await route.default({ params: Promise.resolve({ slug: page.slug }), searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(element);
    const expectedPrice = new Intl.NumberFormat("en-HK", { style: "currency", currency: "HKD", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(promoPrice);
    assert.ok(html.includes(`登記 ${expectedPrice} 優惠`), `${name} form heading uses actual offer in both image layouts`);
    assert.ok(html.includes(`立即登記 ${expectedPrice} 優惠`), `${name} quick CTA uses actual offer`);
    assert.ok(html.includes(`${name} 團隊會透過 WhatsApp 跟進確認。`));
    assert.ok(html.includes(`data-brand="${slug}"`), "Correct connected form keeps selected brand scope");
    assert.ok(html.includes("測試分店 · 測試療程"));
    assert.ok(html.includes('data-tracking="pixel"') && html.includes('data-tracking="attribution"'), "Published rendering still mounts its configured tracking components");
    assert.equal(formRenders.at(-1).previewMode, false);
    assert.ok(!html.includes("$388") && !html.includes("銅鑼灣") && !html.includes("首次體驗"));
    if (slug !== "ineffable") assert.ok(!html.includes("Ineffable Beauty"), "No other brand name leaks into the rendered campaign");
    const savedOrigin = process.env.GOS_PARTNER_PUBLIC_ORIGIN;
    const savedHost = requestHost;
    try {
      process.env.GOS_PARTNER_PUBLIC_ORIGIN = "https://go.beautytrialhk.com";
      requestHost = "go.beautytrialhk.com";
      const sharedHtml = renderToStaticMarkup(await route.default({ params: Promise.resolve({ slug: page.slug }) }));
      assert.ok(sharedHtml.includes(`data-brand="${slug}"`), "Shared host retains each existing brand");
      assert.ok(sharedHtml.includes(`登記 ${expectedPrice} 優惠`), "Shared host retains each existing offer");
      assert.notEqual((await route.generateMetadata({ params: Promise.resolve({ slug: page.slug }) })).applicationName, "GOS Beauty", "Ordinary page metadata remains ordinary");
    } finally {
      if (savedOrigin === undefined) delete process.env.GOS_PARTNER_PUBLIC_ORIGIN;
      else process.env.GOS_PARTNER_PUBLIC_ORIGIN = savedOrigin;
      requestHost = savedHost;
    }
    const trackingCount = trackingRenders.length;
    const previewHtml = renderToStaticMarkup(React.createElement(view.LandingPageView, { page, config, preview: true,
      initialQueryString: "?utm_source=preview-test", preservedPageUrl: "https://public.example.test/lp/preview?utm_source=preview-test",
      initialAttributionCookieValue: "synthetic-cookie", inlineBootstrapAttribution: { utm_source: "preview-test" },
      serverInitialAttribution: { utm_source: "preview-test" } }));
    assert.ok(previewHtml.includes('data-testid="landing-page-preview-document"'));
    assert.ok(previewHtml.includes(`登記 ${expectedPrice} 優惠`) && previewHtml.includes(`data-brand="${slug}"`), "Inert preview uses the real published presentation and connected brand/offer");
    assert.ok(!previewHtml.includes("<script") && !previewHtml.includes("data-tracking="), "Authorized preview emits neither attribution-cookie bootstrap nor pixel/capture components even with tracking inputs");
    assert.equal(trackingRenders.length, trackingCount, "Preview must not invoke tracking components");
    assert.equal(formRenders.at(-1).previewMode, true, "Shared renderer must explicitly make the preview form inert");
    assert.equal(formRenders.at(-1).initialConfig.brand.id, "b");
    assert.equal(formRenders.at(-1).initialConfig.packages[0].promoPrice, promoPrice);
  }
}
page = { ...page, heroTitle: "由團隊核准嘅標題", heroSubtitle: "核准介紹", offerBadge: "已核准現客優惠", ctaText: "了解更多" };
const edited = renderToStaticMarkup(await route.default({ params: Promise.resolve({ slug: page.slug }) }));
for (const text of [page.heroTitle, page.heroSubtitle, page.offerBadge, page.ctaText]) assert.ok(edited.includes(text), "Configured copy always takes precedence over neutral defaults");
const branding = mocks["@/lib/acquisition/gosPartnerBrand"];
for (const invalid of ["", "http://go.gosbeauty.com", "https://gosbeauty.com", "https://www.gosbeauty.com",
  "https://app.beautytrialhk.com", "http://go.beautytrialhk.com", "https://go.beautytrialhk.com.evil.test", "https://go.beautytrialhk.com/path", "https://gosbeauty.com.example.com", "https://test@gos.gosbeauty.com",
  "https://go.gosbeauty.com:4040", "https://go.gosbeauty.com/landing", "https://go.gosbeauty.com/?test=1"]) {
  assert.equal(branding.getGosPartnerOrigin(invalid), null);
}
assert.equal(branding.getGosPartnerOrigin("https://go.beautytrialhk.com"), "https://go.beautytrialhk.com");
const previousOrigin = process.env.GOS_PARTNER_PUBLIC_ORIGIN;
try {
  const routeProps = { params: Promise.resolve({ slug: page.slug }), searchParams: Promise.resolve({ utm_source: "mobile" }) };
  const brandedOrigin = "https://register.gosbeauty.com";
  process.env.GOS_PARTNER_PUBLIC_ORIGIN = brandedOrigin;
  requestHost = new URL(brandedOrigin).host;
  await assert.rejects(route.default(routeProps), /not_found/, "GOS hostname never presents an unrelated campaign");
  page = { ...page, templateName: branding.gosPartnerTemplate, heroImageUrl: "/fixture-banner.webp", mobileHeroImageUrl: "/portrait.webp" };
  config.brands[0] = { id: "b", name: branding.gosBrandName, slug: "gos-beauty" };
  config.forms[0].publicFormToken = "gos-partner-registry-v1-koc-" + "a".repeat(32);
  const html = renderToStaticMarkup(await route.default(routeProps));
  assert.ok(html.includes(branding.gosBrandLogo) && html.includes("<picture ") && html.includes("/portrait.webp"));
  assert.ok(!html.match(/beautytrial|Marketing OS|Alyssa|Ineffable/i), "Only GOS customer branding in rendered copy");
  assert.ok(formRenders.at(-1).formToken === config.forms[0].publicFormToken);
  const metadata = await route.generateMetadata(routeProps);
  assert.equal(metadata.applicationName, "GOS Beauty");
  assert.equal(metadata.alternates.canonical, brandedOrigin + "/lp/" + page.slug);
  assert.equal(metadata.icons.apple, branding.gosBrandIcon);
  assert.equal(metadata.openGraph.images[0].url, brandedOrigin + branding.gosBrandLogo);
  page.heroImageUrl = "/lp/partner-media/a0000000-0000-4000-8000-000000000001/" + "a".repeat(64) + ".webp";
  assert.equal((await route.generateMetadata(routeProps)).openGraph.images[0].url, brandedOrigin + page.heroImageUrl);
  requestHost = "app.example.test";
  await assert.rejects(route.default(routeProps), e => e.message === "redirect:" + brandedOrigin + "/lp/" + page.slug + "?utm_source=mobile");
  const sharedOrigin = "https://go.beautytrialhk.com";
  process.env.GOS_PARTNER_PUBLIC_ORIGIN = sharedOrigin;
  await assert.rejects(route.default(routeProps), e => e.message === "redirect:" + sharedOrigin + "/lp/" + page.slug + "?utm_source=mobile");
  requestHost = new URL(sharedOrigin).host;
  const sharedHtml = renderToStaticMarkup(await route.default(routeProps));
  assert.ok(sharedHtml.includes(branding.gosBrandLogo) && sharedHtml.includes("<picture "));
  assert.equal(formRenders.at(-1).formToken, config.forms[0].publicFormToken);
  assert.equal((await route.generateMetadata(routeProps)).alternates.canonical, sharedOrigin + "/lp/" + page.slug);
  delete process.env.GOS_PARTNER_PUBLIC_ORIGIN;
  assert.equal(branding.getGosPartnerUrl(page.slug), null);
  await assert.rejects(route.default(routeProps), /not_found/, "No prospect link before owned domain is configured");
  const preview = renderToStaticMarkup(React.createElement(view.LandingPageView, { page, config, preview: true }));
  assert.ok(preview.includes(branding.gosBrandLogo) && !preview.includes("data-tracking="));
  config.forms[0].publicFormToken = "ordinary";
  assert.throws(() => renderToStaticMarkup(React.createElement(view.LandingPageView, { page, config, preview: true })), /not_found/);
} finally {
  if (previousOrigin === undefined) delete process.env.GOS_PARTNER_PUBLIC_ORIGIN;
  else process.env.GOS_PARTNER_PUBLIC_ORIGIN = previousOrigin;
  requestHost = "public.example.test";
}
page = null;
assert.equal((await route.generateMetadata({ params: Promise.resolve({ slug: "missing" }) })).description, "療程優惠及登記詳情");
console.log("PASS: actual SSR landing route/shared view derives CTA, form heading, brand, price and location from four campaign contexts in both layouts; approved copy/neutral prices preserved; inert previews render the real offer with no tracking scripts/components.");

await import("./test-acquisition-helpers.mjs");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const loaded = new Map();
function load(path) {
  if (loaded.has(path)) return loaded.get(path);
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const moduleState = { exports: {} };
  new Function("require", "module", "exports", compiled)(name => {
    if (name.startsWith("@/lib/acquisition/") || name === "@/lib/data/configuration") {
      return load(`src/${name.slice(2)}.ts`);
    }
    if (["@/lib/data/alyssaConfig", "@/lib/data/landingPages", "@/lib/data/systemBrands", "@/lib/supabase/admin", "@/lib/security/internalAccessServer"].includes(name)) return {};
    throw new Error(`Unexpected runtime dependency: ${name}`);
  }, moduleState, moduleState.exports);
  loaded.set(path, moduleState.exports);
  return moduleState.exports;
}

const { buildGosPaymentDirectory } = load("src/lib/acquisition/gosPaymentDirectory.ts");
const treatment = (id, brandId = "gos", status = "active") => ({ id, brandId, status, name: id });
const offer = (id, name, overrides = {}) => ({
  id, name, treatmentId: "facial", promoPrice: "228.50", originalPrice: 888, paymentRequired: false,
  currency: "HKD", status: "active", displayOrder: 0, ...overrides,
});
const form = (id, overrides = {}) => ({
  id, brandId: "gos", publicFormToken: `token-${id}`, defaultPackageId: "single", formName: id,
  status: "active", packageSelectionMode: "fixed", ...overrides,
});
const membership = (formId, packageId, displayOrder, isActive = true) => ({ formId, packageId, displayOrder, isActive });
const receipt = (id, overrides = {}) => ({
  brandId: "gos", formId: id, formToken: `token-${id}`, pageId: `page-${id}`,
  identity: { promotionId: id, partnerId: "p1", kind: "koc", displayName: "Chloe" }, ...overrides,
});
const page = (id, overrides = {}) => ({ id: `page-${id}`, brandId: "gos", formId: id, status: "published", title: id, ...overrides });
const row = (rowNumber, name, overrides = {}) => ({
  rowNumber, name, paymentUrl: `https://link.kpay-group.com/fixture-${rowNumber}`, reference: `fixture-${rowNumber}`,
  expiresAt: "2027-01-01T00:00:00.000Z", ...overrides,
});

const config = {
  treatments: [treatment("facial"), treatment("other-brand", "other"), treatment("inactive", "gos", "archived")],
  packages: [
    offer("single", "BTL  療程 A"), offer("bundle", "療程 B"), offer("duplicate-sheet", "重覆列"),
    offer("duplicate-offer-1", "重覆項目"), offer("duplicate-offer-2", "重覆項目"),
    offer("name-only", "沒有同名連結"), offer("required", "待問價", { promoPrice: null, originalPrice: null, paymentRequired: true }),
    offer("free", "免費預約", { promoPrice: 0 }), offer("archived-offer", "舊優惠", { status: "archived" }),
    offer("other-same-name", "BTL 療程 A", { treatmentId: "other-brand" }), offer("inactive-treatment", "停用療程優惠", { treatmentId: "inactive" }),
  ],
  forms: [form("fixed"), form("choice", { packageSelectionMode: "customer_choice" }), form("legacy"), form("archived"),
    form("paused", { status: "archived" }), form("wrong-token"), form("wrong-page"), form("outside", { brandId: "other" })],
  formPackages: [membership("fixed", "bundle", 0), membership("choice", "bundle", 1), membership("choice", "single", 3),
    membership("choice", "other-same-name", 4), membership("choice", "free", 5), membership("choice", "archived-offer", 6),
    membership("choice", "required", 7), membership("choice", "duplicate-sheet", 0, false)],
};
const fixed = receipt("fixed");
const sheetRows = [row(3, " ＢＴＬ 療程 a "), row(4, "療程 B", { paymentUrl: null }), row(5, "重覆列"),
  row(6, "重覆列", { expiresAt: "2021-01-01T00:00:00.000Z" }), row(7, "重覆項目"), row(8, "相同收費 $228.50"), row(9, "舊優惠")];
const { treatments, partners, unmatched } = buildGosPaymentDirectory({
  config, brandId: "gos", sheetRows,
  records: [fixed, fixed, receipt("choice"), receipt("legacy"), receipt("archived"), receipt("paused"),
    receipt("wrong-token", { formToken: "other-token" }), receipt("wrong-page"), receipt("outside", { brandId: "other" })],
  pages: [page("fixed"), page("choice", { status: "draft" }), page("legacy"), page("archived", { status: "archived" }),
    page("paused"), page("wrong-token"), page("wrong-page", { brandId: "other", title: "Cross-brand title" }), page("outside", { brandId: "other" })],
});

assert.equal(treatments.length, 1);
const offers = new Map(treatments[0].offers.map(item => [item.id, item]));
assert.deepEqual([...offers.keys()], ["single", "bundle", "duplicate-sheet", "duplicate-offer-1", "duplicate-offer-2", "name-only", "required"]);
assert.equal(offers.get("single").price, "HK$228.50", "display preserves a fractional price and selects the promo amount");
assert.equal(offers.get("single").link.rowNumber, 3, "exact normalized label can match across width, whitespace and case");
assert.equal(offers.get("bundle").link.paymentUrl, null, "matched source row retains missing-link state");
for (const id of ["duplicate-sheet", "duplicate-offer-1", "duplicate-offer-2"]) {
  assert.equal(offers.get(id).ambiguous, true);
  assert.equal(offers.get(id).link, null);
}
assert.equal(offers.get("name-only").link, null, "price never substitutes for matching a label");
assert.equal(offers.get("required").price, "價錢待核對");
assert.deepEqual(unmatched.map(item => item.rowNumber), [5, 6, 7, 8, 9]);
assert.equal(partners.length, 1);
assert.deepEqual(partners[0].promotions.map(item => [item.id, item.status, item.offers.map(offer => offer.id)]), [
  ["fixed", "已發佈", ["single"]], ["choice", "草稿", ["bundle", "single", "required"]], ["legacy", "已發佈", ["single"]],
  ["paused", "表格已停用", ["single"]], ["wrong-token", "頁面或表格待核對", []], ["wrong-page", "頁面或表格待核對", []],
]);
assert.equal(partners[0].promotions[0].offers[0], offers.get("single"), "both views use the same resolved offer");
assert.equal(partners[0].promotions.find(item => item.id === "wrong-page").title, "wrong-page", "foreign page metadata is never used");

console.log("GOS payment directory checks passed (scoped catalogue, exact matching, ambiguities, payment status, draft and fixed offers, verified bindings).");

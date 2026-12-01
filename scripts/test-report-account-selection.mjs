import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(import.meta.url);
const brands = [
  { id: "a", name: "Alyssa", slug: "alyssa" },
  { id: "m", name: "Aesthetics Medical", slug: "aesthetics" },
  { id: "g", name: "GOS Beauty", slug: "gos-beauty" },
  { id: "i", name: "Ineffable", slug: "ineffable" },
];
let production = null;
let revenueRows = [], revenueFailure = false;
let categoryFailure = false, kolFailure = false;
let reportReadOptions, snapshotWrites = 0;
let savedLeadSnapshot;
const categoryRows = [["Alyssa Main", "Sheet treatment", "Synthetic category"], ["Alyssa Main", "Synthetic treatment", "Synthetic category"]];
const metricQueries = [];
const mocks = {
  "@/lib/integrations/googleSheetsLeadTable": {
    readLiveReportTables: async (configuration, options) => {
      reportReadOptions = options;
      assert.equal(configuration.spreadsheetId,'synthetic_workbook_12345678');
      if(revenueFailure)throw Error('Synthetic read failure');
      return {
        ...(options.includeKolPerformance ? { kolPerformance: { headers: ["Account", "KOL", "療程", "優惠名稱", "Metric Date", "Metric Kind", "Metric Count", "Revenue", "Inquiry Key", "Source Order"], rows: kolFailure ? [["#REF!"]] : [], readAt: "2026-10-07T04:00:00Z" } } : {}),
        treatmentCategories: { headers:["Account","Original Treatment","Dashboard 技術分類"], rows:categoryFailure?[]:categoryRows, readAt:"2026-10-07T04:00:00Z" },
        arrivalRevenue: { headers: ["品牌", "結果", "到店日期", "Account", "療程", "Appointment ID", "試做價", "開單金額", "總金額"], rows: revenueRows, readAt: "2026-10-07T04:00:00Z" }
      };
    }
  },
  "server-only": {},
  "@/lib/marketing/leadDashboardSnapshotStore": { readPublishedLeadDashboardSnapshot: async input => {
    assert.equal(input.dataSourceId, "synthetic-source");
    assert.equal(input.lastSuccessAt, production.lastSuccessAt);
    if (!savedLeadSnapshot) throw new Error("No saved snapshot");
    return savedLeadSnapshot;
  } },
  "@/lib/data/configuration": { getConfiguredBrands: async () => brands },
  "@/lib/supabase/admin": {
    hasSupabaseAdminEnv: () => production !== null,
    createSupabaseAdminClient: () => ({ from(table) {
      let ids = [], start = "", end = "";
      const query = {
        select() { return query; }, eq() { return query; }, neq() { return query; },
        order() { return table === "brands" ? Promise.resolve({ data: brands, error:null }) : query; },
        in(_column, values) { ids = values; if (table === "marketing_treatment_performance_daily") metricQueries.push(values); return query; },
        gte(_column, value) { start = value; return query; }, lte(_column, value) { end = value; return query; },
        maybeSingle: async () => ({ data: production.missing ? null : { id: "synthetic-source", status: production.status ?? "connected", last_sync_at: production.lastSyncAt, last_success_at: production.lastSuccessAt ?? null, display_name: "Synthetic Sheet", configuration: { sourceProfile: "alyssa_workspace_lead_funnel", spreadsheetId: "synthetic_workbook_12345678" } }, error: production.sourceFailure ? Error("metadata unavailable") : null }),
        insert: async () => { snapshotWrites += 1; return { error: null }; },
        range: async () => {
          const metricRead = table === "marketing_treatment_performance_daily";
          if (metricRead && production.changeDuringRead) production.status = "syncing";
          return { data: (metricRead ? production.metrics : production.spends)
            .filter(row => ids.includes(row.brand_id) && (row.metric_date ?? row.spend_date) >= start && (row.metric_date ?? row.spend_date) <= end), error: !metricRead && production.spendFailure ? Error("spend unavailable") : null };
        },
      };
      return query;
    } }),
  },
  "@/lib/security/internalAccessServer": { getCurrentInternalAccess: async () => ({ accessLevel: "master" }) },
  "@/lib/marketing/pacing": {
    getHkMonthContext: () => ({ throughDate: "2026-10-07" }),
    getCompletedHkReportRange: () => ({ startDate: "2026-10-01", endDate: "2026-10-07" }),
  },
};
const cache = new Map();
function load(path) {
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} }; cache.set(path, module.exports);
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", code)(id => mocks[id] ?? (id.startsWith("@/") ? load(`src/${id.slice(2)}.ts`) : require(id)), module, module.exports);
  return module.exports;
}
const { normalizeReportExportRequest: normalize, buildReportSnapshot: build, getReportGeneratorOptions } = load("src/lib/reports/snapshot.ts");
assert.equal(normalize({ format: "pptx" }).format, "pptx");
assert.equal(normalize({}).format, "pptx");
assert.equal(normalize({}).accountIds, null);
for (const accountIds of [[], "alyssa-main", ["invalid"], [null]]) {
  assert.throws(() => normalize({ accountIds }), error => error.code === "invalid_account_selection");
}
assert.deepEqual(normalize({ accountIds: ["GOS Beauty", "gos-beauty"] }).accountIds, ["gos-beauty"]);
const options = await getReportGeneratorOptions();
assert.ok(options.accountOptions.some(option => option.value === "alyssa-main"));
assert.ok(!options.accountOptions.some(option => option.value === "skin-light"));
const all = await build(normalize({ comparison: false }));
const selected = await build(normalize({ accountIds: ["gos-beauty"], comparison: true }));
assert.deepEqual(selected.selection.accountIds, ["gos-beauty"]);
assert.deepEqual(selected.selection.brands.map(brand => brand.id), ["g"]);
assert.ok(selected.series.auditRows.every(row => row.accountLabel === "GOS Beauty"));
assert.equal(selected.current.totals.leads, selected.series.groupRows[0].metrics.leads);
assert.equal(selected.daily.reduce((sum, row) => sum + row.metrics.bookings, 0), selected.current.totals.bookings);
assert.ok(selected.current.totals.leads < all.current.totals.leads);
assert.ok(selected.comparison);
assert.ok(selected.brandRows.every(row => row.brandId === "g"));
assert.ok(selected.treatmentRows.every(row => row.brandId === "g"));
const main = await build(normalize({ accountIds: ["alyssa-main"], comparison: false }));
assert.equal(main.current.totals.spend, null, "Paid brand Spend must not be assigned to KOL-only scope");
assert.equal(main.dataQuality.spendExpectedBrandDays, 0);
assert.ok(main.series.groupRows.every(row => row.key === "kol-traffic"));
await assert.rejects(build(normalize({ accountIds: ["skin-light"] })), error => error.code === "account_scope_denied");
const aesthetics = await build(normalize({ accountIds: ["alyssa-aesthetics"], comparison: false }));
const staleBrand = await build(normalize({ brandScope: "g", accountIds: ["alyssa-aesthetics"], comparison: false }));
assert.equal(staleBrand.selection.brandScope, "");
assert.deepEqual(staleBrand.selection.brands.map(brand => brand.id), ["a", "m"]);
assert.deepEqual(staleBrand.current.totals, aesthetics.current.totals, "An old client Brand filter cannot silently truncate selected Account metrics");
assert.ok(staleBrand.series.groupRows.some(row => row.key === "alyssa-ads"));
assert.ok(staleBrand.series.groupRows.some(row => row.key === "alyssa-medical-ads"));
const directRequest = await build({ ...normalize({ accountIds: ["alyssa-aesthetics"], comparison: false }), brandScope: "g" });
assert.deepEqual(directRequest.current.totals, aesthetics.current.totals, "Direct snapshot callers also use Account-only scope");
assert.notEqual(selected.snapshotSha256, all.snapshotSha256);
production = {
  lastSuccessAt: "2026-10-07T04:00:00Z",
  metrics: [
    ...["a", "m", "g", "not-authorized"].map((id, i) => ({ brand_id: id, brand_label: brands.find(brand => brand.id === id)?.name ?? "Denied",
      account_label: "Alyssa Main", metric_date: "2026-10-02", metric_kind: "lead", treatment_label: "Sheet treatment", metric_count: i + 2 })),
    { brand_id: "a", brand_label: "Alyssa", account_label: "Alyssa Aesthetics", metric_date: "2026-10-02", metric_kind: "lead", metric_count: 99 },
  ],
  spends: ["a", "m", "g"].map(brand_id => ({ brand_id, spend_date: "2026-10-02", spend_type: "legacy_unclassified", amount: 100 })),
};
const mixedMain = await build(normalize({ accountIds: ["alyssa-main"], brandScope: "a", comparison: false }));
assert.equal(reportReadOptions.includeKolPerformance, true);
assert.ok(mixedMain.kolPerformance);
const noMainKol = await build(normalize({ accountIds: ["gos-beauty"], comparison: false }));
assert.equal(reportReadOptions.includeKolPerformance, false);
assert.equal(noMainKol.kolPerformance, undefined);
kolFailure = true;
const withoutKol = await build(normalize({ accountIds: ["alyssa-main"] }));
assert.equal(withoutKol.kolPerformance, undefined);
assert.ok(withoutKol.arrivalRevenue);
assert.match(withoutKol.dataQuality.warnings.join(" "), /KOL 成效明細暫待核實/);
kolFailure = false;
assert.deepEqual(metricQueries[0], ["a", "m", "g", "i"], "Query every authorized Brand before selecting Account");
assert.equal(mixedMain.current.totals.leads, 9, "Selected Account includes all its Brands, excludes other Accounts and denies unauthorized Brands");
assert.equal(mixedMain.series.groupRows[0].metrics.leads, 9);
assert.deepEqual(mixedMain.selection.brands.map(brand => brand.id), ["a", "m", "g"]);
assert.equal(mixedMain.current.totals.spend, null, "Including another Brand's Account facts never transfers paid Spend to KOL");
assert.equal(mixedMain.dataQuality.spendExpectedBrandDays, 0);
assert.deepEqual(mixedMain.series.treatmentRows.map(r=>r.label),['Synthetic category']);
assert.equal(mixedMain.series.treatmentRows[0].metrics.leads,9);
assert.equal(mixedMain.treatmentGrouping.version,'lead-sheet-treatment-categories-v1');
revenueRows=[['Alyssa','已到店','2026-10-02','Alyssa Main','Synthetic treatment','synthetic-main',100,900,1000],['GOS Beauty','已到店','2026-10-02','GOS Beauty','Synthetic treatment','synthetic-gos',100,0,100]];
const mainRevenue=await build(normalize({accountIds:['alyssa-main'],comparison:false}));
assert.equal(mainRevenue.arrivalRevenue.treatmentRows[0].label,'Synthetic category','Revenue and funnel breakdowns share the native category');
assert.deepEqual(mainRevenue.arrivalRevenue.accountRows.map(r=>r.accountId),['alyssa-main']);assert.equal(mainRevenue.arrivalRevenue.totals.totalRevenue,1000);assert.equal(mainRevenue.arrivalRevenue.totals.closeRate,1);assert.notEqual(mainRevenue.snapshotSha256,mixedMain.snapshotSha256);assert.equal(mainRevenue.current.totals.leads,mixedMain.current.totals.leads,'Financial data never changes Lead/Book/Show metrics');
const beforeFailures = snapshotWrites;
revenueFailure=true;
const withoutDetails = await build(normalize({accountIds:['alyssa-main']}));
assert.equal(withoutDetails.current.totals.leads, 9);
assert.equal(withoutDetails.arrivalRevenue, undefined);
assert.equal(withoutDetails.dataQuality.supplementalUnavailable, true);
revenueFailure=false;revenueRows=[];
categoryFailure=true;
const withoutCategories = await build(normalize({accountIds:['alyssa-main']}));
assert.equal(withoutCategories.treatmentGrouping, undefined);
assert.deepEqual(withoutCategories.series.treatmentRows.map(row=>row.label), ['Sheet treatment']);
assert.equal(withoutCategories.current.totals.leads, 9);
categoryFailure=false;
assert.equal(snapshotWrites, beforeFailures + 2, 'Only independently verified information survives failed supplemental reads');
const controller = new AbortController();
await build(normalize({accountIds:['alyssa-main'],comparison:false}), {signal:controller.signal});
assert.ok(reportReadOptions.signal instanceof AbortSignal, 'Supplemental reads are time-bounded');
const beforeAbort = snapshotWrites;
controller.abort();
assert.equal(reportReadOptions.signal.aborted,true,'The export cancellation reaches the shared provider read');
await assert.rejects(build(normalize({accountIds:['alyssa-main']}), {signal:controller.signal}), error=>error.name==='AbortError');
assert.equal(snapshotWrites,beforeAbort,'A cancelled export never persists a new snapshot');
const group = (brandId, accountId, accountLabel) => ({ accountId, accountLabel, brandId,
  brandLabel: brandId, treatmentLabel:"Verified treatment", firstTouchDate:"2026-10-02", bookDate:null,
  showDate:null, noShowDate:null, pendingRowNumber:null, pendingAppointment:null,
  sourceLabel:"", campaignLabel:"", branchLabel:"" });
savedLeadSnapshot = { capturedAt:"2026-10-06T04:00:00Z", completedThroughDate:"2026-10-05",
  loadedAt:"2026-10-06T04:01:00Z", rowAuditDeferred: true, diagnostics: { bookingRegistrationPendingRows: 2 },
  groups: [group("a", "alyssa-main", "Alyssa Main"), group("g", "gos-beauty", "GOS Beauty"),
    group("not-authorized", "alyssa-main", "Alyssa Main")] };
for (const status of ["syncing", "error", "warning"]) {
  production.status = status;
  const saved = await build(normalize({ accountIds: ["alyssa-main"], comparison: false }));
  assert.equal(saved.dataQuality.leadDataStatus, "last_published");
  assert.equal(saved.dataQuality.sourceLastSuccessAt, savedLeadSnapshot.loadedAt);
  assert.equal(saved.dataQuality.deferredBookings, 2);
  assert.equal(saved.series.groupRows[0].available, true);
  assert.equal(saved.current.totals.leads, 1, 'Use only authentic saved facts and keep the Account and Brand scope');
  assert.equal(saved.current.endDate, '2026-10-05');
  assert.equal(saved.kolPerformance, undefined, 'Do not mix live detail into older figures');
}
production.status = "connected"; production.changeDuringRead = true;
const raced = await build(normalize({ accountIds: ["alyssa-main"], comparison: false }));
assert.equal(raced.current.totals.leads, 1, 'Do not serve mutable facts if another refresh starts during the paginated read');
production.changeDuringRead = false;
const outside = await build(normalize({ startDate:"2026-10-06", accountIds:["alyssa-main"], comparison:false }));
assert.equal(outside.dataQuality.leadDataStatus, "unavailable");
assert.equal(outside.daily.length, 0);
savedLeadSnapshot = undefined;
for (const status of ["draft", "disabled"]) {
  production.status = status;
  const unavailable = await build(normalize({ accountIds: ["alyssa-main"], comparison: false }));
  assert.equal(unavailable.dataQuality.leadDataStatus, "unavailable", `${status} must show unavailable Lead data`);
}
production.missing = true;
const missing = await build(normalize({ accountIds: ["alyssa-main"], comparison: false }));
assert.equal(missing.dataQuality.leadDataStatus, "unavailable");
production.missing = false; production.status = "connected"; production.spendFailure = true;
const verifiedWithoutSpend = await build(normalize({ accountIds:["alyssa-main"], comparison:false }));
assert.equal(verifiedWithoutSpend.current.totals.leads, 9);
assert.match(verifiedWithoutSpend.dataQuality.warnings.join(" "), /未能讀取廣告費帳簿/);
assert.equal(verifiedWithoutSpend.dataQuality.spendLedgerUnavailable, true);
assert.equal(verifiedWithoutSpend.sources.find(source => source.name === "Daily Spend Ledger").status, "unavailable");
assert.ok(verifiedWithoutSpend.actions.some(action => action.title === "核對廣告費帳簿"));
const { renderReportText } = load("src/lib/reports/text.ts");
const spendUnavailableText = renderReportText(verifiedWithoutSpend);
assert.match(spendUnavailableText, /廣告費未能核實 · 成本指標暫未提供/);
assert.match(spendUnavailableText, /Spend Coverage：未能核實/);
assert.match(spendUnavailableText, /Spend Rows：未能核實/);
assert.doesNotMatch(spendUnavailableText, /(?:Spend|CPL|CPBook|CPShow)：HK\$0/);
savedLeadSnapshot = { capturedAt: "2026-10-06T04:00:00Z", completedThroughDate: "2026-10-05",
  loadedAt: "2026-10-06T04:01:00Z", diagnostics: {}, groups: [group("g", "gos-beauty", "GOS Beauty")] };
production.status = "syncing";
const savedWithoutSpend = await build(normalize({ accountIds: ["gos-beauty"] }));
assert.equal(savedWithoutSpend.dataQuality.leadDataStatus, "last_published");
assert.equal(savedWithoutSpend.current.totals.leads, 1);
assert.deepEqual(savedWithoutSpend.spendMix, []);
for (const metrics of [savedWithoutSpend.current.totals, savedWithoutSpend.comparison.totals, savedWithoutSpend.series.groupRows[0].metrics]) {
  assert.equal(metrics.spend, null);
  assert.equal(metrics.cpl, null);
  assert.equal(metrics.costPerBooking, null);
  assert.equal(metrics.costPerShow, null);
}
savedLeadSnapshot = undefined;
production.status = "connected";
production.spendFailure = false;
production.sourceFailure = true;
const spendOnly = await build(normalize({ comparison:false }));
assert.equal(spendOnly.dataQuality.leadDataStatus, "unavailable");
assert.equal(spendOnly.current.totals.spend, 300);
production.sourceFailure = false;
// The real text route must report missing Lead without printing false zeroes.
production.missing = false;
production.status = "error";
mocks["@/lib/reports/snapshot"] = load("src/lib/reports/snapshot.ts");
mocks["@/lib/security/internalAccessServer"].requireModuleAccess = async () => ({ allowed: true });
mocks["next/server"] = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const { POST } = load("src/app/api/internal/reports/export/route.ts");
const response = await POST(new Request("https://example.invalid/api/internal/reports/export", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ format:"txt", accountIds: ["alyssa-main"], comparison: false }),
}));
assert.equal(response.status, 200);
const body = await response.text();
assert.match(body, /未有可核實嘅已發布漏斗數據/);
assert.doesNotMatch(body, /(?:Lead|Book|Show)：0/);
production = null;
console.log("PASS: Account-only report selection includes every authorized Account Brand, ignores stale Brand filters, reconciles totals, rejects invalid/unauthorized Accounts and isolates KOL Spend");


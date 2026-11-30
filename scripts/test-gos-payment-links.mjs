import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const requireNative = createRequire(import.meta.url);
const sourceConfig = { spreadsheetId: "synthetic_lead_sheet_2026", sourceProfile: "alyssa_workspace_lead_funnel" };
const tabName = "GOS網上付款連結";
const headers = ["列數", "項目", "payment link", "QR", "連結編號", "到期日時"];
const expectedExpiry = "2027-11-24T03:30:00.000Z";
const sheetSerial = (Date.parse(expectedExpiry) + 8 * 3_600_000 - Date.UTC(1899, 11, 30)) / 86_400_000;
const cell = formattedValue => ({ formattedValue });
const correctLink = "https://link.kpay-group.com/synthetic-offer";
const rows = [
  { values: headers.map(cell) },
  { values: [cell("1"), cell("Synthetic one"), { ...cell("付款"), hyperlink: correctLink }, {}, cell("0001"), { effectiveValue: { numberValue: sheetSerial } }] },
  {},
  { values: [cell("2"), cell("Synthetic two"), cell("https://link.kpay-group.com.example.test/bad"), {}, cell("0002"), { effectiveValue: { numberValue: 0 } }] },
  { values: [cell("3"), cell("Synthetic three"), cell(correctLink + "-2")] },
];
const fixture = { sheets: [{ properties: { title: tabName, sheetId: 0 }, data: [{ startRow: 1, rowData: rows }] }] };
let sourceResult = { data: { configuration: sourceConfig }, error: null };
let response = fixture;
let calls = [];
const sourceRead = {
  from(table) { assert.equal(table, "marketing_data_sources"); return this; },
  select(fields) { assert.equal(fields, "configuration"); return this; },
  eq(...condition) { calls.push(condition); return this; },
  neq(...condition) { calls.push(condition); return this; },
  abortSignal(signal) { assert.ok(signal instanceof AbortSignal); return this; },
  async maybeSingle() { return sourceResult; },
};
const mocks = {
  "server-only": {},
  "@/lib/integrations/googleSheetsOAuth": {
    getGoogleSheetsOAuthAccessToken: async options => {
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.recordHealth, false);
      assert.equal(options.requireWrite, undefined);
      return "synthetic-token";
    },
  },
  "@/lib/supabase/admin": { createSupabaseAdminClient: () => sourceRead },
};
const modules = new Map();
function load(path) {
  if (modules.has(path)) return modules.get(path).exports;
  const module = { exports: {} };
  modules.set(path, module);
  const compiled = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: path,
  });
  new Function("require", "module", "exports", compiled.outputText)(name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    return requireNative(name);
  }, module, module.exports);
  return module.exports;
}

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "sheets.googleapis.com");
    assert.equal(url.pathname, `/v4/spreadsheets/${sourceConfig.spreadsheetId}`);
    assert.deepEqual(url.searchParams.getAll("ranges"), [`'${tabName}'!A2:F`]);
    assert.equal(init.headers.Authorization, "Bearer synthetic-token");
    assert.equal(init.cache, "no-store");
    assert.equal(init.method ?? "GET", "GET");
    return Response.json(response);
  };
  const { readGosPaymentLinks } = load("src/lib/data/gosPaymentLinkStore.ts");
  const result = await readGosPaymentLinks();
  assert.deepEqual(calls, [["provider_key", "google_sheets"], ["configuration->>sourceProfile", sourceConfig.sourceProfile], ["status", "paused"]]);
  assert.equal(result.sourceUrl, `https://docs.google.com/spreadsheets/d/${sourceConfig.spreadsheetId}/edit#gid=0`);
  assert.ok(Number.isFinite(Date.parse(result.readAt)));
  assert.deepEqual(result.rows, [
    { rowNumber: 3, name: "Synthetic one", paymentUrl: correctLink, reference: "0001", expiresAt: expectedExpiry },
    { rowNumber: 5, name: "Synthetic two", paymentUrl: null, reference: "0002", expiresAt: null },
    { rowNumber: 6, name: "Synthetic three", paymentUrl: correctLink + "-2", reference: "", expiresAt: null },
  ]);

  response = structuredClone(fixture);
  response.sheets[0].data[0].rowData[0].values[2] = cell("unexpected column");
  await assert.rejects(readGosPaymentLinks(), /欄位未能核實/);
  response = structuredClone(fixture);
  response.sheets[0].properties.title = tabName + "副本";
  await assert.rejects(readGosPaymentLinks(), /範圍未能核實/);
  sourceResult = { data: null, error: { code: "PGRST116" } };
  await assert.rejects(readGosPaymentLinks(), /唯一已設定/);
} finally {
  globalThis.fetch = originalFetch;
}

console.log("PASS: GOS payment tab source, scoped read, original links, references, serial expiry and validation.");

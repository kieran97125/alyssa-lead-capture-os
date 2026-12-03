import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

// Exercise the real coordinator with offline providers. A last-good saved
// snapshot must only publish after authoritative parsing, audit and both fact
// stores succeed. None of these tests contact Google or the application DB.
const nativeRequire = createRequire(import.meta.url);
const modules = new Map();
const brands = [{ id: "gos", name: "GOS Beauty", slug: "gos-beauty" }];
const configuration = { dataset: "lead_funnel", sourceProfile: "alyssa_workspace_lead_funnel",
  spreadsheetId: "synthetic-sheet", tabName: "lead", headerRow: 1, maxRows: 30000 };
const source = { id: "synthetic-source", display_name: "Synthetic Sheet", provider_key: "google_sheets",
  brand_id: null, configuration, status: "connected", last_sync_at: null };
let mode, events, staged, published, lastGood, requestedPurpose, lastQuery, reads, failures, diagnosticLogs;
let bootstrapSources, markerRow, markerFilters, claimFilters, normalizationWriteBack, bootstrapInvocations;
let lastSourceError;
const originalInfo = console.info, originalWarn = console.warn, originalError = console.error;
console.info = console.warn = console.error = (...args) => { diagnosticLogs?.push(args); };
function reset(nextMode = "success") {
  mode = nextMode; events = []; staged = []; published = []; lastGood = "previous-good";
  reads = 0; failures = []; diagnosticLogs = [];
  bootstrapSources = []; markerRow = null; markerFilters = null; claimFilters = null; normalizationWriteBack = [];
  lastSourceError = null;
}
function database() {
  return { from(table) {
    let operation = "read", values;
    const filters = [];
    const query = {
      select() { return query; }, limit() { return query; }, order() { return query; },
      eq(...args) { filters.push(["eq", ...args]); return query; },
      neq(...args) { filters.push(["neq", ...args]); return query; },
      in(...args) { filters.push(["in", ...args]); return query; },
      is(...args) { filters.push(["is", ...args]); return query; },
      not(...args) { filters.push(["not", ...args]); return query; },
      or(value) { filters.push(["or", value]); return query; },
      update(value) { operation = "update"; values = value; return query; },
      upsert(value) { operation = "upsert"; values = value; return query; },
      insert(value) { operation = "insert"; values = value; return query; },
      delete() { operation = "delete"; return query; },
      single() { return query; }, maybeSingle() { return query; },
      then(resolve, reject) {
        let result = { data: null, error: null };
        if (table === "marketing_data_sources" && operation === "read") {
          if (filters.some(([kind, field]) => kind === "eq" && field === "provider_key")) {
            lastQuery = filters;
            result.data = filters.some(([kind, field]) => kind === "eq" && field === "configuration->>sourceProfile") || mode === "manual-recovery" ? bootstrapSources : [];
          } else if (mode === "bootstrap-wrong-source") result.data = { ...source, configuration: { ...configuration, sourceProfile: "legacy" } };
          else if (mode === "attendance-only") result.data = { ...source, ...bootstrapSources[0] };
          else if (mode === "manual-recovery") result.data = { ...source, ...bootstrapSources[0], last_error_summary: lastSourceError };
          else result.data = source;
        } else if (table === "brands") result.data = brands;
        else if (table === "lead_sheet_audit_runs") { markerFilters = filters; result.data = markerRow; }
        else if (table === "marketing_data_sources" && operation === "update") {
          events.push(values.status === "syncing" ? "claim" : `source:${values.status}`);
          result.data = { id: source.id };
          if (values.status === "syncing") claimFilters = filters;
          if (values.status === "error") lastSourceError = values.last_error_summary;
          if (["busy", "bootstrap-lease-race"].includes(mode) && values.status === "syncing") result.data = null;
          if (mode === "fail-source-completion" && values.status === "connected") result.error = new Error("Synthetic completion failure");
          else if (["connected", "warning"].includes(values.status)) {
            assert.equal(staged.length, 1, "Publishing must finish before releasing the sync lease");
            assert.ok(filters.some(([kind, field, value]) => kind === "eq" && field === "status" && value === "syncing"));
            assert.ok(filters.some(([kind, field, value]) => kind === "eq" && field === "last_sync_at" && value === staged[0].startedAt));
            if (mode === "attendance-only") assert.equal(values.last_success_at, undefined, "Attendance-only refresh must preserve the Lead watermark");
            published.push(staged[0]);
            lastGood = staged[0];
          }
        } else if (table === "marketing_daily_metrics" && operation === "read") result.data = [];
        else if (operation === "upsert") {
          const step = table === "marketing_daily_metrics" ? "daily" : "analysis";
          events.push(step);
          assert.ok(values.length > 0);
          if (mode === `fail-${step}`) result.error = new Error(`Synthetic ${step} failure`);
        } else if (operation === "delete") events.push("delete-stale-analysis");
        else if (table === "marketing_command_center_audit") events.push("sync-log");
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return query;
  } };
}
const headers = ["最後更新日期", "Created At", "跟進狀態", "品牌", "Account", "電話", "預約日期", "確認到店日期", "療程項目", "CS Remark"];
const rows = [["2026-10-02", "2026-10-01", "no show", "GOS Beauty", "GOS Beauty", "10000001", "2026-10-03", "", "Synthetic treatment", "Synthetic private remark"]];
const manualArrivalDashboard = { headerRow: 8, headers: ["品牌", "電話", "預約日期", "時間", "結果", "到店日期"],
  rows: [["GOS Beauty", 10000001, "2026-12-01", "17:15", "已到店", ""], ["GOS Beauty", "85210000002", "2026-12-08", "13:00", "待到店", ""]] };
const mocks = {
  "server-only": {},
  "@/lib/supabase/admin": { createSupabaseAdminClient: database },
  "@/lib/integrations/googleSheetsOAuth": { getGoogleSheetsOAuthAccessToken: async () => { throw new Error("Unexpected OAuth outside mocked table"); } },
  "@/lib/integrations/googleSheetsLeadTable": {
    readLiveManualArrivalDashboardTable: async (_configuration, options) => {
      events.push("google-arrival-read");
      if (mode === "manual-recovery") assert.ok(options.signal instanceof AbortSignal, "Same-request recovery has a bounded remaining deadline");
      return { ...manualArrivalDashboard, readAt: "2026-12-03T03:00:00.000Z" };
    },
    readLiveLeadTable: async (_configuration, options) => {
      assert.equal(options.includeManualArrivalDashboard, true);
      events.push("google-read");
      reads++;
      if (mode === "manual-recovery" || mode === "timeout-always" || mode === "timeout-once" && reads === 1) throw authority.arrivalOutcomeAuthorityError("managed_read_timeout", { timeoutMs: 15000 });
      if (mode === "bad-config") throw authority.arrivalOutcomeAuthorityError("managed_configuration");
      return { headers, rows, headerRow: 1, manualArrivalDashboard,
        arrivalOutcomeAuthority: makeAuthority(mode === "bad-coverage" || mode === "transient-coverage" && reads === 1), pendingAppointmentAuthority: mode === "missing-pending" ? undefined : makePendingAuthority() };
    },
    normalizeMetaLeadRowsInLiveTable: async ({ liveTable, writeBack }) => {
      normalizationWriteBack.push(writeBack);
      return { ...liveTable, normalizedMetaLeadRows: 0, normalizationWriteBackOk: true };
    },
  },
  "@/lib/marketing/leadSheetAudit": {
    captureLeadSheetAuditSnapshot: async () => {
      events.push("audit");
      if (mode === "fail-snapshot") throw new Error("Synthetic snapshot transaction failure");
      if (mode === "defer-row-audit") throw { code: "57014" };
      return { runId: "synthetic-run", status: "completed",
        openAlerts: 0, quarantined: false, quarantineReason: null };
    },
    isTransientLeadSheetAuditFailure: (error) => error?.code === "57014",
    deferLeadSheetAuditForDashboard: async () => {
      events.push("audit-deferred");
      return { runId: "deferred-run", status: "failed", openAlerts: 0, quarantined: false, quarantineReason: null };
    },
    recordLeadSheetAuditFailure: async (input) => { events.push("audit-failure"); failures.push(input); },
  },
  "@/lib/marketing/leadDashboardSnapshotStore": {
    hasPublishedManualArrivalDashboard: (...args) => load("src/lib/marketing/leadDashboardSnapshotStore.ts").hasPublishedManualArrivalDashboard(...args),
    readPublishedLeadDashboardSnapshot: async input => {
      assert.equal(input.lastSuccessAt, existingWatermark);
      return { groups: [] };
    },
    publishLeadDashboardSnapshot: async (input) => {
      events.push("publish");
      if (!input.arrivalOnly) {
        assert.ok(events.indexOf("daily") < events.indexOf("publish"));
        assert.ok(events.indexOf("delete-stale-analysis") < events.indexOf("publish"));
      }
      assert.ok(!events.includes("source:connected"), "A second refresh cannot claim before staging completes");
      if (mode === "fail-publication") throw new Error("Synthetic publication failure");
      staged.push(input);
    },
  },
  "@/lib/marketing/pacing": { getHkMonthContext: () => ({ today: "2026-10-06", throughDate: "2026-10-05" }) },
  "@/lib/marketing/monthlyReportingWorkbooks": {},
  "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
};
function load(path) {
  if (modules.has(path)) return modules.get(path).exports;
  const loadedModule = { exports: {} }; modules.set(path, loadedModule);
  const compiled = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: path,
  });
  new Function("require", "module", "exports", compiled.outputText)(
    (name) => Object.hasOwn(mocks, name) ? mocks[name] : name.startsWith("@/") ? load(`src/${name.slice(2)}.ts`) : nativeRequire(name), loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const authority = load("src/lib/marketing/leadArrivalOutcomeAuthority.ts");
function makeAuthority(empty) {
  return authority.parseLeadArrivalOutcomeAuthority([Array.from(authority.ARRIVAL_METRIC_HEADERS),
    ...(empty ? [] : [["GOS Beauty|p:10000001", "GOS Beauty", "GOS Beauty", "Synthetic treatment",
      "2026-10-01", "2026-10-02", "2026-10-04", "", 0, 0, 0, 2]])]);
}
const sync = load("src/lib/integrations/googleSheetsMarketingSync.ts");
reset();
function makePendingAuthority() {
  const p=load("src/lib/marketing/leadPendingAppointmentAuthority.ts");
  return p.parseLeadPendingAppointmentAuthority([p.PENDING_BRIDGE_HEADERS,["synthetic-source-id","GOS Beauty|p:10000001",2,true,"",true,true,true]],[p.PENDING_REGISTRY_HEADERS]);
}
const initial = await sync.syncMarketingDataSource(source.id);
assert.equal(initial.ok, true, initial.message);
assert.deepEqual(events, ["claim", "google-read", "audit", "daily", "analysis", "delete-stale-analysis", "publish", "source:connected", "sync-log"]);
assert.equal(published.length, 1);
assert.equal(published[0].parsed.groups.length, 1);
assert.equal(published[0].parsed.appointmentStatusProjection, "current-appointment-v1", "Aggregation and publication must retain current appointment availability");
assert.equal(published[0].parsed.groups[0].appointmentStatus, null);
assert.equal(published[0].parsed.groups[0].firstTouchDate, "2026-10-01");
assert.equal(published[0].parsed.groups[0].bookDate, "2026-10-02");
assert.equal(published[0].parsed.groups[0].showDate, "2026-10-04");
assert.equal(published[0].parsed.groups[0].noShowDate, null, "Saved output must use registry authority, not the stale source no-show status");
assert.equal(published[0].parsed.groups[0].rows[0].csRemark, "Synthetic private remark");
assert.deepEqual(published[0].manualArrivalDashboard.facts.map(({ status, eventDate }) => [status, eventDate]), [
  ["show", "2026-12-01"], ["pending", "2026-12-08"],
]);
for (const failure of ["missing-pending", "bad-coverage", "fail-snapshot", "fail-daily", "fail-analysis", "fail-source-completion", "fail-publication"]) {
  reset(failure);
  assert.equal((await sync.syncMarketingDataSource(source.id)).ok, false, failure);
  assert.equal(lastGood, "previous-good", `${failure}: retain last-good snapshot`);
  assert.equal(published.length, 0);
  if (!["fail-publication", "fail-source-completion"].includes(failure)) assert.ok(!events.includes("publish"));
  if (["missing-pending", "bad-coverage", "fail-snapshot"].includes(failure)) assert.ok(!events.includes("daily"));
}
reset("defer-row-audit");
const degraded = await sync.syncMarketingDataSource(source.id);
assert.equal(degraded.ok, true);
assert.equal(degraded.auditStatus, "failed");
assert.deepEqual(events, ["claim", "google-read", "audit", "audit-deferred", "daily", "analysis", "delete-stale-analysis", "publish", "source:warning", "sync-log"]);
assert.equal(published[0].runId, "deferred-run");
reset("busy");
assert.equal((await sync.syncMarketingDataSource(source.id)).failureReason, "sync_busy");
assert.deepEqual(events, ["claim"], "An existing sync owner keeps its lease without another read or write");
for (const recovery of ["transient-coverage", "timeout-once"]) {
  reset(recovery);
  assert.equal((await sync.syncMarketingDataSource(source.id)).ok, true);
  assert.equal(reads, 2);
  assert.deepEqual(events.slice(0, 4), ["claim", "google-read", "google-read", "audit"], "Retry revalidates the full snapshot before any write");
  assert.equal(published.length, 1);
  assert.equal(failures.length, 0, "A recovered read is not a failed audit or critical alert");
  assert.equal(published[0].parsed.groups[0].showDate, "2026-10-04");
  assert.equal(diagnosticLogs.filter(([event]) => event === "lead_sheet_snapshot_read_retry").length, 1);
  const logs = JSON.stringify(diagnosticLogs);
  for (const privateValue of ["10000001", "Synthetic private remark", "synthetic-token", "synthetic-sheet"]) assert.ok(!logs.includes(privateValue), "Operational logs must not contain customer cells or credentials");
}
for (const failure of ["timeout-always", "bad-config"]) {
  reset(failure);
  assert.equal((await sync.syncMarketingDataSource(source.id)).ok, false);
  assert.equal(reads, failure === "bad-config" ? 1 : 2);
  assert.equal(lastGood, "previous-good");
  assert.ok(!events.includes("audit") && !events.includes("daily") && !events.includes("publish"));
  assert.equal(failures[0].diagnostic.phase, "google_read");
  assert.equal(failures[0].diagnostic.reason, failure === "bad-config" ? "managed_configuration" : "managed_read_timeout");
  assert.equal(failures[0].diagnostic.readAttempts.length, reads);
}
await sync.syncAllMarketingGoogleSheets({ purpose: "scheduled" });
assert.ok(lastQuery.some(([kind, value]) => kind === "or" && value === "configuration->>sourceProfile.is.null,configuration->>sourceProfile.neq.alyssa_workspace_lead_funnel"), "Scheduled selection excludes only the managed source and retains other profiles/null");
await sync.syncAllMarketingGoogleSheets({ purpose: "manual" });
assert.ok(!lastQuery.some(([kind]) => kind === "or"), "Explicit manual updates may still select the managed source");

reset();
assert.equal(await sync.syncManagedManualArrivalDashboardOnce(), null, "There is no first sync without the exact managed source");
assert.deepEqual(lastQuery, [
  ["eq", "provider_key", "google_sheets"], ["eq", "configuration->>dataset", "lead_funnel"],
  ["eq", "configuration->>sourceProfile", "alyssa_workspace_lead_funnel"], ["neq", "status", "paused"],
]);
bootstrapSources = [{ id: source.id, last_success_at: null }, { id: "different-source", last_success_at: null }];
assert.equal(await sync.syncManagedManualArrivalDashboardOnce(), null, "Ambiguous managed sources must not claim a sync");
assert.deepEqual(events, []);

const existingWatermark = "2026-12-03T02:44:06.359Z";
const bootstrapSource = { id: source.id, last_success_at: existingWatermark };
reset();
bootstrapSources = [bootstrapSource];
markerRow = { projection_version: "attendance-tab-v2" };
assert.equal(await sync.syncManagedManualArrivalDashboardOnce(), null, "A released arrival projection makes the cron a no-op for this source");
assert.ok(markerFilters.some(([kind, value]) => kind === "or" && value.includes(`sourceCompletedAt.lte.${existingWatermark}`)), "A staged snapshot beyond the source completion watermark is not released");
assert.deepEqual(events, []);

reset();
bootstrapSources = [bootstrapSource];
markerRow = { projection_version: "attendance-tab-v1" };
assert.ok((await sync.syncManagedManualArrivalDashboardOnce()).ok, "The earlier arrival projection is refreshed once");
assert.ok(claimFilters.some(([kind, key, value]) => kind === "eq" && key === "last_success_at" && value === existingWatermark));
assert.deepEqual(normalizationWriteBack, [false], "The authorized bootstrap never writes to the Google source");
assert.equal(published.length, 1);

reset("attendance-only");
const timedOut = { ...bootstrapSource, last_error_summary: "Google Sheet 讀取逾時，今次更新未完成。" };
bootstrapSources = [timedOut];
markerRow = { projection_version: "attendance-tab-v2" };
const recovered = await sync.syncManagedManualArrivalDashboardOnce();
assert.equal(recovered.scope, "attendance_only", "An existing attendance marker does not suppress recovery after a full timeout");
assert.ok(claimFilters.some(([kind, key, value]) => kind === "eq" && key === "last_error_summary" && value === timedOut.last_error_summary));
assert.deepEqual(events, ["claim", "google-arrival-read", "audit-deferred", "publish", "source:warning", "sync-log"]);
assert.deepEqual(published[0].arrivalOnly, { lastSuccessAt: existingWatermark });
assert.equal(published[0].manualArrivalDashboard.facts.length, 2);
assert.equal(reads, 0);
assert.deepEqual(normalizationWriteBack, []);

reset("attendance-only");
bootstrapSources = [timedOut];
const manualRecovery = await sync.syncMarketingDataSource(source.id, { allowAttendanceFallback: true });
assert.equal(manualRecovery.scope, "attendance_only");
assert.deepEqual(events, ["claim", "google-arrival-read", "audit-deferred", "publish", "source:warning", "sync-log"]);
assert.equal(reads, 0);

reset("manual-recovery");
bootstrapSources = [bootstrapSource];
const [sameRequestRecovery] = await sync.syncAllMarketingGoogleSheets({ purpose: "manual" });
assert.equal(sameRequestRecovery.ok, true);
assert.equal(sameRequestRecovery.scope, "attendance_only");
assert.ok(events.indexOf("google-read") < events.indexOf("source:error"));
assert.ok(events.indexOf("source:error") < events.indexOf("google-arrival-read"));
assert.equal(published.length, 1, "The same Dashboard refresh publishes just the verified attendance recovery");

reset("bootstrap-lease-race");
bootstrapSources = [bootstrapSource];
assert.equal((await sync.syncManagedManualArrivalDashboardOnce()).failureReason, "sync_busy");
assert.deepEqual(events, ["claim"], "Another snapshot publication between the cutover check and claim stops the read and writes");

reset("bootstrap-wrong-source");
bootstrapSources = [bootstrapSource];
assert.equal((await sync.syncManagedManualArrivalDashboardOnce()).failureReason, "managed_configuration");
assert.deepEqual(events, [], "Recheck managed source ownership immediately before the write-capable lease");

reset();
bootstrapSources = [{ id: source.id, last_success_at: null }];
assert.ok((await sync.syncManagedManualArrivalDashboardOnce()).ok);
assert.ok(claimFilters.some(([kind, key, value]) => kind === "is" && key === "last_success_at" && value === null));

// The authenticated cron must opt into the scheduled exclusion; unauthenticated
// requests must never reach any sync coordinator.
mocks["@/lib/integrations/googleSheetsMarketingSync"] = {
  syncAllMarketingGoogleSheets: async (options) => { requestedPurpose = options.purpose; return []; },
  syncManagedManualArrivalDashboardOnce: async () => { bootstrapInvocations++; return null; },
};
const route = load("src/app/api/cron/marketing-data-sources/route.ts");
const priorSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "synthetic-cron-secret";
try {
  bootstrapInvocations = 0;
  assert.equal((await route.GET({ headers: new Headers() })).status, 401);
  assert.equal(requestedPurpose, undefined);
  assert.equal(bootstrapInvocations, 0);
  const authorized = await route.GET({ headers: new Headers({ authorization: "Bearer synthetic-cron-secret" }) });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.body.sourceCount, 0);
  assert.equal(requestedPurpose, "scheduled");
  assert.equal(bootstrapInvocations, 1);
} finally {
  if (priorSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = priorSecret;
}
console.info = originalInfo; console.warn = originalWarn; console.error = originalError;
console.log("PASS: full-snapshot retry recovers timeout/incoherent reads before writes, permanent failures stop, diagnostics contain no private cells, exhausted retries preserve last-good; audit/fact publication and cron authorization preserved");

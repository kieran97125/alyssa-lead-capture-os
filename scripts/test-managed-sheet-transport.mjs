import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import ts from "typescript";

// Offline virtual-clock tests: no Google, database, real waits or Sheet writes.
const nativeRequire = createRequire(import.meta.url), modules = new Map();
const mocks = {
  "server-only": {},
  "@/lib/integrations/googleSheetsOAuth": { getGoogleSheetsOAuthAccessToken: async options => {
    oauthReads.push(options);
    return "synthetic-token";
  } },
  "@/lib/integrations/metaLeadFormSheetNormalizer": {},
};
function load(path) {
  if (modules.has(path)) return modules.get(path).exports;
  const loaded = { exports: {} }; modules.set(path, loaded);
  const compiled = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: path,
  });
  new Function("require", "module", "exports", compiled.outputText)(
    name => Object.hasOwn(mocks, name) ? mocks[name] : name.startsWith("@/") ? load(`src/${name.slice(2)}.ts`) : nativeRequire(name), loaded, loaded.exports);
  return loaded.exports;
}
const table = load("src/lib/integrations/googleSheetsLeadTable.ts");
const arrival = load("src/lib/marketing/leadArrivalOutcomeAuthority.ts");
const pending = load("src/lib/marketing/leadPendingAppointmentAuthority.ts");
const config = { spreadsheetId: "synthetic_sheet_id_12345", sourceProfile: "alyssa_workspace_lead_funnel", headerRow: 1, tabName: "lead", maxRows: 30000 };
const headers = ["Account", "跟進狀態", "電話", "CS Remark"];
const rows = [["Alyssa Main", "待跟進", "10000001", "Synthetic remark\n繁體中文 / 0 false"]];
const fixture = { valueRanges: [
  { values: [headers] }, { values: rows },
  { values: [arrival.ARRIVAL_METRIC_HEADERS, ["Alyssa Main|p:10000001", "Alyssa Main", "Alyssa", "Synthetic treatment", "2026-10-01", "", "", "", 0, 0, 0, 2]] },
  { values: [pending.PENDING_BRIDGE_HEADERS, ["synthetic-source", "Alyssa Main|p:10000001", 2, true, "", true, true, true]] },
  { values: [pending.PENDING_REGISTRY_HEADERS] },
] };
const expectedRanges = ["'lead'!A1:Y1", "'lead'!A2:Y30000", "'_funnel_metrics'!A1:L30000", "'_metric_identity_bridge'!A1:H30000", "'_appointment_registry'!A1:AA30000"];
const arrivalRanges = ["A7:B", "E7:H", "K7:K", "N7:O", "W7:W", "AI7:AI"].map(range => `'到店紀錄'!${range}`);
const arrivalColumns = [
  [["品牌", "電話"], ["GOS Beauty", 10000001], ["GOS Beauty", "85210000002"]],
  [["預約日期", "時間", "結果", "到店日期"], [46357, 0, "已到店"], [46364, 0.5, "待到店"]],
  [["Account"], ["GOS Beauty"]],
  [["療程", "分店"], ["Synthetic", "Synthetic branch"], ["Other"]],
  [["Appointment ID"], ["synthetic-appointment"]],
  [["療程分類"], ["Synthetic category"]],
];
const arrivalValueRanges = (headerRow, invalidHeader = false) => arrivalColumns.map((column, index) => ({ values: [
  ...(headerRow === 8 ? [[]] : []),
  ...(invalidHeader && index === 0 ? [["品牌", "電話（其他用途）"], ...column.slice(1)] : column),
] }));
const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, abortTimeout: AbortSignal.timeout };
let now = 0, sequence = 0, timers = new Map(), calls = [], oauthReads = [], completeFetch, completeBody, mode;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function reset(nextMode) {
  assert.equal(timers.size, 0, "Every prior deadline must be released");
  now = 0; calls = []; oauthReads = []; completeFetch = completeBody = undefined; mode = nextMode;
}
async function advance(milliseconds) {
  now += milliseconds;
  let ready;
  while ((ready = [...timers].filter(([, t]) => t.at <= now)).length) {
    for (const [id, timer] of ready) { timers.delete(id); timer.run(); }
    await flush();
  }
  await flush();
}
function observed(promise) {
  const result = { state: "pending" };
  result.done = promise.then(value => { result.state = "resolved"; result.value = value; }, error => { result.state = "rejected"; result.error = error; });
  return result;
}
function response() {
  return { ok: true, json: () => mode === "body-stall" ? new Promise(resolve => { completeBody = resolve; }) : Promise.resolve(structuredClone(fixture)) };
}
try {
  globalThis.setTimeout = (run, milliseconds, ...args) => {
    const id = ++sequence; timers.set(id, { at: now + milliseconds, run: () => run(...args) }); return id;
  };
  globalThis.clearTimeout = id => { timers.delete(id); };
  AbortSignal.timeout = milliseconds => {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), milliseconds);
    // Native timeout signals do not expose their timer for early cancellation.
    controller.signal.addEventListener("abort", () => clearTimeout(id), { once: true });
    return controller.signal;
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    if (mode === "fetch-stall" || mode === "slow-success") return new Promise(resolve => { completeFetch = resolve; });
    return response();
  };

  reset("slow-success");
  const slow = observed(table.readLiveLeadTable(config));
  await flush();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].url.searchParams.getAll("ranges"), expectedRanges, "Transport tuning cannot truncate or split the complete snapshot");
  assert.equal(calls[0].url.searchParams.get("prettyPrint"), "false");
  assert.equal(calls[0].url.searchParams.get("fields"), "valueRanges(values)");
  assert.equal(calls[0].url.searchParams.get("valueRenderOption"), "UNFORMATTED_VALUE");
  assert.equal(calls[0].url.searchParams.get("dateTimeRenderOption"), "SERIAL_NUMBER");
  assert.equal(calls[0].init.headers["Accept-Encoding"], "gzip");
  assert.match(calls[0].init.headers["User-Agent"], /gzip/);
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.method ?? "GET", "GET");
  await advance(25_000);
  assert.equal(slow.state, "pending", "Explicit complete refresh must survive the old 15 s widget deadline");
  assert.equal(calls[0].init.signal.aborted, false);
  completeFetch(response()); await slow.done;
  assert.equal(slow.state, "resolved");
  assert.deepEqual(slow.value.headers, headers);
  assert.deepEqual(slow.value.rows, rows, "Compact response must preserve every original scalar and remark");
  assert.equal(slow.value.arrivalOutcomeAuthority.rowCount, 1);

  for (const stalled of ["fetch-stall", "body-stall"]) {
    reset(stalled);
    const run = observed(table.readLiveLeadTable(config)); await flush();
    if (stalled === "body-stall") assert.equal(typeof completeBody, "function");
    await advance(59_999); assert.equal(run.state, "pending");
    await advance(1); await run.done;
    assert.equal(run.state, "rejected");
    assert.equal(run.error.reason, "managed_read_timeout");
    assert.deepEqual(run.error.counts, { timeoutMs: 60_000 });
    assert.equal(calls[0].init.signal.aborted, true, "Deadline aborts outstanding provider work, including ignored-abort bodies");
  }

  reset("fetch-stall");
  const readOnly = observed(table.readLiveLeadTable(config, { readOnly: true })); await flush();
  await advance(11_999); assert.equal(readOnly.state, "pending");
  await advance(1); await readOnly.done;
  assert.equal(readOnly.state, "rejected");
  assert.match(readOnly.error.message, /Lead Sheet 讀取逾時/);
  assert.equal(calls[0].init.signal.aborted, true, "Read-only dashboard keeps its 12 s whole-request deadline");

  reset("fetch-stall");
  const report = observed(table.readLiveReportTreatmentTable(config)); await flush();
  await advance(59_999); assert.equal(report.state, "pending");
  await advance(1); await report.done;
  assert.equal(report.state, "rejected");
  assert.equal(report.error.reason, "managed_read_timeout");
  assert.deepEqual(report.error.counts, { timeoutMs: 60_000 }, "Explicit report reads share the complete-source budget");

  reset("body-stall");
  const attendanceOnlyTimeout = observed(table.readLiveManualArrivalDashboardTable(config)); await flush();
  await advance(59_999);
  assert.equal(attendanceOnlyTimeout.state, "pending");
  await advance(1); await attendanceOnlyTimeout.done;
  assert.equal(attendanceOnlyTimeout.error.reason, "managed_read_timeout");
  assert.equal(calls[0].init.signal.aborted, true, "Attendance-only sync also bounds response-body time");

  reset("attendance-only");
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    return { ok: true, json: async () => ({ valueRanges: arrivalValueRanges(8) }) };
  };
  for (const changed of [{ sourceProfile: "legacy" }, { tabName: "Other Sheet" }, { headerRow: 2 }, { maxRows: 29999 }]) {
    await assert.rejects(table.readLiveManualArrivalDashboardTable({ ...config, ...changed }), error => error.reason === "managed_configuration");
  }
  assert.equal(calls.length, 0);
  assert.equal(oauthReads.length, 0);
  const attendanceOnly = await table.readLiveManualArrivalDashboardTable(config);
  assert.equal(calls.length, 1, "Attendance-only refresh performs a single Sheets request");
  assert.deepEqual(calls[0].url.searchParams.getAll("ranges"), arrivalRanges);
  assert.equal(calls[0].init.method ?? "GET", "GET");
  assert.equal(oauthReads[0].recordHealth, false);
  assert.equal(attendanceOnly.headerRow, 8);
  assert.deepEqual(attendanceOnly.rows.map(row => row[4]), ["已到店", "待到店"]);
  assert.ok(Number.isFinite(Date.parse(attendanceOnly.readAt)));
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ valueRanges: arrivalValueRanges(8).slice(0, -1) }) });
  await assert.rejects(table.readLiveManualArrivalDashboardTable(config), error => error.reason === "managed_response");

  async function segmented({ revisions = ["11", "11"], failGroup, status = 503, denyVersion = false, stall = false, arrivalHeaderRow, invalidArrivalHeader = false } = {}) {
    reset("segmented");
    const counts = new Map();
    const allRanges = arrivalHeaderRow ? [...expectedRanges, ...arrivalRanges] : expectedRanges;
    const valueRanges = [...fixture.valueRanges, ...arrivalValueRanges(arrivalHeaderRow, invalidArrivalHeader)];
    let versionReads = 0;
    globalThis.fetch = async (url, init) => {
      const request = new URL(url);
      assert.equal(init.cache, "no-store");
      if (request.hostname === "www.googleapis.com") {
        assert.equal(request.searchParams.get("fields"), "version");
        const version = revisions[versionReads++];
        return { ok: !denyVersion, status: denyVersion ? 403 : 200, json: async () => ({ version }) };
      }
      const ranges = request.searchParams.getAll("ranges");
      const key = ranges.join("|");
      counts.set(key, (counts.get(key) || 0) + 1);
      if (ranges.includes(failGroup) && counts.get(key) === 1) {
        if (stall) return new Promise(() => {});
        return { ok: false, status };
      }
      return { ok: true, json: async () => ({ valueRanges: ranges.map(range => {
        const index = allRanges.indexOf(range);
        assert.notEqual(index, -1, "Managed range coverage must be exact");
        return structuredClone(valueRanges[index]);
      }) }) };
    };
    const run = observed(table.readLiveLeadTable(config, { versionedSegments: true, includeManualArrivalDashboard: Boolean(arrivalHeaderRow) }));
    await flush();
    if (stall) await advance(30_000);
    if (failGroup && (status === 503 || stall)) await advance(1_000);
    await run.done;
    return { run, counts, versionReads };
  }
  for (const stall of [false, true]) {
    const recovered = await segmented({ failGroup: expectedRanges[2], stall });
    assert.equal(recovered.run.state, "resolved");
    assert.deepEqual(recovered.run.value, slow.value);
    assert.equal(recovered.versionReads, 2);
    assert.deepEqual([...recovered.counts.values()].sort(), [1, 1, 1, 2]);
    assert.equal(recovered.counts.get(expectedRanges[2]), 2);
  }
  const changed = await segmented({ revisions: ["11", "12"] });
  assert.equal(changed.run.error.reason, "managed_response");
  assert.equal(changed.run.error.counts.versionChanged, 1);
  const malformed = await segmented({ revisions: ["11", undefined] });
  assert.equal(malformed.run.error.reason, "managed_response");
  const legacy = await segmented({ denyVersion: true });
  assert.deepEqual(legacy.run.value, slow.value);
  assert.equal(legacy.counts.get(expectedRanges.join("|")), 1);
  const forbidden = await segmented({ failGroup: expectedRanges[2], status: 403 });
  assert.equal(forbidden.run.state, "rejected");
  assert.equal(forbidden.counts.get(expectedRanges[2]), 1);
  assert.equal(forbidden.versionReads, 1);

  for (const headerRow of [7, 8]) {
    const captured = await segmented({ arrivalHeaderRow: headerRow });
    assert.equal(captured.run.state, "resolved");
    assert.equal(captured.versionReads, 2);
    assert.equal(captured.counts.get(arrivalRanges.join("|")), 1);
    assert.deepEqual(captured.run.value.manualArrivalDashboard, {
      headers: arrivalColumns.flatMap(column => column[0]),
      rows: [
        ["GOS Beauty", 10000001, 46357, 0, "已到店", "", "GOS Beauty", "Synthetic", "Synthetic branch", "synthetic-appointment", "Synthetic category"],
        ["GOS Beauty", "85210000002", 46364, 0.5, "待到店", "", "", "Other", "", "", ""],
      ],
      headerRow,
    });
  }
  const movedArrivalColumn = await segmented({ arrivalHeaderRow: 8, invalidArrivalHeader: true });
  assert.equal(movedArrivalColumn.run.error.reason, "source_headers");
  const editedArrivalSheet = await segmented({ arrivalHeaderRow: 8, revisions: ["11", "12"] });
  assert.equal(editedArrivalSheet.run.error.counts.versionChanged, 1);
  const arrivalWithoutDriveVersion = await segmented({ arrivalHeaderRow: 8, denyVersion: true });
  assert.equal(arrivalWithoutDriveVersion.run.value.manualArrivalDashboard.headerRow, 8);
  assert.equal(arrivalWithoutDriveVersion.counts.get([...expectedRanges, ...arrivalRanges].join("|")), 1);

  // Synthetic size evidence only: compressed compact JSON has identical data.
  const repeated = { valueRanges: [{ values: Array.from({ length: 1000 }, () => rows[0]) }] };
  const compact = JSON.stringify(repeated), pretty = JSON.stringify(repeated, null, 2);
  assert.deepEqual(JSON.parse(compact), JSON.parse(pretty));
  assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(pretty));
  assert.ok(gzipSync(compact).length < Buffer.byteLength(compact));
  assert.equal(timers.size, 0);
} finally {
  globalThis.fetch = original.fetch; globalThis.setTimeout = original.setTimeout;
  globalThis.clearTimeout = original.clearTimeout; AbortSignal.timeout = original.abortTimeout;
}
console.log("PASS: compact gzip complete single-batch transport, unchanged cells/ranges, >15 s explicit success, 60 s fetch/body abort, 12 s dashboard and 60 s reports; virtual clock only");

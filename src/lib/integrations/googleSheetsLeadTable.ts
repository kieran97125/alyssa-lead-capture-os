import { parseLeadPendingAppointmentAuthority, type LeadPendingAppointmentAuthority } from "@/lib/marketing/leadPendingAppointmentAuthority";
import "server-only";
import { locateBookingSources, registrationSourceTabs, type BookingRegistrationError } from "@/lib/marketing/bookingRegistrationLocations";
import { LeadSheetSyncError } from "@/lib/marketing/leadSheetSyncDiagnostics";
import { ARRIVAL_REVENUE_HEADERS, type ArrivalRevenueTable } from "@/lib/reports/arrivalRevenue";
import { REPORT_TREATMENT_HEADERS, type ReportTreatmentTable } from "@/lib/reports/treatmentCategories";
import { KOL_EVENT_HEADERS, type ReportKolEventTable } from "@/lib/reports/kolPerformance";

import { getGoogleSheetsOAuthAccessToken } from "@/lib/integrations/googleSheetsOAuth";
import {
  normalizeMetaLeadFormRows,
  type MetaLeadFormRowRewrite,
  type MetaLeadNormalizationBrand,
} from "@/lib/integrations/metaLeadFormSheetNormalizer";
import { parseGoogleSheetDate, type LeadSheetTreatmentAlias } from "@/lib/marketing/googleSheetsMetricParser";
import { MANUAL_ARRIVAL_DASHBOARD_START } from "@/lib/marketing/leadDashboardMath";

import {
  parseLeadArrivalOutcomeAuthority, arrivalOutcomeAuthorityError,
  type LeadArrivalOutcomeAuthority,
} from "@/lib/marketing/leadArrivalOutcomeAuthority";

const MANAGED_PROFILE = "alyssa_workspace_lead_funnel";
const MANAGED_READ_TIMEOUT_MS = 15_000;
const SYNC_MANAGED_READ_TIMEOUT_MS = 60_000;
const SEGMENTED_SYNC_TIMEOUT_MS = 80_000;
const SEGMENT_TIMEOUT_MS = 30_000;
const REPORT_READ_TIMEOUT_MS = 60_000;
const ARRIVAL_OAUTH_TIMEOUT_MS = 10_000;
const ARRIVAL_RAW_GRID_TIMEOUT_MS = 20_000;
const ARRIVAL_EFFECTIVE_GRID_TIMEOUT_MS = 70_000;
const ARRIVAL_VALUES_TIMEOUT_MS = 50_000;
const GOOGLE_SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const DEFAULT_MAX_ROWS = 5_000;
const MAX_LEAD_ROWS = 50_000;
const DASHBOARD_READ_TIMEOUT_MS = 12_000;
const LEGACY_OPERATIONAL_LAST_COLUMN = "V";
const OPERATIONAL_LAST_COLUMN = "Y";
const META_RAW_TAIL_LAST_COLUMN = "BN";
const FUNNEL_EVENT_LEDGER_SHEET_NAME = "_funnel_events";
const FUNNEL_EVENT_LEDGER_LAST_COLUMN = "P";
const MANAGED_LEAD_RANGE_COUNT = 5;
const MANUAL_ARRIVAL_SHEET = "到店紀錄";
const MANUAL_ARRIVAL_FIRST_ROW = 7;
// The native arrival layout governs these columns. Read only the fields the
// Dashboard needs, without fetching staff remarks, customer names or revenue.
const MANUAL_ARRIVAL_RANGES = [
  { startColumn: 0, range: "A7:B", headers: ["品牌", "電話"] },
  { startColumn: 4, range: "E7:H", headers: ["預約日期", "時間", "結果", "到店日期"] },
  { startColumn: 10, range: "K7:K", headers: ["Account"] },
  { startColumn: 13, range: "N7:O", headers: ["療程", "分店"] },
  { startColumn: 22, range: "W7:W", headers: ["Appointment ID"] },
  { startColumn: 34, range: "AI7:AI", headers: ["療程分類"] },
] as const;
const MANUAL_ARRIVAL_VALUE_RANGES = MANUAL_ARRIVAL_RANGES.map(({ range }) => `${quoteSheetName(MANUAL_ARRIVAL_SHEET)}!${range}`);

type GoogleValueRange = {
  values?: unknown[][];
};

export type LeadTableSourceConfiguration = {
  spreadsheetId?: unknown;
  sheetId?: unknown;
  tabName?: unknown;
  headerRow?: unknown;
  maxRows?: unknown;
  lastColumn?: unknown;
  sourceProfile?: unknown;
};

export type LiveLeadTable = {
  headers: unknown[];
  rows: unknown[][];
  headerRow: number;
  arrivalOutcomeAuthority?: LeadArrivalOutcomeAuthority;
  pendingAppointmentAuthority?: LeadPendingAppointmentAuthority;
  manualArrivalDashboard?: { headers: unknown[]; rows: unknown[][]; headerRow: number; treatmentClassification?: "raw_treatment_fallback" };
};

export type NormalizedLiveLeadTable = LiveLeadTable & {
  normalizedMetaLeadRows: number;
  normalizationWriteBackOk: boolean;
};

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function integerValue(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function spreadsheetId(configuration: LeadTableSourceConfiguration) {
  const value =
    stringValue(configuration.spreadsheetId) ||
    stringValue(configuration.sheetId);
  if (!/^[A-Za-z0-9_-]{20,}$/.test(value)) {
    throw new Error("Lead Sheet ID 無效，請到資料來源重新檢查設定。");
  }
  return value;
}

function tabName(configuration: LeadTableSourceConfiguration) {
  const value = stringValue(configuration.tabName) || "lead";
  if (!value || value.length > 100) {
    throw new Error("Lead Sheet 工作表名稱無效。");
  }
  return value;
}

function columnNumber(column: string) {
  return column
    .toUpperCase()
    .split("")
    .reduce((total, character) => total * 26 + character.charCodeAt(0) - 64, 0);
}

function configuredLastColumn(configuration: LeadTableSourceConfiguration) {
  const configured = stringValue(configuration.lastColumn) || OPERATIONAL_LAST_COLUMN;
  const valid = /^[A-Z]{1,3}$/i.test(configured)
    ? configured.toUpperCase()
    : OPERATIONAL_LAST_COLUMN;
  // A stored legacy configuration must not truncate the Account-first A:Y contract.
  // Reading A:Y against an older Sheet is harmless because empty trailing cells are ignored.
  return columnNumber(valid) < columnNumber(OPERATIONAL_LAST_COLUMN)
    ? OPERATIONAL_LAST_COLUMN
    : valid;
}

function quoteSheetName(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

const GOS_PAYMENT_LINK_SHEET = "GOS網上付款連結";

type PaymentLinkCell = {
  formattedValue?: string;
  effectiveValue?: { numberValue?: number };
  hyperlink?: string;
};

/** One Sheets snapshot holding the exact tab, its actual ID and the payment-link cells. */
export async function readGosPaymentLinkTab(configuration: LeadTableSourceConfiguration) {
  if (configuration.sourceProfile !== MANAGED_PROFILE) throw new Error("未能核實付款連結的 Lead Sheet 來源。");
  const id = spreadsheetId(configuration);
  return boundedManagedRead(async (signal) => {
    const accessToken = await getGoogleSheetsOAuthAccessToken({ signal, recordHealth: false });
    const query = new URLSearchParams({
      ranges: `${quoteSheetName(GOS_PAYMENT_LINK_SHEET)}!A2:F`,
      fields: "sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(formattedValue,effectiveValue(numberValue),hyperlink)))",
    });
    const response = await fetch(`${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(id)}?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error("未能讀取 GOS 網上付款連結分頁。");
    const body = await response.json() as {
      sheets?: Array<{
        properties?: { sheetId?: number; title?: string };
        data?: Array<{ startRow?: number; startColumn?: number; rowData?: Array<{ values?: PaymentLinkCell[] }> }>;
      }>;
    };
    const matches = body.sheets?.filter((sheet) => sheet.properties?.title === GOS_PAYMENT_LINK_SHEET) ?? [];
    const tabId = matches[0]?.properties?.sheetId;
    const grid = matches[0]?.data?.[0];
    if (matches.length !== 1 || typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0 ||
        matches[0].data?.length !== 1 || grid?.startRow !== 1 || (grid.startColumn ?? 0) !== 0 ||
        !Array.isArray(grid.rowData) || !Array.isArray(grid.rowData[0]?.values)) {
      throw new Error("GOS 網上付款連結分頁範圍未能核實。");
    }
    return {
      sourceUrl: `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${tabId}`,
      gridRows: grid.rowData,
      readAt: new Date().toISOString(),
    };
  });
}

type ReportReadOptions = { signal?: AbortSignal; includeKolPerformance?: boolean };
type ReportColumnSource = { title: string; headerRow: number; headers: readonly string[] };
type LiveReportColumnTable = { headers: unknown[]; rows: unknown[][]; readAt: string };
const ARRIVAL_REPORT_COLUMNS: ReportColumnSource = { title: "到店紀錄", headerRow: 7, headers: ARRIVAL_REVENUE_HEADERS };
const TREATMENT_REPORT_COLUMNS: ReportColumnSource = { title: "_dashboard_treatment_map", headerRow: 1, headers: REPORT_TREATMENT_HEADERS };
const KOL_REPORT_COLUMNS: ReportColumnSource = { title: "_report_kol_events", headerRow: 1, headers: KOL_EVENT_HEADERS };

/** Read financial fields only. Customer names, phones and CS cells are excluded. */
export async function readLiveArrivalRevenueTable(configuration: LeadTableSourceConfiguration, options: ReportReadOptions = {}): Promise<ArrivalRevenueTable> {
  return (await readManagedReportColumns(configuration, [ARRIVAL_REPORT_COLUMNS], options))[0];
}

/** Read the same evaluated classification projection used by Treatment Performance. */
export async function readLiveReportTreatmentTable(configuration: LeadTableSourceConfiguration, options: ReportReadOptions = {}): Promise<ReportTreatmentTable> {
  return (await readManagedReportColumns(configuration, [TREATMENT_REPORT_COLUMNS], options))[0];
}

/** One evaluated values snapshot for both report sources, with one shared deadline. */
export async function readLiveReportTables(configuration: LeadTableSourceConfiguration, options: ReportReadOptions = {}): Promise<{ arrivalRevenue: ArrivalRevenueTable; treatmentCategories: ReportTreatmentTable; kolPerformance?: ReportKolEventTable }> {
  const sources = [ARRIVAL_REPORT_COLUMNS, TREATMENT_REPORT_COLUMNS, ...(options.includeKolPerformance ? [KOL_REPORT_COLUMNS] : [])];
  const [arrivalRevenue, treatmentCategories, kolPerformance] = await readManagedReportColumns(configuration, sources, options);
  return { arrivalRevenue, treatmentCategories, ...(kolPerformance ? { kolPerformance } : {}) };
}

async function readManagedReportColumns(configuration: LeadTableSourceConfiguration, sources: readonly ReportColumnSource[], options: ReportReadOptions): Promise<LiveReportColumnTable[]> {
  if (configuration.sourceProfile !== MANAGED_PROFILE) throw new Error("報告資料只支援已核實嘅 Lead Sheet 來源。");
  const id = spreadsheetId(configuration);
  const column = (value: number) => { let result = ""; for (let n = value; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result; return result; };
  return boundedManagedRead(async signal => {
    const accessToken = await getGoogleSheetsOAuthAccessToken({ signal, recordHealth: false });
    signal.throwIfAborted();
    const fields = "sheets(properties(title,gridProperties(rowCount,columnCount)))";
    const response = await fetch(`${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(id)}?${new URLSearchParams({ fields })}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store", signal,
    });
    if (!response.ok) throw new Error("未能讀取報告來源工作表。");
    const metadata = await response.json() as { sheets?: Array<{ properties?: { title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }> };
    const plans = sources.map(source => {
      const matches = metadata.sheets?.filter(s => s.properties?.title === source.title) ?? [];
      const grid = matches[0]?.properties?.gridProperties;
      if (matches.length !== 1 || !grid?.rowCount || !grid.columnCount || grid.rowCount <= source.headerRow || grid.rowCount > MAX_LEAD_ROWS || grid.columnCount > 200) throw new Error("報告來源工作表範圍無效。");
      return { source, rowCount: grid.rowCount, headerRange: `${quoteSheetName(source.title)}!A${source.headerRow}:${column(grid.columnCount)}${source.headerRow}` };
    });
    const headerRanges = plans.map(plan => plan.headerRange);
    const headerRead = await batchGetValues({ accessToken, spreadsheetId: id, ranges: headerRanges, signal });
    if (headerRead.valueRanges?.length !== plans.length) throw new Error("報告來源欄位讀取不完整。");
    let offset = 0;
    const resolved = plans.map((plan, i) => {
      const headers = headerRead.valueRanges![i].values?.[0];
      if (!Array.isArray(headers)) throw new Error("報告來源欄位讀取不完整。");
      const indices = plan.source.headers.map(header => {
        if (headers.filter(v => v === header).length !== 1) throw new Error("報告來源欄位缺少或重複。");
        return headers.indexOf(header);
      });
      const ranges = indices.map(index => `${quoteSheetName(plan.source.title)}!${column(index + 1)}${plan.source.headerRow + 1}:${column(index + 1)}${plan.rowCount}`);
      const start = offset;
      offset += ranges.length;
      return { ...plan, headers, ranges, start };
    });
    const ranges = resolved.flatMap(plan => plan.ranges);
    const data = await batchGetValues({ accessToken, spreadsheetId: id, ranges: [...ranges, ...headerRanges], signal });
    if (data.valueRanges?.length !== ranges.length + plans.length || data.valueRanges.some(range => range.values !== undefined && (!Array.isArray(range.values) || !range.values.every(Array.isArray)))) throw new Error("報告來源資料讀取不完整。");
    const readAt = new Date().toISOString();
    return resolved.map((plan, i) => {
      if (JSON.stringify(data.valueRanges![ranges.length + i].values?.[0] ?? []) !== JSON.stringify(plan.headers)) throw new Error("報告來源欄位讀取期間有變，請重新生成。");
      const columns = data.valueRanges!.slice(plan.start, plan.start + plan.ranges.length);
      const height = Math.max(0, ...columns.map(range => range.values?.length ?? 0));
      const rows = Array.from({ length: height }, (_, row) => columns.map(range => range.values?.[row]?.[0] ?? ""));
      return { headers: [...plan.source.headers], rows, readAt };
    });
  }, options.signal, REPORT_READ_TIMEOUT_MS);
}

async function batchGetValues(input: {
  accessToken: string;
  spreadsheetId: string;
  ranges: string[];
  signal?: AbortSignal;
  onResponse?: (status: number) => void;
}) {
  const query = new URLSearchParams({
    majorDimension: "ROWS",
    valueRenderOption: "UNFORMATTED_VALUE",
    dateTimeRenderOption: "SERIAL_NUMBER",
    // Keep every requested cell while avoiding Google's default indented JSON
    // and unused envelope fields. This is still one complete snapshot read.
    prettyPrint: "false",
    fields: "valueRanges(values)",
  });
  input.ranges.forEach((range) => query.append("ranges", range));
  const response = await fetch(
    `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
      input.spreadsheetId
    )}/values:batchGet?${query.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        Accept: "application/json",
        // Google's gzip contract requires both headers. Node fetch transparently
        // decompresses the response before json(), within the same deadline.
        "Accept-Encoding": "gzip",
        "User-Agent": "marketing-os (gzip)",
      },
      cache: "no-store",
      signal: input.signal,
    }
  );

  input.onResponse?.(response.status);
  if (!response.ok) {
    if ([401, 403].includes(response.status)) {
      throw new Error(
        "未能讀取 Lead Sheet；請確認公司 Google 帳戶仍有文件權限並重新連接。"
      );
    }
    if (response.status === 404) {
      throw new Error("找不到已設定嘅 Lead Sheet 或 lead 分頁。");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new LeadSheetSyncError("provider_transient", { httpStatus: response.status }, `Lead Sheet 暫時讀取失敗（HTTP ${response.status}）。`);
    }
    throw new Error(`Lead Sheet 暫時讀取失敗（HTTP ${response.status}）。`);
  }

  return (await response.json()) as { valueRanges?: GoogleValueRange[] };
}

// Optional read after final validation failure only. A failed diagnostic read
// must never mask the original failure or affect the published snapshot.
export async function locatePendingBookingRows(configuration: LeadTableSourceConfiguration, original: LiveLeadTable, error: BookingRegistrationError) {
  if (configuration.sourceProfile !== MANAGED_PROFILE || !error.locations.length) return;
  await boundedManagedRead(async signal => {
    const accessToken = await getGoogleSheetsOAuthAccessToken({ signal, recordHealth: false });
    const ranges = [
      ...error.locations.map(({ masterRow }) => "'lead'!A" + masterRow + ":Y" + masterRow),
      ...registrationSourceTabs.map(tab => quoteSheetName(tab) + "!A1:AD"),
    ];
    const response = await batchGetValues({ accessToken, spreadsheetId: spreadsheetId(configuration), ranges, signal });
    const values = response.valueRanges?.map(range => range.values ?? []);
    if (values?.length === ranges.length) {
      locateBookingSources(error.locations, original, values.slice(0, error.locations.length), values.slice(error.locations.length));
    }
  }, undefined, MANAGED_READ_TIMEOUT_MS);
}

export async function rewriteMetaLeadFormRows(
  configuration: LeadTableSourceConfiguration,
  rewrites: MetaLeadFormRowRewrite[]
) {
  if (rewrites.length === 0) return { updatedRows: 0 };

  const contractWidth = rewrites[0]?.values.length ?? 0;
  if (![22, 23].includes(contractWidth)) {
    throw new Error(
      "Meta Lead Form 自動整理只支援 legacy A:V 或 v3 A:W contract；已安全停止回寫。"
    );
  }
  const validRewrites = rewrites.filter(
    (rewrite) =>
      Number.isInteger(rewrite.rowNumber) &&
      rewrite.rowNumber >= 2 &&
      rewrite.values.length === contractWidth
  );
  if (validRewrites.length !== rewrites.length) {
    throw new Error("Meta Lead Form 自動整理偵測到無效 row payload；已安全停止回寫。");
  }

  const operationalLastColumn =
    contractWidth === 23 ? OPERATIONAL_LAST_COLUMN : LEGACY_OPERATIONAL_LAST_COLUMN;
  const rawTailStartColumn = contractWidth === 23 ? "X" : "W";
  const accessToken = await getGoogleSheetsOAuthAccessToken({
    requireWrite: true,
  });
  const sourceSpreadsheetId = spreadsheetId(configuration);
  const sourceTabName = tabName(configuration);
  const quotedTab = quoteSheetName(sourceTabName);

  const updateResponse = await fetch(
    `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
      sourceSpreadsheetId
    )}/values:batchUpdate`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        valueInputOption: "RAW",
        includeValuesInResponse: false,
        data: validRewrites.map((rewrite) => ({
          range: `${quotedTab}!A${rewrite.rowNumber}:${operationalLastColumn}${rewrite.rowNumber}`,
          majorDimension: "ROWS",
          values: [rewrite.values],
        })),
      }),
      cache: "no-store",
    }
  );
  if (!updateResponse.ok) {
    throw new Error(
      `Meta Lead Form ${operationalLastColumn} contract 整理回寫失敗（HTTP ${updateResponse.status}）。`
    );
  }

  // Clear only the raw Meta tail after the detected governed contract. Normal
  // operational rows and legacy records are never position-shifted here.
  const clearResponse = await fetch(
    `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
      sourceSpreadsheetId
    )}/values:batchClear`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ranges: validRewrites.map(
          (rewrite) =>
            `${quotedTab}!${rawTailStartColumn}${rewrite.rowNumber}:${META_RAW_TAIL_LAST_COLUMN}${rewrite.rowNumber}`
        ),
      }),
      cache: "no-store",
    }
  );
  if (!clearResponse.ok) {
    throw new Error(
      `Meta Lead Form raw tail 清理失敗（HTTP ${clearResponse.status}）。`
    );
  }

  return { updatedRows: validRewrites.length };
}

export async function normalizeMetaLeadRowsInLiveTable(input: {
  configuration: LeadTableSourceConfiguration;
  liveTable: LiveLeadTable;
  brands: MetaLeadNormalizationBrand[];
  brandAliases?: Record<string, string>;
  treatmentAliases?: LeadSheetTreatmentAlias[];
  writeBack?: boolean;
}): Promise<NormalizedLiveLeadTable> {
  const normalized = normalizeMetaLeadFormRows({
    ...input.liveTable,
    brands: input.brands,
    brandAliases: input.brandAliases,
    treatmentAliases: input.treatmentAliases,
  });

  // Do not move source rows while verifying a projection from the same read.
  if (input.configuration.sourceProfile === MANAGED_PROFILE &&
      (!input.liveTable.arrivalOutcomeAuthority || !input.liveTable.pendingAppointmentAuthority || normalized.rewrites.length > 0)) {
    throw arrivalOutcomeAuthorityError("source_normalization", { rewriteRows: normalized.rewrites.length });
  }
  let normalizationWriteBackOk = true;
  if (input.writeBack !== false && normalized.rewrites.length > 0) {
    try {
      await rewriteMetaLeadFormRows(input.configuration, normalized.rewrites);
    } catch (error) {
      normalizationWriteBackOk = false;
      console.warn("meta_lead_form_sheet_writeback_failed", {
        rows: normalized.rewrites.length,
        message: error instanceof Error ? error.message : "unknown",
      });
    }
  }

  return {
    headers: input.liveTable.headers,
    rows: normalized.rows,
    headerRow: input.liveTable.headerRow,
    arrivalOutcomeAuthority: input.liveTable.arrivalOutcomeAuthority,
    pendingAppointmentAuthority: input.liveTable.pendingAppointmentAuthority,
    ...(input.liveTable.manualArrivalDashboard ? { manualArrivalDashboard: input.liveTable.manualArrivalDashboard } : {}),
    normalizedMetaLeadRows: normalized.rewrites.length,
    normalizationWriteBackOk,
  };
}

async function boundedManagedRead<T>(read: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal, timeoutMs = MANAGED_READ_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  if (signal.aborted) throw arrivalOutcomeAuthorityError("managed_read_timeout", { timeoutMs });
  try {
    const deadline = new Promise<never>((_, reject) => {
      aborted = () => reject(arrivalOutcomeAuthorityError("managed_read_timeout", { timeoutMs }));
      signal.addEventListener("abort", aborted, { once: true });
      timer = setTimeout(() => controller.abort(), timeoutMs);
    });
    return await Promise.race([read(signal), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    if (aborted) signal.removeEventListener("abort", aborted);
  }
}

async function readFileVersion(id: string, token: string, signal: AbortSignal) {
  const url = new URL("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id));
  url.search = new URLSearchParams({ fields: "version", supportsAllDrives: "true" }).toString();
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token }, cache: "no-store", signal,
  });
  // Existing Sheets-only connections can still use the single-request reader.
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw arrivalOutcomeAuthorityError("provider_transient", { httpStatus: response.status });
  const version: unknown = (await response.json())?.version;
  if (typeof version !== "string" || !/^\d+$/.test(version)) throw arrivalOutcomeAuthorityError("managed_response");
  return version;
}

// Keep segments only within this invocation. A concurrent edit invalidates every
// segment. The existing full validation then checks identity and outcome coverage.
async function readVersionedSegments(accessToken: string, id: string, ranges: string[], signal: AbortSignal) {
  const readVersion = () => boundedManagedRead(s => readFileVersion(id, accessToken, s), signal, 5_000);
  const version = await readVersion();
  const read = (group: string[], s: AbortSignal) => batchGetValues({ accessToken, spreadsheetId: id, ranges: group, signal: s });
  if (version === null) return boundedManagedRead(s => read(ranges, s), signal, SYNC_MANAGED_READ_TIMEOUT_MS);

  // Keep the lead header and its data together. Limit Sheets traffic to two
  // concurrent requests, with only the affected tab retried after a transient error.
  const groups = [ranges.slice(0, 2), ...ranges.slice(2, MANAGED_LEAD_RANGE_COUNT).map(range => [range])];
  const arrivalRanges = ranges.slice(MANAGED_LEAD_RANGE_COUNT);
  if (arrivalRanges.length > 0) groups.push(arrivalRanges);
  const completed: GoogleValueRange[][] = [];
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  let nextGroup = 0;
  async function worker() {
    while (nextGroup < groups.length) {
      active.throwIfAborted();
      const index = nextGroup++;
      const group = groups[index];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const result = await boundedManagedRead(s => read(group, s), active, SEGMENT_TIMEOUT_MS);
          if (result.valueRanges?.length !== group.length ||
              !result.valueRanges.every(range => Array.isArray(range?.values) && range.values.every(Array.isArray))) {
            throw arrivalOutcomeAuthorityError("managed_response");
          }
          completed[index] = result.valueRanges;
          break;
        } catch (error) {
          if (active.aborted || attempt === 2) throw error;
          if (!(error instanceof TypeError || error instanceof SyntaxError ||
                (error instanceof LeadSheetSyncError && ["provider_transient", "managed_read_timeout"].includes(error.reason)))) throw error;
          console.warn("lead_sheet_segment_retry", { segment: index + 1 });
          await new Promise<void>(resolve => setTimeout(resolve, 1_000));
          active.throwIfAborted();
        }
      }
    }
  }
  try {
    await Promise.all([worker(), worker()]);
    if (await readVersion() !== version) {
      throw new LeadSheetSyncError("managed_response", { versionChanged: 1 }, "讀取期間 Lead Sheet 有更新，今次分段資料已捨棄。");
    }
    return { valueRanges: completed.flat() };
  } finally {
    stop.abort();
  }
}

function readManualArrivalDashboard(valueRanges: GoogleValueRange[]): NonNullable<LiveLeadTable["manualArrivalDashboard"]> {
  const columns = valueRanges.map(range => range.values ?? []);
  const headerOffsets = [0, 1].filter(offset => MANUAL_ARRIVAL_RANGES.every(({ headers }, index) =>
    headers.every((header, column) => columns[index]?.[offset]?.[column] === header)
  ));
  if (headerOffsets.length !== 1) {
    throw new LeadSheetSyncError("source_headers", {}, "到店紀錄欄位未能核實，今次未有發布新數據。");
  }
  const headerOffset = headerOffsets[0];
  const rowCount = Math.max(...columns.map(rows => rows.length)) - headerOffset - 1;
  if (rowCount > MAX_LEAD_ROWS) throw arrivalOutcomeAuthorityError("managed_response");
  return {
    headers: MANUAL_ARRIVAL_RANGES.flatMap(({ headers }) => [...headers]),
    rows: Array.from({ length: rowCount }, (_, row) => MANUAL_ARRIVAL_RANGES.flatMap(({ headers }, index) =>
      headers.map((_, column) => columns[index][row + headerOffset + 1]?.[column] ?? "")
    )),
    headerRow: MANUAL_ARRIVAL_FIRST_ROW + headerOffset,
  };
}

function gridRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw arrivalOutcomeAuthorityError("managed_response");
  return value as Record<string, unknown>;
}

const RAW_ARRIVAL_FORMULA = Symbol("Raw arrival formula");
type GridValueField = "userEnteredValue" | "effectiveValue";

function gridCellValue(raw: unknown, valueField: GridValueField): string | number | boolean | typeof RAW_ARRIVAL_FORMULA {
  const cell = gridRecord(raw);
  if (cell[valueField] === undefined) return "";
  const value = gridRecord(cell[valueField]);
  const fields = Object.keys(value);
  if (fields.length !== 1) throw arrivalOutcomeAuthorityError("managed_response");
  if ("errorValue" in value) throw arrivalOutcomeAuthorityError("arrival_cells");
  if (valueField === "userEnteredValue" && typeof value.formulaValue === "string" && value.formulaValue.startsWith("=")) return RAW_ARRIVAL_FORMULA;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.boolValue === "boolean") return value.boolValue;
  if (typeof value.numberValue === "number" && Number.isFinite(value.numberValue)) return value.numberValue;
  throw arrivalOutcomeAuthorityError("managed_response");
}

function readManualArrivalGrid(response: unknown, spreadsheet: string, valueField: GridValueField): GoogleValueRange[] {
  const { spreadsheetId: responseId, sheets } = gridRecord(response);
  if (typeof responseId === "string" && responseId !== spreadsheet) throw arrivalOutcomeAuthorityError("managed_configuration");
  if (responseId !== spreadsheet || !Array.isArray(sheets) || sheets.length !== 1) throw arrivalOutcomeAuthorityError("managed_response");
  const { properties, data } = gridRecord(sheets[0]);
  const sheet = gridRecord(properties);
  if (typeof sheet.title === "string" && sheet.title !== MANUAL_ARRIVAL_SHEET) throw arrivalOutcomeAuthorityError("managed_configuration");
  const grid = gridRecord(sheet.gridProperties);
  const rowCount = grid.rowCount;
  const columnCount = grid.columnCount;
  if (sheet.title !== MANUAL_ARRIVAL_SHEET || sheet.sheetType !== "GRID" ||
      typeof rowCount !== "number" || !Number.isSafeInteger(rowCount) || rowCount < MANUAL_ARRIVAL_FIRST_ROW ||
      typeof columnCount !== "number" || !Number.isSafeInteger(columnCount) ||
      !Array.isArray(data) || data.length !== MANUAL_ARRIVAL_RANGES.length) throw arrivalOutcomeAuthorityError("managed_response");
  const blocks = new Map<number, unknown[]>();
  for (const entry of data) {
    const { startRow, startColumn = 0, rowData } = gridRecord(entry);
    const range = MANUAL_ARRIVAL_RANGES.find(range => range.startColumn === startColumn);
    if (!range || startRow !== MANUAL_ARRIVAL_FIRST_ROW - 1 || columnCount < range.startColumn + range.headers.length ||
        blocks.has(range.startColumn) || !Array.isArray(rowData) || rowData.length > rowCount - startRow ||
        rowData.length > MAX_LEAD_ROWS + 2) throw arrivalOutcomeAuthorityError("managed_response");
    blocks.set(range.startColumn, rowData);
  }
  return MANUAL_ARRIVAL_RANGES.map(({ startColumn, headers }) => ({ values: blocks.get(startColumn)!.map(row => {
    const { values = [] } = gridRecord(row);
    if (!Array.isArray(values) || values.length > headers.length) throw arrivalOutcomeAuthorityError("managed_response");
    return values.map(value => gridCellValue(value, valueField));
  }) }));
}

function literalArrivalDate(value: unknown): string | null {
  if (typeof value === "string") {
    const text = value.trim();
    const dayFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (dayFirst) return parseGoogleSheetDate(`${dayFirst[3]}-${dayFirst[2]}-${dayFirst[1]}`);
    // Only provably historical civil dates can exempt a calculated cell.
    if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(text)) return null;
  }
  return parseGoogleSheetDate(value);
}

function readRawManualArrivalTable(valueRanges: GoogleValueRange[]): NonNullable<LiveLeadTable["manualArrivalDashboard"]> {
  const table = readManualArrivalDashboard(valueRanges);
  const statusIndex = table.headers.indexOf("結果");
  const appointmentIndex = table.headers.indexOf("預約日期");
  const arrivalIndex = table.headers.indexOf("到店日期");
  const categoryIndex = table.headers.indexOf("療程分類");
  let categoryUnavailable = false;
  const rows = table.rows.map(row => {
    const status = row[statusIndex];
    const normalized = typeof status === "string" ? status.trim().toLowerCase().replace(/[\s_-]+/g, " ") : "";
    const recognized = ["已到店", "已完成", "完成療程", "show", "show up", "no show", "noshow", "未到店", "待到店"].includes(normalized);
    const scheduledDay = literalArrivalDate(row[appointmentIndex]);
    const arrivalDay = literalArrivalDate(row[arrivalIndex]);
    const historical = !!scheduledDay && scheduledDay < MANUAL_ARRIVAL_DASHBOARD_START &&
      (row[arrivalIndex] === "" || !!arrivalDay && arrivalDay < MANUAL_ARRIVAL_DASHBOARD_START);
    if (!historical && (recognized || status === RAW_ARRIVAL_FORMULA)) {
      if (row.some((value, column) => column !== categoryIndex && value === RAW_ARRIVAL_FORMULA)) {
        throw arrivalOutcomeAuthorityError("managed_response", { rawComputedAuthority: 1 });
      }
      // A spilled result has no user-entered value on its destination row.
      const category = row[categoryIndex];
      if (typeof category !== "string" || !category.trim()) categoryUnavailable = true;
    }
    return row.map(value => value === RAW_ARRIVAL_FORMULA ? "" : value);
  });
  return { ...table, rows, ...(categoryUnavailable ? { treatmentClassification: "raw_treatment_fallback" } : {}) };
}

type ArrivalReadPhase = "oauthMs" | "rawRequestMs" | "rawBodyMs" | "rawValidationMs" | "gridRequestMs" | "gridBodyMs" | "gridValidationMs" |
  "valuesRequestMs" | "valuesBodyMs" | "valuesValidationMs";
const ARRIVAL_FALLBACK_REASONS = { managed_read_timeout: 1, provider_transient: 2, managed_response: 3 } as const;

function arrivalTransportError(error: unknown): unknown {
  return error instanceof TypeError || error instanceof SyntaxError ? arrivalOutcomeAuthorityError("provider_transient") : error;
}

/** Fetch the same attendance fields through the supported Sheets read transports. */
export async function readLiveManualArrivalDashboardTable(
  configuration: LeadTableSourceConfiguration,
  options: { signal?: AbortSignal } = {},
): Promise<NonNullable<LiveLeadTable["manualArrivalDashboard"]> & { readAt: string }> {
  if (configuration.sourceProfile !== MANAGED_PROFILE || configuration.headerRow !== 1 ||
      tabName(configuration) !== "lead" || configuration.maxRows !== 30_000) {
    throw arrivalOutcomeAuthorityError("managed_configuration");
  }
  const id = spreadsheetId(configuration);
  const timings: Partial<Record<ArrivalReadPhase, number>> = {};
  let phase: ArrivalReadPhase = "oauthMs";
  let startedAt = Date.now();
  let rawFallbackReason = 0;
  let fallbackReason = 0;
  let rawHttpStatus = 0;
  let gridHttpStatus = 0;
  let valuesHttpStatus = 0;
  let succeeded = 0;
  const advance = (next: ArrivalReadPhase) => {
    const now = Date.now();
    timings[phase] = now - startedAt;
    phase = next;
    startedAt = now;
  };
  try {
    const accessToken = await boundedManagedRead(signal => getGoogleSheetsOAuthAccessToken({ signal, recordHealth: false }),
      options.signal, ARRIVAL_OAUTH_TIMEOUT_MS);
    const readGrid = (valueField: GridValueField) => {
      const raw = valueField === "userEnteredValue";
      advance(raw ? "rawRequestMs" : "gridRequestMs");
      return boundedManagedRead(async signal => {
        const query = new URLSearchParams({ prettyPrint: "false",
          fields: `spreadsheetId,sheets(properties(title,sheetType,gridProperties(rowCount,columnCount)),data(startRow,startColumn,rowData(values(${valueField}))))` });
        MANUAL_ARRIVAL_VALUE_RANGES.forEach(range => query.append("ranges", range));
        const response = await fetch(`${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(id)}?${query}`, {
          headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", "Accept-Encoding": "gzip", "User-Agent": "marketing-os (gzip)" },
          cache: "no-store", signal,
        });
        signal.throwIfAborted();
        if (raw) rawHttpStatus = response.status;
        else gridHttpStatus = response.status;
        if ([400, 422].includes(response.status)) throw arrivalOutcomeAuthorityError("managed_response", { httpStatus: response.status });
        if (response.status === 429 || response.status >= 500) throw arrivalOutcomeAuthorityError("provider_transient", { httpStatus: response.status });
        if (!response.ok) throw new Error(`未能讀取到店紀錄（HTTP ${response.status}）。`);
        advance(raw ? "rawBodyMs" : "gridBodyMs");
        const result: unknown = await response.json();
        signal.throwIfAborted();
        advance(raw ? "rawValidationMs" : "gridValidationMs");
        const valueRanges = readManualArrivalGrid(result, id, valueField);
        return raw ? readRawManualArrivalTable(valueRanges) : readManualArrivalDashboard(valueRanges);
      }, options.signal, raw ? ARRIVAL_RAW_GRID_TIMEOUT_MS : ARRIVAL_EFFECTIVE_GRID_TIMEOUT_MS);
    };
    const fallbackCode = (rawError: unknown) => {
      const error = arrivalTransportError(rawError);
      if (options.signal?.aborted || !(error instanceof LeadSheetSyncError) || !(error.reason in ARRIVAL_FALLBACK_REASONS)) throw error;
      return ARRIVAL_FALLBACK_REASONS[error.reason as keyof typeof ARRIVAL_FALLBACK_REASONS];
    };
    try {
      const table = await readGrid("userEnteredValue");
      succeeded = 1;
      return { ...table, readAt: new Date().toISOString() };
    } catch (error) {
      rawFallbackReason = fallbackCode(error);
    }
    try {
      const table = await readGrid("effectiveValue");
      succeeded = 1;
      return { ...table, readAt: new Date().toISOString() };
    } catch (error) {
      fallbackReason = fallbackCode(error);
    }
    advance("valuesRequestMs");
    const table = await boundedManagedRead(async signal => {
      const response = await batchGetValues({ accessToken, spreadsheetId: id, ranges: MANUAL_ARRIVAL_VALUE_RANGES, signal,
        onResponse: status => { if (!signal.aborted) { valuesHttpStatus = status; advance("valuesBodyMs"); } },
      });
      signal.throwIfAborted();
      advance("valuesValidationMs");
      const valueRanges = response?.valueRanges;
      if (!Array.isArray(valueRanges) || valueRanges.length !== MANUAL_ARRIVAL_VALUE_RANGES.length ||
          valueRanges.some(range => !Array.isArray(range?.values) || !range.values.every(Array.isArray))) throw arrivalOutcomeAuthorityError("managed_response");
      return readManualArrivalDashboard(valueRanges);
    }, options.signal, ARRIVAL_VALUES_TIMEOUT_MS).catch(error => { throw arrivalTransportError(error); });
    succeeded = 1;
    return { ...table, readAt: new Date().toISOString() };
  } finally {
    timings[phase] = Date.now() - startedAt;
    console.info("manual_arrival_google_read", { ...timings, rawFallbackReason, fallbackReason, rawHttpStatus, gridHttpStatus, valuesHttpStatus, succeeded });
  }
}

export async function readLiveLeadTable(
  configuration: LeadTableSourceConfiguration,
  options: { readOnly?: boolean; signal?: AbortSignal; versionedSegments?: boolean; includeManualArrivalDashboard?: boolean } = {}
): Promise<LiveLeadTable> {
  // The dashboard's deadline covers the whole provider read, including token
  // refresh. Explicit sync callers retain their existing health/write policy.
  const signal = options.readOnly
    ? AbortSignal.any([
        AbortSignal.timeout(DASHBOARD_READ_TIMEOUT_MS),
        ...(options.signal ? [options.signal] : []),
      ])
    : options.signal;
  try {
    signal?.throwIfAborted();
    const accessToken = await getGoogleSheetsOAuthAccessToken({
      signal,
      ...(options.readOnly ? { recordHealth: false } : {}),
    });
    signal?.throwIfAborted();
    const sourceSpreadsheetId = spreadsheetId(configuration);
    const sourceTabName = tabName(configuration);
    const headerRow = Math.min(integerValue(configuration.headerRow, 1), 100);
    const configuredMaxRows = integerValue(
      configuration.maxRows,
      DEFAULT_MAX_ROWS
    );
    const maxRows = Math.min(configuredMaxRows, MAX_LEAD_ROWS);
    const lastColumn = configuredLastColumn(configuration);

    const managed = configuration.sourceProfile === MANAGED_PROFILE;
    if (managed && (configuration.headerRow !== 1 || sourceTabName !== "lead" || configuration.maxRows !== 30_000)) {
      throw arrivalOutcomeAuthorityError("managed_configuration");
    }
    const includeManualArrival = managed && options.includeManualArrivalDashboard;
    const ranges = [
      `${quoteSheetName(sourceTabName)}!A${headerRow}:${lastColumn}${headerRow}`,
      `${quoteSheetName(sourceTabName)}!A${headerRow + 1}:${lastColumn}${maxRows}`,
      ...(managed ? ["'_funnel_metrics'!A1:L30000", "'_metric_identity_bridge'!A1:H30000", "'_appointment_registry'!A1:AA30000"] : []),
      ...(includeManualArrival ? MANUAL_ARRIVAL_VALUE_RANGES : []),
    ];
    const read = (readSignal?: AbortSignal) => batchGetValues({
      accessToken,
      spreadsheetId: sourceSpreadsheetId,
      ranges,
      signal: readSignal,
    });
    // Covers both fetch and JSON body, even if a provider ignores abort.
    let response: Awaited<ReturnType<typeof batchGetValues>>;
    try {
      // Manual and scheduled syncs must finish a full, growing Sheet instead of racing
      // a report-widget budget. Read-only dashboard calls retain their outer
      // 12 s deadline; explicit report sources use their own shared 60 s budget.
      if (managed && options.versionedSegments && !options.readOnly) {
        response = await boundedManagedRead(s => readVersionedSegments(accessToken, sourceSpreadsheetId, ranges, s), signal, SEGMENTED_SYNC_TIMEOUT_MS);
      } else {
        response = managed ? await boundedManagedRead(read, signal,
        options.readOnly ? MANAGED_READ_TIMEOUT_MS : SYNC_MANAGED_READ_TIMEOUT_MS) : await read(signal);
      }
    } catch (error) {
      if (managed && !signal?.aborted && (error instanceof TypeError || error instanceof SyntaxError)) {
        throw arrivalOutcomeAuthorityError("provider_transient");
      }
      throw error;
    }
    signal?.throwIfAborted();
    if (managed && (!response || !Array.isArray(response.valueRanges) || response.valueRanges.length !== ranges.length ||
        response.valueRanges.some((range) => !range || !Array.isArray(range.values) || !range.values.every(Array.isArray)))) {
      throw arrivalOutcomeAuthorityError("managed_response");
    }
    const headers = response.valueRanges?.[0]?.values?.[0] ?? [];
    const rows = response.valueRanges?.[1]?.values ?? [];

    if (managed && (headers.length === 0 || headers.filter((header) => header === "Account").length !== 1)) {
      throw arrivalOutcomeAuthorityError("source_headers");
    }
    return { headers, rows, headerRow, ...(managed ? {
      arrivalOutcomeAuthority: parseLeadArrivalOutcomeAuthority(response.valueRanges?.[2]?.values),
      pendingAppointmentAuthority: parseLeadPendingAppointmentAuthority(response.valueRanges?.[3]?.values, response.valueRanges?.[4]?.values),
      ...(includeManualArrival ? { manualArrivalDashboard: readManualArrivalDashboard(response.valueRanges!.slice(MANAGED_LEAD_RANGE_COUNT)) } : {}),
    } : {}) };
  } catch (error) {
    if (signal?.aborted) {
      throw new Error("Lead Sheet 讀取逾時，請稍後重試；其他功能仍可使用。");
    }
    throw error;
  }
}

export async function readLeadFunnelEventLedger(
  configuration: LeadTableSourceConfiguration
): Promise<{ headers: unknown[]; rows: unknown[][] }> {
  const accessToken = await getGoogleSheetsOAuthAccessToken();
  const sourceSpreadsheetId = spreadsheetId(configuration);
  const query = new URLSearchParams({
    majorDimension: "ROWS",
    valueRenderOption: "UNFORMATTED_VALUE",
    dateTimeRenderOption: "SERIAL_NUMBER",
  });
  query.append(
    "ranges",
    `${quoteSheetName(FUNNEL_EVENT_LEDGER_SHEET_NAME)}!A1:${FUNNEL_EVENT_LEDGER_LAST_COLUMN}${MAX_LEAD_ROWS}`
  );
  const response = await fetch(
    `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
      sourceSpreadsheetId
    )}/values:batchGet?${query.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );

  // During the rollout the hidden ledger may not exist yet. Treat only the
  // provider's missing/invalid-range statuses as an empty ledger so production
  // can safely deploy before the Sheet cutover.
  if ([400, 404].includes(response.status)) {
    return { headers: [], rows: [] };
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) {
      throw new Error(
        "未能讀取 Lead Funnel Event Ledger；請重新連接公司 Google 帳戶。"
      );
    }
    throw new Error(
      `Lead Funnel Event Ledger 暫時讀取失敗（HTTP ${response.status}）。`
    );
  }

  const payload = (await response.json()) as {
    valueRanges?: GoogleValueRange[];
  };
  const values = payload.valueRanges?.[0]?.values ?? [];
  return {
    headers: values[0] ?? [],
    rows: values.slice(1),
  };
}

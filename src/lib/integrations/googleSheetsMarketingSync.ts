import "server-only";
import { BookingRegistrationError, bookingRegistrationMessage, type BookingRegistrationLocation } from "@/lib/marketing/bookingRegistrationLocations";
import { arrivalOutcomeAuthorityError } from "@/lib/marketing/leadArrivalOutcomeAuthority";
import { leadSheetFailureDiagnostic, readValidatedLeadSnapshot, type LeadSheetReadAttempt, type LeadSheetSyncReason } from "@/lib/marketing/leadSheetSyncDiagnostics";

import { createHash, randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getGoogleSheetsOAuthAccessToken } from "@/lib/integrations/googleSheetsOAuth";
import {
  normalizeMetaLeadRowsInLiveTable,
  readLiveLeadTable,
  readLiveManualArrivalDashboardTable,
  locatePendingBookingRows,
  type LiveLeadTable,
} from "@/lib/integrations/googleSheetsLeadTable";
import {
  captureLeadSheetAuditSnapshot,
  deferLeadSheetAuditForDashboard,
  isTransientLeadSheetAuditFailure,
  recordLeadSheetAuditFailure,
  type LeadAuditCaptureResult,
} from "@/lib/marketing/leadSheetAudit";
import { hasPublishedManualArrivalDashboard, publishLeadDashboardSnapshot, readPublishedLeadDashboardSnapshot } from "@/lib/marketing/leadDashboardSnapshotStore";
import { parseManualArrivalDashboard, type ManualArrivalDashboardProjection } from "@/lib/marketing/manualArrivalDashboard";
import { MANUAL_ARRIVAL_DASHBOARD_START } from "@/lib/marketing/leadDashboardMath";
import { getHkMonthContext } from "@/lib/marketing/pacing";
import {
  aggregateDailySpendRows,
  aggregateLeadSheetPerformance,
  type LeadSheetPerformanceDiagnostics,
  type ParsedLeadSheetGroups,
  type LeadSheetTreatmentAlias,
} from "@/lib/marketing/googleSheetsMetricParser";
import {
  resolveMonthlyOverviewColumns,
} from "@/lib/marketing/monthlyReportingWorkbooks";

const GOOGLE_SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const MANAGED_LEAD_SOURCE_PROFILE = "alyssa_workspace_lead_funnel";
const DEFAULT_MAX_ROWS = 5000;
const MAX_CONFIGURED_ROWS = 20000;
type SyncTrace = { phase: string; readAttempts: LeadSheetReadAttempt[] };

function currentMonthArrivalTotals(projection: ManualArrivalDashboardProjection, today: string) {
  const month = today.slice(0, 7);
  const accounts = new Map<string, { accountId: string; showsThroughToday: number; pendingThisMonth: number }>();
  for (const fact of projection.facts) {
    if (fact.eventDate < MANUAL_ARRIVAL_DASHBOARD_START || !fact.eventDate.startsWith(month + "-")) continue;
    const account = accounts.get(fact.accountId) ?? { accountId: fact.accountId, showsThroughToday: 0, pendingThisMonth: 0 };
    if (fact.status === "show" && fact.eventDate <= today) account.showsThroughToday++;
    if (fact.status === "pending") account.pendingThisMonth++;
    accounts.set(fact.accountId, account);
  }
  return { month, throughDate: today, accounts: [...accounts.values()] };
}

type DataSourceRow = {
  id: string;
  brand_id: string | null;
  display_name: string;
  provider_key: string;
  status: string;
  configuration: Record<string, unknown> | null;
  provides_metrics: string[] | null;
  last_sync_at: string | null;
  last_success_at?: string | null;
  last_error_summary?: string | null;
  reporting_workbook_id?: string | null;
};

type BrandRow = {
  id: string;
  name: string;
  slug: string;
};

type DailyMetricUpsert = {
  brand_id: string;
  metric_date: string;
  source_key: string;
  data_source_id: string;
  spend: number;
  leads: number;
  bookings: number;
  shows: number;
  revenue: number;
  source_updated_at: string;
  imported_at: string;
  updated_at: string;
};

type TreatmentPerformanceMetricUpsert = {
  data_source_id: string;
  brand_id: string;
  metric_date: string;
  metric_kind: "lead" | "book" | "show" | "no_show" | "pending_show";
  dimension_key: string;
  account_label: string;
  brand_label: string;
  treatment_label: string;
  source_label: string;
  campaign_label: string;
  branch_label: string;
  metric_count: number;
  source_updated_at: string;
  imported_at: string;
  sync_run_id: string;
};

type BatchGetResponse = {
  valueRanges?: Array<{
    range?: string;
    majorDimension?: string;
    values?: unknown[][];
  }>;
};

export type MarketingSyncResult = {
  ok: boolean;
  sourceId: string;
  sourceName: string;
  dataset: string;
  metricRows: number;
  analysisRows: number;
  auditRunId?: string | null;
  auditStatus?: string | null;
  auditOpenAlerts?: number;
  message: string;
  scope?: "attendance_only";
  bookingRegistration?: { total: number; locations: BookingRegistrationLocation[] };
  failureReason?: LeadSheetSyncReason | "unclassified" | "sync_busy" | "sync_claim_failed" | "paused";
};

async function getGoogleAccessToken() {
  return getGoogleSheetsOAuthAccessToken();
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function recordValue(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringRecord(value: unknown) {
  return Object.fromEntries(
    Object.entries(recordValue(value))
      .filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" &&
          Boolean(entry[0].trim() && entry[1].trim())
      )
      .map(([key, target]) => [key.trim(), target.trim()])
  );
}

function treatmentAliases(value: unknown): LeadSheetTreatmentAlias[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = recordValue(item);
    const label = stringValue(record.label);
    const keywords = Array.isArray(record.keywords)
      ? record.keywords.map(stringValue).filter(Boolean)
      : [];
    if (!label || keywords.length === 0) return [];
    return [
      {
        label,
        keywords,
        brand: stringValue(record.brand) || null,
      },
    ];
  });
}

function integerValue(value: unknown, fallback: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(Math.max(parsed, 1), MAX_CONFIGURED_ROWS);
}

function normalizeColumn(value: unknown, fallback: string) {
  const column = stringValue(value).toUpperCase();
  return /^[A-Z]{1,3}$/.test(column) ? column : fallback;
}

function columnIndex(column: string) {
  let value = 0;
  for (const character of column) {
    value = value * 26 + character.charCodeAt(0) - 64;
  }
  return value - 1;
}

function columnFromIndex(index: number) {
  let value = index + 1;
  let column = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    column = String.fromCharCode(65 + remainder) + column;
    value = Math.floor((value - 1) / 26);
  }
  return column;
}

function addIsoDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function quoteSheetName(value: string) {
  if (!value || value.length > 100) {
    throw new Error("Google Sheet 工作表名稱無效。");
  }
  return `'${value.replace(/'/g, "''")}'`;
}

function spreadsheetId(configuration: Record<string, unknown>) {
  const value =
    stringValue(configuration.spreadsheetId) ||
    stringValue(configuration.sheetId);
  if (!/^[A-Za-z0-9_-]{20,}$/.test(value)) {
    throw new Error("Google Sheet ID 無效。");
  }
  return value;
}

async function batchGetValues(input: {
  spreadsheetId: string;
  ranges: string[];
}) {
  const accessToken = await getGoogleAccessToken();
  const query = new URLSearchParams({
    majorDimension: "ROWS",
    valueRenderOption: "UNFORMATTED_VALUE",
    dateTimeRenderOption: "SERIAL_NUMBER",
  });
  input.ranges.forEach((range) => query.append("ranges", range));

  const response = await fetch(
    `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
      input.spreadsheetId
    )}/values:batchGet?${query.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );
  if (!response.ok) {
    if (response.status === 403 || response.status === 404) {
      throw new Error(
        "未能讀取 Google Sheet；請確認已授權嘅公司 Gmail 本身擁有文件存取權。"
      );
    }
    throw new Error(`Google Sheets API 暫時失敗（HTTP ${response.status}）。`);
  }

  return (await response.json()) as BatchGetResponse;
}

function sourceDataset(configuration: Record<string, unknown>) {
  const dataset = stringValue(configuration.dataset);
  if (dataset === "daily_spend" || dataset === "lead_funnel") return dataset;
  throw new Error("資料來源未設定有效 Dataset Profile。");
}

function sourceKey(source: DataSourceRow, dataset: string) {
  return `google_sheets:${source.id}:${dataset}`;
}

function emptyMetric(input: {
  brandId: string;
  date: string;
  source: DataSourceRow;
  dataset: string;
  timestamp: string;
}): DailyMetricUpsert {
  return {
    brand_id: input.brandId,
    metric_date: input.date,
    source_key: sourceKey(input.source, input.dataset),
    data_source_id: input.source.id,
    spend: 0,
    leads: 0,
    bookings: 0,
    shows: 0,
    revenue: 0,
    source_updated_at: input.timestamp,
    imported_at: input.timestamp,
    updated_at: input.timestamp,
  };
}

async function collectDailySpendMetrics(
  source: DataSourceRow,
  configuration: Record<string, unknown>,
  throughDate: string
) {
  if (!source.brand_id) {
    throw new Error("每日廣告費來源必須指定一個品牌。");
  }
  const tabName = stringValue(configuration.tabName);
  const headerRow = integerValue(configuration.headerRow, 3);
  const maxRows = integerValue(configuration.maxRows, DEFAULT_MAX_ROWS);
  let dateColumn = normalizeColumn(configuration.dateColumn, "A");
  let spendColumn = normalizeColumn(configuration.spendColumn, "N");
  if (stringValue(configuration.schemaProfile) === "monthly_overview_v1") {
    const headerResponse = await batchGetValues({
      spreadsheetId: spreadsheetId(configuration),
      ranges: [`${quoteSheetName(tabName)}!A${headerRow}:BN${headerRow}`],
    });
    const headers = headerResponse.valueRanges?.[0]?.values?.[0] ?? [];
    const resolved = resolveMonthlyOverviewColumns(headers);
    if (!resolved.valid) {
      throw new Error(
        `${tabName} 分頁欠缺 Date 或「累計廣告費」Header，請檢查月份數據表格式。`
      );
    }
    dateColumn = resolved.dateColumn;
    spendColumn = resolved.spendColumn;
  }
  const finalColumn = columnFromIndex(
    Math.max(columnIndex(dateColumn), columnIndex(spendColumn))
  );
  const dateIndex = columnIndex(dateColumn);
  const spendIndex = columnIndex(spendColumn);
  const response = await batchGetValues({
    spreadsheetId: spreadsheetId(configuration),
    ranges: [
      `${quoteSheetName(tabName)}!A${headerRow + 1}:${finalColumn}${maxRows}`,
    ],
  });
  const rows = response.valueRanges?.[0]?.values ?? [];
  const timestamp = new Date().toISOString();
  return aggregateDailySpendRows({
    rows,
    brandId: source.brand_id,
    throughDate,
    dateIndex,
    spendIndex,
  }).map((aggregate) => {
    const metric = emptyMetric({
      brandId: aggregate.brandId,
      date: aggregate.date,
      source,
      dataset: "daily_spend",
      timestamp,
    });
    metric.spend = aggregate.spend;
    return metric;
  });
}

async function collectLeadFunnelMetrics(
  source: DataSourceRow,
  configuration: Record<string, unknown>,
  brands: BrandRow[],
  throughDate: string,
  options: { actorIdentifier?: string; startedAt: string; trace: SyncTrace; readOnlySource?: boolean }
) {
  const leadBrandAliases = stringRecord(configuration.brandAliases);
  const leadTreatmentAliases = treatmentAliases(configuration.treatmentAliases);
  const month = getHkMonthContext();
  let finalTable: LiveLeadTable | undefined;
  const { normalizedLiveTable, parsed, existingAudit, manualArrivalDashboard } = await readValidatedLeadSnapshot({
    managed: configuration.sourceProfile === MANAGED_LEAD_SOURCE_PROFILE,
    attempts: options.trace.readAttempts,
    read: async () => {
      options.trace.phase = "google_read";
      // A second attempt takes one complete snapshot if the source kept changing
      // or the versioned read failed. No partial values survive that boundary.
      const rawLiveTable = await readLiveLeadTable(configuration, {
        versionedSegments: options.trace.readAttempts.length === 0,
        includeManualArrivalDashboard: true,
      });
      finalTable = rawLiveTable;
      options.trace.phase = "source_normalization";
      const normalizedLiveTable = await normalizeMetaLeadRowsInLiveTable({
        configuration, liveTable: rawLiveTable, brands,
        brandAliases: leadBrandAliases, treatmentAliases: leadTreatmentAliases,
        writeBack: !options.readOnlySource,
      });
      const { headers, rows, headerRow } = normalizedLiveTable;
      if (normalizedLiveTable.arrivalOutcomeAuthority && !normalizedLiveTable.pendingAppointmentAuthority) {
        throw arrivalOutcomeAuthorityError("projection_missing");
      }
      // Preserve the legacy audit order; managed reads validate before writing.
      options.trace.phase = "audit";
      const existingAudit = normalizedLiveTable.arrivalOutcomeAuthority ? null : await captureLeadSheetAuditSnapshot({
        dataSourceId: source.id, actorIdentifier: options.actorIdentifier,
        headers, rows, headerRow, brands, brandAliases: leadBrandAliases, startedAt: options.startedAt,
      });
      options.trace.phase = "projection_validation";
      const parsed = aggregateLeadSheetPerformance({
        headers, rows, brands, sourceBrandId: source.brand_id,
        brandAliases: leadBrandAliases, treatmentAliases: leadTreatmentAliases,
        dailyThroughDate: throughDate, activityThroughDate: month.today,
        pendingThroughDate: addIsoDays(month.today, 400),
        arrivalOutcomeAuthority: normalizedLiveTable.arrivalOutcomeAuthority,
        pendingAppointmentAuthority: normalizedLiveTable.pendingAppointmentAuthority,
        retainAllAuthoritativeArrivalDates: Boolean(normalizedLiveTable.arrivalOutcomeAuthority),
      });
      const arrivalTable = normalizedLiveTable.manualArrivalDashboard;
      const manualArrivalDashboard = arrivalTable ? parseManualArrivalDashboard({
        ...arrivalTable, brands, brandAliases: leadBrandAliases, leadGroups: parsed.groups,
      }) : undefined;
      return { normalizedLiveTable, parsed, existingAudit, manualArrivalDashboard };
    },
  }).catch(async (error: unknown) => {
    if (error instanceof BookingRegistrationError && finalTable) {
      try {
        await locatePendingBookingRows(configuration, finalTable, error);
      } catch {
        // Exact master rows remain available if the physical lookup times out.
      }
      error.message = bookingRegistrationMessage(error.counts.pendingSourceIds, error.locations);
    }
    throw error;
  });
  const { headers, rows, headerRow } = normalizedLiveTable;
  if (normalizedLiveTable.normalizedMetaLeadRows > 0) {
    console.info("meta_lead_form_rows_normalized", {
      sourceId: source.id, rows: normalizedLiveTable.normalizedMetaLeadRows,
      writeBackOk: normalizedLiveTable.normalizationWriteBackOk,
    });
  }
  const captureAudit = () => captureLeadSheetAuditSnapshot({
    dataSourceId: source.id, actorIdentifier: options.actorIdentifier,
    headers, rows, headerRow, brands, brandAliases: leadBrandAliases, startedAt: options.startedAt,
  });
  options.trace.phase = "audit";
  const timestamp = new Date().toISOString();
  let audit = existingAudit;
  if (!audit) {
    try {
      audit = await captureAudit();
    } catch (error) {
      if (!normalizedLiveTable.arrivalOutcomeAuthority || !isTransientLeadSheetAuditFailure(error)) throw error;
      console.warn("lead_sheet_row_archive_deferred", { sourceId: source.id });
      audit = await deferLeadSheetAuditForDashboard({
        dataSourceId: source.id, actorIdentifier: options.actorIdentifier, startedAt: options.startedAt,
      });
    }
  }
  const dailyMetrics = parsed.dailyMetrics.map((aggregate) => {
    const metric = emptyMetric({
      brandId: aggregate.brandId,
      date: aggregate.date,
      source,
      dataset: "lead_funnel",
      timestamp,
    });
    metric.leads = aggregate.leads;
    metric.bookings = aggregate.bookings;
    metric.shows = aggregate.shows;
    return metric;
  });
  const treatmentMetrics = parsed.metricFacts.map((fact) => ({
    data_source_id: source.id,
    brand_id: fact.brandId,
    metric_date: fact.metricDate,
    metric_kind: fact.metricKind,
    dimension_key: createHash("sha256")
      .update(
        JSON.stringify([
          fact.accountId,
          fact.brandId,
          fact.treatmentLabel,
          fact.sourceLabel,
          fact.campaignLabel,
          fact.branchLabel,
        ])
      )
      .digest("hex"),
    account_label: fact.accountLabel,
    brand_label: fact.brandLabel,
    treatment_label: fact.treatmentLabel,
    source_label: fact.sourceLabel,
    campaign_label: fact.campaignLabel,
    branch_label: fact.branchLabel,
    metric_count: fact.count,
    source_updated_at: timestamp,
    imported_at: timestamp,
    sync_run_id: "",
  })) satisfies TreatmentPerformanceMetricUpsert[];

  return {
    dailyMetrics,
    treatmentMetrics,
    diagnostics: parsed.diagnostics,
    dashboardGroups: normalizedLiveTable.arrivalOutcomeAuthority
      ? { groups: parsed.groups, diagnostics: parsed.diagnostics,
          ...(parsed.appointmentStatusProjection ? { appointmentStatusProjection: parsed.appointmentStatusProjection } : {}) } : null,
    manualArrivalDashboard,
    capturedAt: timestamp,
    audit,
  };
}

async function reconcileMetrics(
  source: DataSourceRow,
  dataset: string,
  metrics: DailyMetricUpsert[]
) {
  const supabase = createSupabaseAdminClient();
  const key = sourceKey(source, dataset);
  const { data: existingRows, error: existingError } = await supabase
    .from("marketing_daily_metrics")
    .select("brand_id,metric_date")
    .eq("data_source_id", source.id)
    .eq("source_key", key)
    .limit(MAX_CONFIGURED_ROWS);
  if (existingError) throw existingError;

  const currentKeys = new Set(
    metrics.map((row) => `${row.brand_id}:${row.metric_date}`)
  );
  const timestamp = new Date().toISOString();
  for (const existing of existingRows ?? []) {
    const metricKey = `${existing.brand_id}:${existing.metric_date}`;
    if (currentKeys.has(metricKey)) continue;
    metrics.push(
      emptyMetric({
        brandId: existing.brand_id,
        date: existing.metric_date,
        source,
        dataset,
        timestamp,
      })
    );
  }

  for (let index = 0; index < metrics.length; index += 500) {
    const batch = metrics.slice(index, index + 500);
    if (batch.length === 0) continue;
    const { error } = await supabase
      .from("marketing_daily_metrics")
      .upsert(batch, {
        onConflict: "brand_id,metric_date,source_key",
      });
    if (error) throw error;
  }
}

async function reconcileTreatmentPerformanceMetrics(
  source: DataSourceRow,
  metrics: TreatmentPerformanceMetricUpsert[]
) {
  const supabase = createSupabaseAdminClient();
  const syncRunId = randomUUID();
  const rows = metrics.map((metric) => ({
    ...metric,
    sync_run_id: syncRunId,
  }));

  for (let index = 0; index < rows.length; index += 500) {
    const batch = rows.slice(index, index + 500);
    const { error } = await supabase
      .from("marketing_treatment_performance_daily")
      .upsert(batch, {
        onConflict:
          "data_source_id,metric_date,metric_kind,dimension_key",
      });
    if (error) throw error;
  }

  let deleteQuery = supabase
    .from("marketing_treatment_performance_daily")
    .delete()
    .eq("data_source_id", source.id);
  if (rows.length > 0) {
    deleteQuery = deleteQuery.neq("sync_run_id", syncRunId);
  }
  const { error: staleDeleteError } = await deleteQuery;
  if (staleDeleteError) throw staleDeleteError;
}

function safeErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) {
    return error.message.slice(0, 240);
  }
  return "Google Sheet 同步失敗。";
}

function wasManagedReadTimeout(summary: unknown): summary is string {
  return typeof summary === "string" && /^Google Sheet 讀取逾時/.test(summary);
}

export async function syncMarketingDataSource(
  dataSourceId: string,
  options: { actorIdentifier?: string; allowAttendanceFallback?: boolean;
    attendanceRetrySignal?: AbortSignal;
    manualArrivalBootstrap?: { expectedLastSuccessAt: string | null; arrivalOnly?: boolean } } = {}
): Promise<MarketingSyncResult> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("marketing_data_sources")
    .select(
      "id,brand_id,display_name,provider_key,status,configuration,provides_metrics,last_sync_at,last_success_at,last_error_summary"
    )
    .eq("id", dataSourceId)
    .single();
  if (error || !data) {
    return {
      ok: false,
      sourceId: dataSourceId,
      sourceName: "未找到資料來源",
      dataset: "unknown",
      metricRows: 0,
      analysisRows: 0,
      message: "找不到指定資料來源。",
    };
  }

  const source = data as DataSourceRow;
  const configuration = source.configuration ?? {};
  const managedLeadSource = source.provider_key === "google_sheets" &&
    configuration.dataset === "lead_funnel" && configuration.sourceProfile === MANAGED_LEAD_SOURCE_PROFILE;
  if (options.manualArrivalBootstrap && !managedLeadSource) {
    return {
      ok: false, sourceId: source.id, sourceName: source.display_name, dataset: "unknown",
      metricRows: 0, analysisRows: 0,
      message: "未能核實首次到店數據同步來源。", failureReason: "managed_configuration",
    };
  }
  const priorTimeout = wasManagedReadTimeout(source.last_error_summary) ? source.last_error_summary : null;
  const arrivalOnlyWatermark = options.manualArrivalBootstrap?.arrivalOnly
    ? options.manualArrivalBootstrap.expectedLastSuccessAt
    : options.allowAttendanceFallback && managedLeadSource && priorTimeout ? source.last_success_at ?? null : null;
  if (options.attendanceRetrySignal && !arrivalOnlyWatermark) {
    return { ok: false, sourceId: source.id, sourceName: source.display_name, dataset: sourceDataset(configuration),
      metricRows: 0, analysisRows: 0, message: "未有可沿用嘅已核實 Lead 數據。今次未發布到店數據。", failureReason: "managed_read_timeout" };
  }
  let dataset = "unknown";
  const startedAt = new Date().toISOString();
  const trace: SyncTrace = { phase: "configuration", readAttempts: [] };
  let audit: LeadAuditCaptureResult | null = null;
  let auditSnapshotAttempted = false;
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  let claim = supabase
    .from("marketing_data_sources")
    .update({
      status: "syncing",
      last_sync_at: startedAt,
      last_error_summary: null,
      updated_at: startedAt,
    })
    .eq("id", source.id)
    .neq("status", "paused")
    .or(
      `status.neq.syncing,last_sync_at.is.null,last_sync_at.lt.${staleBefore}`
    );
  if (options.manualArrivalBootstrap || arrivalOnlyWatermark) {
    // The source may publish in the gap between the first marker check and
    // this lease. Only claim the same source and publication watermark.
    const expectedLastSuccessAt = options.manualArrivalBootstrap ? options.manualArrivalBootstrap.expectedLastSuccessAt : arrivalOnlyWatermark;
    claim = claim.eq("provider_key", "google_sheets")
      .eq("configuration->>dataset", "lead_funnel")
      .eq("configuration->>sourceProfile", MANAGED_LEAD_SOURCE_PROFILE);
    claim = expectedLastSuccessAt === null ? claim.is("last_success_at", null) : claim.eq("last_success_at", expectedLastSuccessAt);
    if (arrivalOnlyWatermark && priorTimeout) claim = claim.eq("last_error_summary", priorTimeout);
  }
  const { data: claimedSource, error: claimError } = await claim.select("id").maybeSingle();

  if (claimError) {
    return {
      ok: false,
      sourceId: source.id,
      sourceName: source.display_name,
      dataset,
      metricRows: 0,
      analysisRows: 0,
      message: "未能鎖定同步工作，請稍後再試。",
      failureReason: "sync_claim_failed",
    };
  }
  if (!claimedSource) {
    return {
      ok: false,
      sourceId: source.id,
      sourceName: source.display_name,
      dataset,
      metricRows: 0,
      analysisRows: 0,
      message:
        source.status === "paused"
          ? "資料來源已暫停。"
          : "另一輪同步正在進行中，請稍後再試。",
      failureReason: source.status === "paused" ? "paused" : "sync_busy",
    };
  }

  try {
    if (source.provider_key !== "google_sheets") {
      throw new Error("呢個同步器只支援 Google Sheets 資料來源。");
    }
    if (source.status === "paused") {
      throw new Error("資料來源已暫停，請先重新啟用。");
    }
    dataset = sourceDataset(configuration);
    const { data: brandData, error: brandError } = await supabase
      .from("brands")
      .select("id,name,slug")
      .order("name", { ascending: true });
    if (brandError) throw brandError;
    const brands = (brandData ?? []) as BrandRow[];
    if (arrivalOnlyWatermark) {
      const lastSuccessAt = arrivalOnlyWatermark;
      const context = { dataSourceId: source.id, configuration, brands };
      let projection: ManualArrivalDashboardProjection | undefined;
      if (priorTimeout || !options.manualArrivalBootstrap || !await hasPublishedManualArrivalDashboard(source.id, lastSuccessAt)) {
        trace.phase = "google_read";
        const [table, saved] = await Promise.all([
          readLiveManualArrivalDashboardTable(configuration, { signal: options.attendanceRetrySignal }),
          readPublishedLeadDashboardSnapshot({ ...context, lastSuccessAt }),
        ]);
        trace.phase = "projection_validation";
        projection = parseManualArrivalDashboard({ ...table, brands,
          brandAliases: stringRecord(configuration.brandAliases), leadGroups: saved.groups });
        trace.phase = "snapshot_publication";
        audit = await deferLeadSheetAuditForDashboard({ dataSourceId: source.id, startedAt, actorIdentifier: options.actorIdentifier });
        auditSnapshotAttempted = true;
        await publishLeadDashboardSnapshot({ ...context, startedAt, runId: audit.runId,
          completedAt: new Date().toISOString(), capturedAt: table.readAt,
          manualArrivalDashboard: projection, arrivalOnly: { lastSuccessAt } });
      }
      trace.phase = "source_completion";
      const finishedAt = new Date().toISOString();
      const { data: finished, error: finishError } = await supabase.from("marketing_data_sources")
        .update({ status: "warning", last_sync_at: finishedAt, updated_at: finishedAt, last_error_summary: null })
        .eq("id", source.id).eq("status", "syncing").eq("last_sync_at", startedAt).eq("last_success_at", lastSuccessAt)
        .select("id").single();
      if (finishError || !finished) throw finishError || new Error("到店紀錄已核對，資料來源同步鎖需要重新確認。");
      if (projection) {
        try {
          await supabase.from("marketing_command_center_audit").insert({
            actor_email: options.actorIdentifier || "google_sheets_sync",
            action: "data_source.synced", entity_type: "marketing_data_source", entity_id: source.id, brand_id: source.brand_id,
            after_json: { dataset, metricRows: 0, treatmentMetricRows: 0, scope: "manual_arrival_only",
              manualArrivalDashboard: { diagnostics: projection.diagnostics,
                currentMonth: currentMonthArrivalTotals(projection, getHkMonthContext().today) },
              auditRunId: audit?.runId ?? null },
          });
        } catch {
          console.warn("marketing_sync_completion_log_unavailable");
        }
      }
      return { ok: true, sourceId: source.id, sourceName: source.display_name, dataset,
        metricRows: 0, analysisRows: 0, scope: "attendance_only", message: "到店紀錄已更新，Lead／Book 沿用上次核實數據。" };
    }
    const throughDate = getHkMonthContext().throughDate;
    let metrics: DailyMetricUpsert[];
    let treatmentMetrics: TreatmentPerformanceMetricUpsert[] = [];
    let diagnostics: LeadSheetPerformanceDiagnostics | null = null;
    let dashboardGroups: ParsedLeadSheetGroups | null = null;
    let manualArrivalDashboard: ManualArrivalDashboardProjection | undefined;
    let capturedAt = startedAt;
    if (dataset === "daily_spend") {
      metrics = await collectDailySpendMetrics(
        source,
        configuration,
        throughDate
      );
    } else {
      const leadFunnel = await collectLeadFunnelMetrics(
        source,
        configuration,
        brands,
        throughDate,
        {
          actorIdentifier: options.actorIdentifier,
          startedAt,
          trace,
          readOnlySource: Boolean(options.manualArrivalBootstrap),
        }
      );
      auditSnapshotAttempted = true;
      audit = leadFunnel.audit;
      metrics = leadFunnel.dailyMetrics;
      treatmentMetrics = leadFunnel.treatmentMetrics;
      diagnostics = leadFunnel.diagnostics;
      dashboardGroups = leadFunnel.dashboardGroups;
      manualArrivalDashboard = leadFunnel.manualArrivalDashboard;
      capturedAt = leadFunnel.capturedAt;
    }
    trace.phase = "daily_metrics";
    await reconcileMetrics(source, dataset, metrics);
    if (dataset === "lead_funnel") {
      trace.phase = "treatment_metrics";
      await reconcileTreatmentPerformanceMetrics(source, treatmentMetrics);
    }

    const completedAt = new Date().toISOString();
    const pendingBookingRows = diagnostics?.bookingRegistrationPendingRows ?? 0;
    const sourceStatus = pendingBookingRows > 0 || audit?.status === "failed" ? "warning" : "connected";
    if (dashboardGroups && audit) {
      trace.phase = "snapshot_publication";
      await publishLeadDashboardSnapshot({
        dataSourceId: source.id, runId: audit.runId, configuration, brands,
        startedAt, completedAt, capturedAt, completedThroughDate: throughDate, parsed: dashboardGroups,
        manualArrivalDashboard,
      });
    }
    trace.phase = "source_completion";
    const { data: updatedSource, error: sourceUpdateError } = await supabase
      .from("marketing_data_sources")
      .update({
        status: sourceStatus,
        last_sync_at: completedAt,
        last_success_at: completedAt,
        last_error_summary: null,
        updated_at: completedAt,
      })
      .eq("id", source.id)
      .eq("status", "syncing").eq("last_sync_at", startedAt)
      .select("id").single();
    if (sourceUpdateError || !updatedSource) throw sourceUpdateError || new Error("同步鎖已更新，請核對最新同步狀態。");

    // A completion-log transport failure must not turn an already published,
    // validated snapshot into an apparent failed refresh.
    try {
      await supabase.from("marketing_command_center_audit").insert({
        actor_email: options.actorIdentifier || "google_sheets_sync",
        action: "data_source.synced",
        entity_type: "marketing_data_source",
        entity_id: source.id,
        brand_id: source.brand_id,
        after_json: {
          dataset,
          metricRows: metrics.length,
          treatmentMetricRows: treatmentMetrics.length,
          throughDate,
          diagnostics,
          ...(manualArrivalDashboard ? { manualArrivalDashboard: {
            diagnostics: manualArrivalDashboard.diagnostics,
            currentMonth: currentMonthArrivalTotals(manualArrivalDashboard, getHkMonthContext().today),
          } } : {}),
          auditRunId: audit?.runId ?? null,
          auditStatus: audit?.status ?? null,
          auditOpenAlerts: audit?.openAlerts ?? 0,
        },
      });
    } catch {
      console.warn("marketing_sync_completion_log_unavailable");
    }

    console.info("marketing_sync_completed", { sourceId: source.id, elapsedMs: Date.now() - Date.parse(startedAt), readAttempts: trace.readAttempts });
    return {
      ok: true,
      sourceId: source.id,
      sourceName: source.display_name,
      dataset,
      metricRows: metrics.length,
      analysisRows: treatmentMetrics.length,
      auditRunId: audit?.runId ?? null,
      auditStatus: audit?.status ?? null,
      auditOpenAlerts: audit?.openAlerts ?? 0,
      ...(pendingBookingRows > 0 ? { bookingRegistration: { total: pendingBookingRows, locations: [] } } : {}),
      message:
        dataset === "lead_funnel"
          ? `同步完成，共更新 ${metrics.length} 個每日指標及 ${treatmentMetrics.length} 個療程成效組合。`
          : `同步完成，共更新 ${metrics.length} 個每日指標。`,
    };
  } catch (syncError) {
    const diagnostic = { ...leadSheetFailureDiagnostic(syncError), phase: trace.phase,
      elapsedMs: Date.now() - Date.parse(startedAt), readAttempts: trace.readAttempts };
    console.error("marketing_sync_failed", { sourceId: source.id, ...diagnostic });
    const message = safeErrorMessage(syncError);
    const failedAt = new Date().toISOString();
    if (dataset === "lead_funnel" && !auditSnapshotAttempted) {
      await recordLeadSheetAuditFailure({
        dataSourceId: source.id,
        actorIdentifier: options.actorIdentifier,
        startedAt,
        error: syncError,
        diagnostic,
      });
    }
    await supabase
      .from("marketing_data_sources")
      .update({
        status: "error",
        last_sync_at: failedAt,
        last_error_summary: message,
        updated_at: failedAt,
      })
      .eq("id", source.id)
      .eq("status", "syncing")
      .eq("last_sync_at", startedAt);
    return {
      ok: false,
      sourceId: source.id,
      sourceName: source.display_name,
      dataset,
      metricRows: 0,
      analysisRows: 0,
      auditRunId: audit?.runId ?? null,
      auditStatus: audit?.status ?? null,
      auditOpenAlerts: audit?.openAlerts ?? 0,
      message,
      failureReason: diagnostic.reason,
      ...(arrivalOnlyWatermark ? { scope: "attendance_only" } : {}),
      ...(syncError instanceof BookingRegistrationError ? { bookingRegistration: { total: syncError.counts.pendingSourceIds, locations: syncError.locations } } : {}),
    };
  }
}

export async function syncAllMarketingGoogleSheets(
  options: { actorIdentifier?: string; purpose?: "manual" | "scheduled" } = {}
) {
  const supabase = createSupabaseAdminClient();
  let query = supabase
    .from("marketing_data_sources")
    .select("id")
    .eq("provider_key", "google_sheets")
    .eq("configuration->>dataset", "lead_funnel")
    .neq("status", "paused")
    .limit(50);
  // Managed CS Lead data changes only on an explicit authorized operation.
  // Keep the scheduled route for other configured funnel sources.
  if (options.purpose === "scheduled") {
    query = query.or(`configuration->>sourceProfile.is.null,configuration->>sourceProfile.neq.${MANAGED_LEAD_SOURCE_PROFILE}`);
  }
  const { data, error } = await query;
  if (error) throw error;

  return Promise.all((data ?? []).map(async (source) => {
    const allowAttendanceFallback = options.purpose === "manual";
    const syncOptions = { actorIdentifier: options.actorIdentifier, allowAttendanceFallback };
    const startedAt = Date.now();
    const result = await syncMarketingDataSource(source.id, syncOptions);
    const remainingMs = 150_000 - (Date.now() - startedAt);
    if (!allowAttendanceFallback || result.ok || result.scope === "attendance_only" ||
        result.dataset !== "lead_funnel" || result.failureReason !== "managed_read_timeout" || remainingMs <= 0) return result;
    return syncMarketingDataSource(source.id, { ...syncOptions, attendanceRetrySignal: AbortSignal.timeout(remainingMs) });
  }));
}

/** Bootstrap attendance or recover it following a managed read timeout. */
export async function syncManagedManualArrivalDashboardOnce(): Promise<MarketingSyncResult | null> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase.from("marketing_data_sources")
    .select("id,last_success_at,last_error_summary")
    .eq("provider_key", "google_sheets")
    .eq("configuration->>dataset", "lead_funnel")
    .eq("configuration->>sourceProfile", MANAGED_LEAD_SOURCE_PROFILE)
    .neq("status", "paused")
    .limit(2);
  if (error) throw error;
  if (data?.length !== 1) return null;
  const source = data[0];
  const recoverAttendance = !!source.last_success_at && wasManagedReadTimeout(source.last_error_summary);
  if (!recoverAttendance && await hasPublishedManualArrivalDashboard(source.id, source.last_success_at)) return null;
  return syncMarketingDataSource(source.id, {
    actorIdentifier: "google_sheets_arrival_bootstrap",
    manualArrivalBootstrap: { expectedLastSuccessAt: source.last_success_at,
      arrivalOnly: recoverAttendance },
  });
}

import "server-only";
import { buildAppointmentStatusSummary, unavailableAppointmentStatuses, type AppointmentStatusSummary } from "@/lib/marketing/appointmentStatusSummary";

import { readPublishedLeadDashboardSnapshot } from "@/lib/marketing/leadDashboardSnapshotStore";
import {
  buildLeadSheetGroups,
  normalizeGoogleSheetBrandKey,
  type LeadSheetPerformanceDiagnostics,
  type LeadSheetTreatmentAlias,
  type SheetBrandReference,
} from "@/lib/marketing/googleSheetsMetricParser";
import {
  buildLeadDashboardTrend,
  buildLeadDashboardModel,
  MANUAL_ARRIVAL_DASHBOARD_START,
  projectDashboardAttendance,
  type LeadDashboardFilters,
  type LeadDashboardModel,
} from "@/lib/marketing/leadDashboardMath";
import { getOperationalAnnotations } from "@/lib/marketing/operationalAnnotationStore";
import type { PerformanceTrendSeries } from "@/lib/marketing/performanceTrend";
import { normalizeLeadDashboardFilters } from "@/lib/marketing/leadDashboardFilters";
import {
  calculatePerformanceCostSummary,
  type DailySpendFact,
  type PerformanceCostSummary,
} from "@/lib/marketing/performanceCostMath";
import { fetchDailySpendFacts } from "@/lib/marketing/performanceCosts";
import {
  brandIdsForScope,
  brandsForScope,
} from "@/lib/marketing/brandScope";
import {
  LEAD_ACCOUNTS,
  brandIdsForLeadAccount,
  leadAccountColor,
  mapSpendFactsToLeadAccounts,
} from "@/lib/marketing/leadAccountScope";
import type { InternalAccessContext } from "@/lib/security/internalAccess";
import { getCurrentInternalAccess } from "@/lib/security/internalAccessServer";
import {
  createSupabaseAdminClient,
  hasSupabaseAdminEnv,
} from "@/lib/supabase/admin";

type LeadDashboardSource = {
  id: string;
  display_name: string;
  status: string;
  last_success_at: string | null;
  configuration: Record<string, unknown>;
};

type BrandRow = SheetBrandReference & {
  primary_color: string | null;
};

export type LeadDashboardSnapshot = LeadDashboardModel & {
  appointmentStatuses: AppointmentStatusSummary;
  filters: LeadDashboardFilters;
  costs: PerformanceCostSummary;
  sourceName: string;
  sourceStatus: string;
  lastSuccessAt: string | null;
  loadedAt: string | null;
  brandColors: Record<string, string>;
  diagnostics: LeadSheetPerformanceDiagnostics;
  warnings: string[];
  live: boolean;
  treatmentFilterUnavailable?: true;
  trendSeries: PerformanceTrendSeries[];
};

function costSummaryForModel(input: {
  model: LeadDashboardModel;
  filters: LeadDashboardFilters;
  brands: BrandRow[];
  spendFacts: DailySpendFact[];
}) {
  let selectedBrandIds = brandIdsForLeadAccount(
    input.brands,
    input.filters.accountId,
    "spend"
  );
  if (input.filters.brandId) {
    const brandScope = new Set(
      brandIdsForScope(input.brands, input.filters.brandId)
    );
    selectedBrandIds = selectedBrandIds.filter((id) => brandScope.has(id));
  }
  return calculatePerformanceCostSummary({
    spendFacts: input.spendFacts,
    selectedBrandIds,
    leads: input.model.totals.leads,
    bookings: input.model.totals.bookings,
    shows: input.model.totals.shows,
    attributable: !input.filters.treatment,
  });
}

function firstString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function treatmentAliases(value: unknown): LeadSheetTreatmentAlias[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const label = firstString(row.label);
    const brand = firstString(row.brand) || null;
    const keywords = Array.isArray(row.keywords)
      ? row.keywords.map(firstString).filter(Boolean)
      : [];
    return label && keywords.length > 0 ? [{ label, brand, keywords }] : [];
  });
}

function emptyDiagnostics(): LeadSheetPerformanceDiagnostics {
  return {
    sourceRows: 0,
    acceptedRows: 0,
    unknownBrandRows: 0,
    invalidCreatedDateRows: 0,
    invalidShowDateRows: 0,
    invalidAppointmentDateRows: 0,
    uncategorizedTreatmentRows: 0,
  };
}

function fixtureData(filters: LeadDashboardFilters): LeadDashboardSnapshot {
  const brands: BrandRow[] = [
    {
      id: "alyssa-brand",
      name: "Alyssa",
      slug: "alyssa",
      primary_color: "#5a2348",
    },
    {
      id: "am-brand",
      name: "AM",
      slug: "am",
      primary_color: "#9f617d",
    },
    {
      id: "ib-brand",
      name: "Ineffable Beauty",
      slug: "ineffable",
      primary_color: "#69c7e8",
    },
    {
      id: "gos-brand",
      name: "GOS Beauty",
      slug: "gos-beauty",
      primary_color: "#e79245",
    },
  ];
  const rows = [
    [
      filters.startDate,
      "Alyssa Aesthetics",
      "Alyssa Aesthetics",
      "91234567",
      "lead-1",
      "$988 Facelift",
      "Facebook Lead Form",
      "Facelift-yanyan-lead-form",
      "已預約",
      filters.startDate,
      "14:00",
      "",
      "尖沙咀",
      "等待到店",
    ],
    [
      filters.startDate,
      "Alyssa Aesthetics",
      "Alyssa Aesthetics",
      "91234567",
      "lead-2",
      "$988 Facelift",
      "Facebook Lead Form",
      "Facelift-yanyan-lead-form",
      "已到店",
      filters.startDate,
      "14:00",
      filters.startDate,
      "尖沙咀",
      "",
    ],
    [
      filters.startDate,
      "Ineffable Beauty",
      "Ineffable",
      "92345678",
      "lead-3",
      "$388 柔清舒敏護理",
      "WhatsApp 廣告",
      "CTWA / 手動新增",
      "no show",
      filters.startDate,
      "16:00",
      "",
      "銅鑼灣",
      "再跟進",
    ],
  ];
  const headers = [
    "Created At",
    "品牌",
    "Account",
    "電話",
    "lead_key",
    "療程項目",
    "來源",
    "Campaign / 廣告",
    "跟進狀態",
    "預約日期",
    "預約時間",
    "確認到店日期",
    "分店",
    "CS Remark",
  ];
  const parsed = buildLeadSheetGroups({
    headers,
    rows,
    brands,
    sourceBrandId: null,
    brandAliases: {
      "Alyssa Aesthetics": "alyssa",
      "Aesthetics Medical": "aesthetics",
    },
    appsScriptContract: false,
    dedupeByIdentity: true,
  });
  const model = buildLeadDashboardModel({
    groups: parsed.groups,
    brands,
    filters,
  });
  const spendFacts: DailySpendFact[] = [
    { brandId: "alyssa-brand", spendDate: filters.startDate, amount: 1_200 },
    { brandId: "ib-brand", spendDate: filters.startDate, amount: 600 },
  ];
  const brandColors = {
    ...Object.fromEntries(
      brands.map((brand) => [brand.id, brand.primary_color || "#5a2348"])
    ),
    ...Object.fromEntries(
      LEAD_ACCOUNTS.map((account) => [
        account.id,
        account.color || leadAccountColor(account.id),
      ])
    ),
  };
  const annotations = [
    {
      id: "dashboard-fixture-annotation",
      date: filters.startDate,
      title: "DEP Reels 上線",
      itemType: "post",
      channel: "IG",
      status: "published",
      brandId: "alyssa-brand",
      brandName: "Alyssa",
      brandColor: "#5a2348",
      treatmentId: null,
      treatmentLabel: null,
      notes: "素材及投放同日上線",
    },
  ];
  return {
    ...model,
    appointmentStatuses: unavailableAppointmentStatuses(),
    filters,
    costs: costSummaryForModel({ model, filters, brands, spendFacts }),
    sourceName: "Alyssa Workspace Lead Funnel",
    sourceStatus: "connected",
    lastSuccessAt: new Date().toISOString(),
    loadedAt: new Date().toISOString(),
    brandColors,
    trendSeries: buildLeadDashboardTrend({
      groups: parsed.groups,
      filters,
      brands,
      brandColors,
      annotations,
      spendFacts: mapSpendFactsToLeadAccounts(spendFacts, brands),
      costAttributable: !filters.treatment,
    }),
    diagnostics: parsed.diagnostics,
    warnings: [],
    live: true,
  };
}

function emptySnapshot(
  filters: LeadDashboardFilters,
  warning: string,
  source?: LeadDashboardSource | null
): LeadDashboardSnapshot {
  const model = buildLeadDashboardModel({
    groups: [],
    brands: [],
    filters,
  });
  return {
    ...model,
    appointmentStatuses: unavailableAppointmentStatuses(),
    filters,
    costs: costSummaryForModel({
      model,
      filters,
      brands: [],
      spendFacts: [],
    }),
    sourceName: source?.display_name || "Lead Sheet",
    sourceStatus: source?.status || "draft",
    lastSuccessAt: source?.last_success_at || null,
    loadedAt: null,
    brandColors: {},
    diagnostics: emptyDiagnostics(),
    warnings: [warning],
    live: false,
    trendSeries: [],
  };
}

export async function getLeadDashboardSnapshot(
  requestedFilters: Parameters<typeof normalizeLeadDashboardFilters>[0],
  providedAccess?: InternalAccessContext,
  appointmentFilters?: { source?: string; campaign?: string }
): Promise<LeadDashboardSnapshot> {
  const filters = normalizeLeadDashboardFilters(requestedFilters);
  if (!hasSupabaseAdminEnv()) {
    return process.env.ALYSSA_E2E_FIXTURES === "1"
      ? fixtureData(filters)
      : emptySnapshot(filters, "正式 Lead 資料層尚未連接。");
  }

  const access = providedAccess ?? (await getCurrentInternalAccess());
  if (access.source !== "supabase_auth" && access.source !== "shared_password") {
    return emptySnapshot(filters, "請先登入，以讀取已儲存 Lead 資料。");
  }
  const allowedBrandIds =
    access.source === "supabase_auth" && access.accessLevel !== "master"
      ? access.brandIds ?? []
      : null;
  if (allowedBrandIds !== null && allowedBrandIds.length === 0) {
    return emptySnapshot(filters, "你目前未獲分配任何品牌嘅 Dashboard 權限。");
  }

  try {
    const supabase = createSupabaseAdminClient();
    const warnings: string[] = [];
    const spendResult = fetchDailySpendFacts({
      startDate: filters.startDate,
      endDate: filters.endDate,
      allowedBrandIds,
    }).then(
      (facts) => ({ ok: true as const, facts }),
      () => ({ ok: false as const, facts: [] as DailySpendFact[] })
    );
    const [sourceResult, brandsResult] = await Promise.all([
      supabase
        .from("marketing_data_sources")
        .select("id,display_name,status,last_success_at,configuration")
        .eq("provider_key", "google_sheets")
        .eq("configuration->>sourceProfile", "alyssa_workspace_lead_funnel")
        .neq("status", "paused")
        .maybeSingle(),
      supabase
        .from("brands")
        .select("id,name,slug,primary_color")
        .order("name", { ascending: true }),
    ]);
    if (sourceResult.error) throw sourceResult.error;
    if (brandsResult.error) throw brandsResult.error;
    const source = (sourceResult.data as LeadDashboardSource | null) ?? null;
    if (!source) {
      return emptySnapshot(filters, "未找到正式 Lead Funnel 資料來源。");
    }
    const brands = (brandsResult.data ?? []) as BrandRow[];
    const allowedBrandIdSet =
      allowedBrandIds === null ? null : new Set(allowedBrandIds);
    const visibleBrands = brands.filter(
      (brand) => !allowedBrandIdSet || allowedBrandIdSet.has(brand.id)
    );
    const aliases = treatmentAliases(source.configuration.treatmentAliases);
    const parsed = await readPublishedLeadDashboardSnapshot({
      dataSourceId: source.id, configuration: source.configuration, brands,
      lastSuccessAt: source.last_success_at,
    });
    const dashboardGroups = projectDashboardAttendance(parsed.groups, parsed.manualArrivalDashboard?.facts);
    const accountBrandIds = new Set(
      brandIdsForLeadAccount(visibleBrands, filters.accountId, "permission")
    );
    const accountBrands = filters.accountId
      ? visibleBrands.filter((brand) => accountBrandIds.has(brand.id))
      : visibleBrands;
    const reportingBrands = filters.accountId
      ? brandsForScope(accountBrands, filters.brandId)
      : accountBrands;
    const visibleBrandKeys = new Set(
      reportingBrands.flatMap((brand) => [
        normalizeGoogleSheetBrandKey(brand.name),
        normalizeGoogleSheetBrandKey(brand.slug),
      ])
    );
    const model = buildLeadDashboardModel({
      groups: dashboardGroups,
      brands,
      filters,
      allowedBrandIds,
      treatmentLabels: aliases
        .filter(
          (alias) =>
            !alias.brand ||
            visibleBrandKeys.has(normalizeGoogleSheetBrandKey(alias.brand))
        )
        .map((alias) => alias.label),
    });
    const brandColors = {
      ...Object.fromEntries(
        visibleBrands.map((brand) => [
          brand.id,
          brand.primary_color || "#5a2348",
        ])
      ),
      ...Object.fromEntries(
        LEAD_ACCOUNTS.map((account) => [account.id, account.color])
      ),
    };
    const annotationsRead = getOperationalAnnotations({
      startDate: filters.startDate,
      endDate: filters.endDate,
      brands: reportingBrands.map((brand) => ({
        id: brand.id,
        name: brand.name,
        color: brand.primary_color || "#5a2348",
      })),
    }).catch(() => {
      warnings.push("營銷活動標記暫時未能讀取。");
      return [];
    });
    const [{ ok: spendReady, facts: spendFacts }, annotations] = await Promise.all([
      spendResult,
      annotationsRead,
    ]);
    if (!spendReady) warnings.push("廣告費暫時未能讀取。Lead、預約及到店資料仍可查看。");
    if (source.status === "syncing") warnings.push("Lead Sheet 更新進行中，以下顯示最近一次已發布嘅資料。");
    if (source.status === "error") warnings.push("最新一輪 Lead Sheet 更新未完成，以下顯示最近一次已發布嘅資料。");
    if (parsed.rowAuditDeferred) warnings.push("Lead 數據已更新，詳細行記錄留待下次同步保存。");
    if ((!parsed.manualArrivalDashboard || parsed.manualArrivalProjectionCurrent === false) && filters.endDate >= MANUAL_ARRIVAL_DASHBOARD_START) {
      warnings.push("到店紀錄會喺下一次成功同步後更新，而家顯示上一版已發布數字。");
    }
    if (parsed.attendanceOnly && parsed.manualArrivalCapturedAt) {
      const time = new Intl.DateTimeFormat("zh-HK", { timeZone: "Asia/Hong_Kong", month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(parsed.manualArrivalCapturedAt));
      warnings.push(`到店紀錄已更新至 ${time}（香港時間）。Lead／Book 沿用上次核實數據。`);
    }
    const rawTreatmentLabels = filters.endDate >= MANUAL_ARRIVAL_DASHBOARD_START &&
      parsed.manualArrivalDashboard?.treatmentClassification === "raw_treatment_fallback";
    const treatmentFilterUnavailable = rawTreatmentLabels && Boolean(filters.treatment);
    if (rawTreatmentLabels) {
      warnings.push(treatmentFilterUnavailable
        ? "到店療程分類未能核實。請選「全部療程」查看已核實嘅到店總數。"
        : "到店紀錄暫按原表療程名稱顯示。療程分類仍待核實。");
    }
    const pendingRegistrationRows = parsed.diagnostics.bookingRegistrationPendingRows ?? 0;
    if (pendingRegistrationRows > 0) {
      warnings.push(`${pendingRegistrationRows} 行預約身份待登記。相關 Lead 仍有計入，未核實嘅預約暫未計入。`);
    }
    if (parsed.diagnostics.unknownBrandRows > 0) {
      warnings.push(
        `${parsed.diagnostics.unknownBrandRows} 行品牌未能對應，暫未計入 Dashboard。`
      );
    }
    if (parsed.diagnostics.invalidCreatedDateRows > 0) {
      warnings.push(
        `${parsed.diagnostics.invalidCreatedDateRows} 行 Created At 無效，Lead 暫未計入；Book 仍按最後更新日期。`
      );
    }

    return {
      ...model,
      appointmentStatuses: buildAppointmentStatusSummary({ groups: parsed.groups, brands, filters, allowedBrandIds, projectionVersion: parsed.appointmentStatusProjection,
        source: appointmentFilters?.source, campaign: appointmentFilters?.campaign }),
      filters,
      costs: costSummaryForModel({
        model,
        filters,
        brands: visibleBrands,
        spendFacts,
      }),
      sourceName: source.display_name,
      sourceStatus: source.status,
      lastSuccessAt: parsed.loadedAt,
      loadedAt: parsed.loadedAt,
      brandColors,
      trendSeries: buildLeadDashboardTrend({
        groups: dashboardGroups,
        filters,
        brands: visibleBrands,
        brandColors,
        annotations,
        spendFacts: mapSpendFactsToLeadAccounts(spendFacts, brands),
        costAttributable: !filters.treatment,
      }),
      diagnostics: parsed.diagnostics,
      warnings,
      live: !treatmentFilterUnavailable,
      ...(treatmentFilterUnavailable ? { treatmentFilterUnavailable: true } : {}),
    };
  } catch (error) {
    console.warn("lead_dashboard_saved_read_failed", {
      code:
        error && typeof error === "object" && "code" in error
          ? String(error.code)
          : "unknown",
      message: error instanceof Error ? error.message : "unknown",
    });
    return emptySnapshot(
      filters,
      error instanceof Error
        ? error.message
        : "Lead Dashboard 暫時未能讀取，請稍後再試。"
    );
  }
}

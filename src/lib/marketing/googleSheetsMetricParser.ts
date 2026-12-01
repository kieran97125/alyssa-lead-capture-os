import { sheetPartnerKind } from "@/lib/acquisition/partnerPromotion";
import { applyLeadPendingAppointmentAuthority, bookingRegistrationPending, registeredAppointmentStatusRows, type LeadPendingAppointmentAuthority } from "@/lib/marketing/leadPendingAppointmentAuthority";
import { applyLeadArrivalOutcomeAuthority, arrivalOutcomeAuthorityError, type LeadArrivalOutcomeAuthority } from "@/lib/marketing/leadArrivalOutcomeAuthority";
import type { LeadFunnelEventLedgerTable } from "@/lib/marketing/leadFunnelEventLedger";
import { resolveLeadAccount } from "@/lib/marketing/leadAccountScope";

export const LEAD_SHEET_METRIC_CONTRACT_VERSION = "lead-sheet-column-dates-v1";

export type SheetBrandReference = {
  id: string;
  name: string;
  slug: string;
};

export type ParsedDailySpendMetric = {
  brandId: string;
  date: string;
  spend: number;
};

export type ParsedLeadFunnelMetric = {
  brandId: string;
  date: string;
  leads: number;
  bookings: number;
  shows: number;
};

export type LeadSheetMetricKind =
  | "lead"
  | "book"
  | "show"
  | "no_show"
  | "pending_show";

export type LeadSheetTreatmentAlias = {
  label: string;
  keywords: string[];
  brand?: string | null;
};

export type ParsedLeadSheetMetricFact = {
  accountId: string;
  accountLabel: string;
  brandId: string;
  brandLabel: string;
  metricDate: string;
  metricKind: LeadSheetMetricKind;
  treatmentLabel: string;
  sourceLabel: string;
  campaignLabel: string;
  branchLabel: string;
  count: number;
};

export type LeadSheetPerformanceDiagnostics = {
  sourceRows: number;
  acceptedRows: number;
  unknownBrandRows: number;
  invalidCreatedDateRows: number;
  invalidShowDateRows: number;
  invalidAppointmentDateRows: number;
  uncategorizedTreatmentRows: number;
  /** Rows whose Lead is eligible but whose appointment requires native registration. */
  bookingRegistrationPendingRows?: number;
};

export type ParsedLeadSheetPerformance = ParsedLeadSheetGroups & {
  dailyMetrics: ParsedLeadFunnelMetric[];
  metricFacts: ParsedLeadSheetMetricFact[];
};

export type LeadSheetStatus = "lead" | "booked" | "show" | "no_show";

export type LeadSheetGroupRow = {
  rowNumber: number;
  lastUpdatedAt?: unknown;
  lastUpdatedDate?: string | null;
  createdAt: unknown;
  createdDate: string | null;
  status: LeadSheetStatus;
  appointmentDate: string | null;
  appointmentTime: string;
  confirmationDate: string | null;
  branchLabel: string;
  csRemark: string;
};

export type LeadPendingAppointment = { rowNumber: number; appointmentDate: string; brandId: string; brandLabel: string; treatmentLabel: string };

export type LeadBookDimensions = Pick<LeadPendingAppointment, "rowNumber" | "brandId" | "brandLabel" | "treatmentLabel">;

export type LeadAppointmentStatus = Pick<LeadPendingAppointment, "rowNumber" | "brandId" | "brandLabel" | "treatmentLabel"> & {
  status: "canceled" | "reschedule_requested";
  appointmentDate: string | null;
};

export type LeadSheetLeadGroup = {
  /** Undefined means an older saved snapshot; null means verified no current exception. */
  appointmentStatus?: LeadAppointmentStatus | null;
  pendingAppointment?: LeadPendingAppointment | null;
  key: string;
  accountId: string;
  accountLabel: string;
  brandId: string;
  brandLabel: string;
  treatmentLabel: string;
  sourceLabel: string;
  campaignLabel: string;
  branchLabel: string;
  firstTouchDate: string | null;
  usesStageDateContract: boolean;
  usesEventLedger: boolean;
  currentStatus: LeadSheetStatus;
  currentEventDate: string | null;
  currentRowNumber: number;
  bookDate: string | null;
  bookDateSource: "last_updated" | "legacy_created_at" | "event_ledger" | null;
  /** Undefined is a legacy saved snapshot; null is verified no qualifying Book. */
  bookDimensions?: LeadBookDimensions | null;
  showDate: string | null;
  noShowDate: string | null;
  pendingRowNumber: number | null;
  rows: LeadSheetGroupRow[];
};

export type ParsedLeadSheetGroups = {
  appointmentStatusProjection?: "current-appointment-v1";
  groups: LeadSheetLeadGroup[];
  diagnostics: LeadSheetPerformanceDiagnostics;
  bookingRegistrationPendingMasterRows?: number[];
};

export const leadSheetFieldKeys = [
  "lastUpdatedAt",
  "createdAt",
  "followStatus",
  "brand",
  "account",
  "branch",
  "offer",
  "treatment",
  "appointmentDate",
  "appointmentTime",
  "confirmationDate",
  "source",
  "campaign",
  "status",
  "showUp",
  "phone",
  "leadKey",
  "csRemark",
] as const;

export type LeadSheetFieldKey = (typeof leadSheetFieldKeys)[number];
export type LeadSheetColumnMap = Record<LeadSheetFieldKey, number>;

const BOOKING_STATUSES = new Set(["已預約", "已到店", "no show"]);
const MIN_SUPPORTED_SHEET_DATE = "2000-01-01";
const MAX_SUPPORTED_SHEET_DATE = "2100-12-31";

const LEAD_SHEET_HEADER_ALIASES: Record<LeadSheetFieldKey, string[]> = {
  lastUpdatedAt: [
    "最後更新日期",
    "Last Updated At",
    "Last Updated Date",
    "Booked At",
    "首次預約日期",
  ],
  createdAt: ["Created At", "created_at", "建立時間"],
  followStatus: ["跟進狀態", "Follow-up Status", "Follow Up Status"],
  brand: ["品牌", "Brand"],
  account: ["Account", "Omni Account", "Omni account"],
  branch: ["分店", "Branch"],
  offer: ["療程 / 優惠", "療程／優惠", "Treatment / Offer"],
  treatment: ["療程項目", "Treatment Item", "Treatment"],
  appointmentDate: ["預約日期", "Appointment Date"],
  appointmentTime: ["預約時間", "Appointment Time"],
  confirmationDate: [
    "確認到店日期",
    "Confirmed Show Date",
    "Confirmation Date",
  ],
  source: ["來源", "Source"],
  campaign: ["Campaign / 廣告", "Campaign／廣告", "Campaign / Ad"],
  status: ["Status", "狀態"],
  showUp: ["Show up", "Show Up", "Show-up", "到店"],
  phone: ["電話", "Tel No.", "Phone", "phone_number", "Tel"],
  leadKey: ["lead_key", "Lead Key", "leadKey"],
  csRemark: ["CS Remark", "Follow Up Remark", "Follow-up Remark", "備註"],
};

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function compactString(value: unknown) {
  return stringValue(value)
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeComparableText(value: unknown) {
  return compactString(value)
    .toLowerCase()
    .replace(/[／/]+/g, "/")
    .replace(/[\s_-]+/g, " ")
    .trim();
}

function numberValue(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const parsed = Number(value.replace(/[$,\s]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseGoogleSheetDate(value: unknown) {
  let parsedDate: string | null = null;

  if (typeof value === "number" && Number.isFinite(value)) {
    const day = Math.floor(value);
    // Reject invalid serials before constructing a Date (large finite values throw).
    if (day < 36526 || day > 73415) return null;
    const epoch = Date.UTC(1899, 11, 30);
    parsedDate = new Date(epoch + day * 86_400_000)
      .toISOString()
      .slice(0, 10);
  } else if (typeof value === "string") {
    const match = value.trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:$|\s|T)/);
    if (match) {
      parsedDate = `${match[1]}-${match[2].padStart(
        2,
        "0"
      )}-${match[3].padStart(2, "0")}`;
    }
  }

  if (
    !parsedDate ||
    parsedDate < MIN_SUPPORTED_SHEET_DATE ||
    parsedDate > MAX_SUPPORTED_SHEET_DATE
  ) {
    return null;
  }
  const calendarDate = new Date(`${parsedDate}T00:00:00.000Z`);
  if (
    Number.isNaN(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== parsedDate
  ) {
    return null;
  }
  return parsedDate;
}

export function normalizeGoogleSheetBrandKey(value: unknown) {
  return normalizeComparableText(value);
}

function normalizeHeader(value: unknown) {
  return normalizeComparableText(value).replace(/\s*\/\s*/g, "/");
}

export function resolveLeadSheetColumns(headers: unknown[]): LeadSheetColumnMap {
  const normalizedHeaders = headers.map(normalizeHeader);
  const resolved = Object.fromEntries(
    leadSheetFieldKeys.map((field) => {
      const aliases = LEAD_SHEET_HEADER_ALIASES[field].map(normalizeHeader);
      return [
        field,
        normalizedHeaders.findIndex((header) => aliases.includes(header)),
      ];
    })
  ) as LeadSheetColumnMap;

  const requiredFields: LeadSheetFieldKey[] = [
    "createdAt",
    "followStatus",
    "brand",
    "appointmentDate",
    "confirmationDate",
  ];
  const missing = requiredFields.filter((field) => resolved[field] < 0);
  if (resolved.treatment < 0 && resolved.offer < 0) {
    missing.push("treatment");
  }
  if (missing.length > 0) {
    const labels = missing.map(
      (field) => LEAD_SHEET_HEADER_ALIASES[field][0]
    );
    throw new Error(`Lead Sheet 缺少必要 header：${labels.join("、")}`);
  }

  return resolved;
}

function automaticBrandAliases(brand: SheetBrandReference) {
  const values = new Set([
    normalizeGoogleSheetBrandKey(brand.name),
    normalizeGoogleSheetBrandKey(brand.slug),
  ]);
  const withoutBeauty = normalizeGoogleSheetBrandKey(brand.name).replace(
    /\s+beauty$/i,
    ""
  );
  if (withoutBeauty) values.add(withoutBeauty);
  return Array.from(values).filter(Boolean);
}

export function buildGoogleSheetBrandLookup(
  brands: SheetBrandReference[],
  aliases: Record<string, string> = {}
) {
  const lookup = new Map<string, SheetBrandReference>();
  for (const brand of brands) {
    for (const alias of automaticBrandAliases(brand)) {
      lookup.set(alias, brand);
    }
  }
  for (const [alias, target] of Object.entries(aliases)) {
    const targetKey = normalizeGoogleSheetBrandKey(target);
    const brand =
      lookup.get(targetKey) ||
      brands.find(
        (item) =>
          normalizeGoogleSheetBrandKey(item.id) === targetKey ||
          normalizeGoogleSheetBrandKey(item.slug) === targetKey ||
          normalizeGoogleSheetBrandKey(item.name) === targetKey
      );
    if (brand) {
      lookup.set(normalizeGoogleSheetBrandKey(alias), brand);
    }
  }
  return lookup;
}

function normalizePrimaryLeadSheetStatus(value: unknown): LeadSheetStatus | null {
  const normalized = normalizeComparableText(value);
  if (!normalized) return null;
  if (["待跟進", "lead", "new lead", "未預約"].includes(normalized)) {
    return "lead";
  }
  if (
    ["已預約", "booked", "confirmed", "rescheduled", "requested"].includes(
      normalized
    )
  ) {
    return "booked";
  }
  if (
    [
      "已到店",
      "已完成",
      "完成療程",
      "show",
      "show up",
      "completed",
    ].includes(normalized)
  ) {
    return "show";
  }
  if (["no show", "noshow", "no-show", "未到店"].includes(normalized)) {
    return "no_show";
  }
  return null;
}

function normalizeLegacyLeadSheetStatus(input: {
  status?: unknown;
  showUp?: unknown;
}) {
  const joined = [input.status, input.showUp]
    .map(normalizeComparableText)
    .filter(Boolean)
    .join(" ");
  if (
    joined.includes("no show") ||
    joined.includes("noshow") ||
    joined.includes("no-show") ||
    joined.includes("未到店")
  ) {
    return "no_show" as const;
  }
  if (
    joined.includes("已到店") ||
    joined.includes("已完成") ||
    joined.includes("完成療程") ||
    joined === "show" ||
    joined.includes("show up") ||
    joined.includes("completed")
  ) {
    return "show" as const;
  }
  if (
    joined.includes("已預約") ||
    joined.includes("booked") ||
    joined.includes("confirmed") ||
    joined.includes("rescheduled") ||
    joined.includes("requested")
  ) {
    return "booked" as const;
  }
  return "lead" as const;
}

export function normalizeLeadSheetStatus(input: {
  followStatus: unknown;
  status?: unknown;
  showUp?: unknown;
}) {
  const followStatus = compactString(input.followStatus);

  // C 欄「跟進狀態」係唯一主要狀態來源。只有 C 真正空白，
  // 先會用 legacy Status / Show up 作兼容 fallback。
  if (followStatus) {
    return normalizePrimaryLeadSheetStatus(followStatus) ?? "lead";
  }
  return normalizeLegacyLeadSheetStatus(input);
}

function normalizeAppsScriptLeadSheetStatus(input: {
  followStatus: unknown;
  status?: unknown;
  showUp?: unknown;
}) {
  return normalizeLeadSheetStatus(input);
}

function matchingTreatmentAlias(input: {
  treatment: unknown;
  offer: unknown;
  campaign: unknown;
  aliases: LeadSheetTreatmentAlias[];
}) {
  const treatment = compactString(input.treatment);
  const offer = compactString(input.offer);
  const campaign = compactString(input.campaign);
  const haystack = normalizeComparableText(
    [treatment, offer, campaign].filter(Boolean).join(" ")
  );
  return input.aliases.find((rule) =>
    rule.keywords.some((keyword) => {
      const normalized = normalizeComparableText(keyword);
      return Boolean(normalized && haystack.includes(normalized));
    })
  );
}

function treatmentLabel(input: {
  treatment: unknown;
  offer: unknown;
  matchedAlias: LeadSheetTreatmentAlias | undefined;
  fallbackLabel?: string;
}) {
  const treatment = compactString(input.treatment);
  const offer = compactString(input.offer);
  if (input.matchedAlias?.label) {
    return compactString(input.matchedAlias.label).slice(0, 160);
  }

  const fallback = input.fallbackLabel || treatment || offer;
  return fallback ? fallback.slice(0, 160) : "未分類療程";
}

function defaultDimensionLabel(value: unknown, fallback: string) {
  return compactString(value).slice(0, 180) || fallback;
}

function phoneIdentity(value: unknown) {
  // UNFORMATTED_VALUE returns numeric Sheet phone cells as numbers. Preserve
  // those digits so operational groups join the ledger's brand + phone key,
  // rather than silently falling back to row identity and legacy KPI dates.
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) {
    return "";
  }
  const raw = typeof value === "number" ? String(value) : compactString(value);
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-8) : "";
}

function createdAtSortValue(value: unknown, rowNumber: number) {
  const raw = compactString(value);
  const date = parseGoogleSheetDate(value);
  if (date) {
    const timeMatch = raw.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    const seconds = typeof value === "number"
      ? Math.min(86_399, Math.floor((value - Math.floor(value)) * 86_400 + 0.00001))
      : timeMatch
        ? Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3] || 0)
        : 0;
    // Serial and string dates must share a sort representation; otherwise every
    // numeric date incorrectly precedes every ISO string regardless of day.
    return `${date}|${String(seconds).padStart(5, "0")}|${String(rowNumber).padStart(10, "0")}`;
  }
  return `9999-12-31|86399|${String(rowNumber).padStart(10, "0")}`;
}

function stageEventSortValue(row: LeadSheetGroupRow) {
  return createdAtSortValue(
    row.lastUpdatedDate ? row.lastUpdatedAt : row.createdAt,
    row.rowNumber
  );
}

export function buildLeadSheetGroups(input: {
  headers: unknown[];
  rows: unknown[][];
  brands: SheetBrandReference[];
  sourceBrandId: string | null;
  brandAliases?: Record<string, string>;
  treatmentAliases?: LeadSheetTreatmentAlias[];
  appsScriptContract?: boolean;
  dedupeByIdentity?: boolean;
  arrivalOutcomeAuthority?: LeadArrivalOutcomeAuthority;
  pendingAppointmentAuthority?: LeadPendingAppointmentAuthority;
}): ParsedLeadSheetGroups {
  const columns = resolveLeadSheetColumns(input.headers);
  const hasAccountColumn = columns.account >= 0;
  const brandLookup = buildGoogleSheetBrandLookup(input.brands, input.brandAliases);
  const sourceBrand = input.sourceBrandId
    ? input.brands.find((brand) => brand.id === input.sourceBrandId) ?? null
    : null;
  const diagnostics: LeadSheetPerformanceDiagnostics = {
    sourceRows: 0,
    acceptedRows: 0,
    unknownBrandRows: 0,
    invalidCreatedDateRows: 0,
    invalidShowDateRows: 0,
    invalidAppointmentDateRows: 0,
    uncategorizedTreatmentRows: 0,
  };
  const groupedRows = new Map<
    string,
    Array<{
      sortValue: string;
      accountId: string;
      accountLabel: string;
      brand: SheetBrandReference;
      brandLabel: string;
      treatmentLabel: string;
      sourceLabel: string;
      campaignLabel: string;
      branchLabel: string;
      row: LeadSheetGroupRow;
    }>
  >();
  const pendingDimensions = new Map<number, Pick<LeadPendingAppointment, "brandId" | "brandLabel" | "treatmentLabel">>();
  const isolatedBookings = new Set<number>();
  const aliases = input.treatmentAliases ?? [];
  const valueAt = (row: unknown[], field: LeadSheetFieldKey): unknown => {
    const index = columns[field];
    return index >= 0 ? row[index] : "";
  };

  const managedPayloadColumns = input.arrivalOutcomeAuthority && hasAccountColumn
    ? input.headers.flatMap((header, index) =>
        ["最後更新日期", "Created At", "品牌", "Account"].includes(String(header)) ? [] : [index])
    : null;
  input.rows.forEach((rawRow, index) => {
    const rowNumber = index + 2;
    if (managedPayloadColumns && (
      !compactString(valueAt(rawRow, "account")) ||
      !managedPayloadColumns.some((column) => compactString(String(rawRow[column] ?? "")))
    )) return;
    const selectedValues = leadSheetFieldKeys.map((field) =>
      valueAt(rawRow, field)
    );
    if (!selectedValues.some((value) => compactString(value))) return;
    diagnostics.sourceRows += 1;

    const brandValue = valueAt(rawRow, "brand");
    const explicitBrand = brandLookup.get(
      normalizeGoogleSheetBrandKey(brandValue)
    );
    const blankBrand = brandValue === undefined || brandValue === null ||
      (typeof brandValue === "string" && !compactString(brandValue));
    // New managed enquiries can reach the master before the native worker fills
    // Brand. Use the existing configured canonical Account alias in that gap;
    // an explicit unknown Brand or an unconfigured Account still fails closed.
    const canonicalAccount = input.arrivalOutcomeAuthority && blankBrand
      ? resolveLeadAccount(valueAt(rawRow, "account"))
      : null;
    const accountBrand = canonicalAccount
      ? brandLookup.get(normalizeGoogleSheetBrandKey(canonicalAccount.label))
      : undefined;
    // Account-first Sheets own D and K. A campaign keyword must not move a
    // customer to another Brand or silently rewrite an explicit treatment.
    const rowBrand = hasAccountColumn
      ? explicitBrand || (compactString(brandValue) ? null : sourceBrand || accountBrand)
      : sourceBrand || explicitBrand;
    const rowBrandAliases = rowBrand
      ? new Set(automaticBrandAliases(rowBrand))
      : new Set<string>();
    // New WhatsApp-only brand: treatments are owned by the Sheet, not a
    // website catalog. Keep its explicit brand authoritative and retain J.
    // Do not change historical alias/migration behavior for existing brands.
    const sheetOwnedTreatments = rowBrand?.slug === "skin-light";
    const eligibleAliases = aliases.filter((alias) => {
      const aliasBrand = alias.brand
        ? brandLookup.get(normalizeGoogleSheetBrandKey(alias.brand))
        : null;
      if (sheetOwnedTreatments) {
        return !alias.brand || aliasBrand?.id === rowBrand.id;
      }
      // A newly added Skin Light rule must not reclassify an existing brand.
      if (aliasBrand?.slug === "skin-light") return false;
      return Boolean(
        input.appsScriptContract ||
        !alias.brand ||
        rowBrandAliases.has(normalizeGoogleSheetBrandKey(alias.brand))
      );
    });
    const matchedAlias = hasAccountColumn ? undefined : matchingTreatmentAlias({
      treatment: valueAt(rawRow, "treatment"),
      offer: valueAt(rawRow, "offer"),
      campaign: valueAt(rawRow, "campaign"),
      aliases: eligibleAliases,
    });
    const aliasBrand = input.appsScriptContract && matchedAlias?.brand
      ? brandLookup.get(normalizeGoogleSheetBrandKey(matchedAlias.brand))
      : null;
    const brand = hasAccountColumn ? rowBrand : sourceBrand || aliasBrand || rowBrand;
    if (!brand) {
      diagnostics.unknownBrandRows += 1;
      return;
    }
    const account =
      resolveLeadAccount(
        valueAt(rawRow, "account"),
        valueAt(rawRow, "brand")
      ) ?? {
        id: `brand:${brand.id}`,
        label: brand.name,
      };
    diagnostics.acceptedRows += 1;

    const canonicalTreatment = treatmentLabel({
      treatment: valueAt(rawRow, "treatment"),
      offer: valueAt(rawRow, "offer"),
      matchedAlias,
      fallbackLabel: !hasAccountColumn && input.appsScriptContract && !sheetOwnedTreatments ? "其他" : undefined,
    });
    pendingDimensions.set(rowNumber, { brandId: brand.id, brandLabel: compactString(valueAt(rawRow, "brand")) || brand.name, treatmentLabel: canonicalTreatment });
    if (canonicalTreatment === "未分類療程") {
      diagnostics.uncategorizedTreatmentRows += 1;
    }

    const lastUpdatedAt = valueAt(rawRow, "lastUpdatedAt");
    const lastUpdatedDate = parseGoogleSheetDate(lastUpdatedAt);
    const createdAt = valueAt(rawRow, "createdAt");
    const createdDate = parseGoogleSheetDate(createdAt);
    if (!createdDate) diagnostics.invalidCreatedDateRows += 1;
    const statusInput = {
      followStatus: valueAt(rawRow, "followStatus"),
      status: valueAt(rawRow, "status"),
      showUp: valueAt(rawRow, "showUp"),
    };
    const status = input.appsScriptContract
      ? normalizeAppsScriptLeadSheetStatus(statusInput)
      : normalizeLeadSheetStatus(statusInput);
    const confirmationDate = parseGoogleSheetDate(
      valueAt(rawRow, "confirmationDate")
    );
    if (status === "show" && !confirmationDate) {
      diagnostics.invalidShowDateRows += 1;
    }
    const appointmentDate = parseGoogleSheetDate(
      valueAt(rawRow, "appointmentDate")
    );
    if (
      (status === "booked" && !appointmentDate) ||
      (status === "no_show" && !appointmentDate)
    ) {
      diagnostics.invalidAppointmentDateRows += 1;
    }
    // The validated bridge recognizes these as real Lead rows without native
    // appointment ownership. Keep their first touch, but do not let an unsafe
    // appointment claim affect Book or override a valid current appointment.
    const isolateBooking = input.pendingAppointmentAuthority !== undefined &&
      Boolean(status !== "lead" || appointmentDate || confirmationDate) &&
      bookingRegistrationPending(input.pendingAppointmentAuthority, rowNumber);
    if (isolateBooking) isolatedBookings.add(rowNumber);

    const phone = phoneIdentity(valueAt(rawRow, "phone"));
    const leadKey = compactString(valueAt(rawRow, "leadKey"));
    const identity =
      input.dedupeByIdentity === false
        ? `row:${rowNumber}`
        : phone
          ? `phone:${phone}`
          : !hasAccountColumn && leadKey
            ? `lead:${leadKey}`
            : `row:${rowNumber}`;
    const groupKey =
      hasAccountColumn
        ? `${account.id}|${identity}`
        : `${brand.id}|${identity}`;
    const branchLabel = defaultDimensionLabel(
      valueAt(rawRow, "branch"),
      "未標記分店"
    );
    const campaignLabel = defaultDimensionLabel(valueAt(rawRow, "campaign"), "未標記 Campaign");
    const partnerKind = account.id === "gos-beauty" ? sheetPartnerKind(campaignLabel) : null;
    const item = {
      sortValue: createdAtSortValue(createdAt, rowNumber),
      accountId: account.id,
      accountLabel: account.label,
      brand,
      brandLabel: defaultDimensionLabel(valueAt(rawRow, "brand"), brand.name),
      treatmentLabel: canonicalTreatment,
      sourceLabel: defaultDimensionLabel(
        valueAt(rawRow, "source"),
        partnerKind ? `Partner / ${partnerKind.toUpperCase()}` : "未標記來源"
      ),
      campaignLabel,
      branchLabel,
      row: {
        rowNumber,
        lastUpdatedAt,
        lastUpdatedDate,
        createdAt,
        createdDate,
        status: isolateBooking ? "lead" : status,
        appointmentDate: isolateBooking ? null : appointmentDate,
        appointmentTime: isolateBooking ? "" : compactString(valueAt(rawRow, "appointmentTime")),
        confirmationDate: isolateBooking ? null : confirmationDate,
        branchLabel,
        csRemark: compactString(valueAt(rawRow, "csRemark")).slice(0, 500),
      } satisfies LeadSheetGroupRow,
    };
    const existing = groupedRows.get(groupKey);
    if (existing) existing.push(item);
    else groupedRows.set(groupKey, [item]);
  });

  const groups = Array.from(groupedRows.entries()).map(([key, items]) => {
    items.sort((left, right) => left.sortValue.localeCompare(right.sortValue));
    const first = items[0];
    const rows = items.map((item) => item.row);
    const usesStageDateContract = Boolean(first.row.lastUpdatedDate);
    const statusRows = registeredAppointmentStatusRows(rows, isolatedBookings);
    const currentRow = [...statusRows].sort((left, right) =>
      stageEventSortValue(left).localeCompare(stageEventSortValue(right))
    )[statusRows.length - 1];
    const currentStatus = currentRow.status;
    const currentEventDate = currentRow.lastUpdatedDate ?? null;
    const bookedRows = rows.filter((row) => row.status !== "lead");
    const earliestStageBookDate =
      bookedRows
        .map((row) => row.lastUpdatedDate)
        .filter((value): value is string => Boolean(value))
        .sort()[0] ?? null;
    const bookDate = earliestStageBookDate;
    const bookDateSource = bookDate ? "last_updated" : null;
    // Match _dashboard_book_dimensions: first qualifying A date, then the
    // highest physical source row on that date. B still owns Lead attribution.
    const bookItem = bookDate ? items
      .filter((item) => item.row.status !== "lead" && item.row.lastUpdatedDate === bookDate)
      .sort((left, right) => right.row.rowNumber - left.row.rowNumber)[0] : null;
    const bookDimensions: LeadBookDimensions | null = bookItem ? {
      rowNumber: bookItem.row.rowNumber,
      brandId: bookItem.brand.id,
      brandLabel: bookItem.brandLabel,
      treatmentLabel: bookItem.treatmentLabel,
    } : null;
    // Shared Sheet/system contract: Lead=B, Book=A, Show=N, No Show=L.
    // Count each identity once per metric using its earliest qualifying source
    // row date. Missing A never falls back to B; ledger dates are audit only.
    const showDate =
      rows
        .filter((row) => row.status === "show" && row.confirmationDate)
        .map((row) => row.confirmationDate as string)
        .sort()[0] ?? null;
    const noShowDate =
      rows
        .filter((row) => row.status === "no_show" && row.appointmentDate)
        .map((row) => row.appointmentDate as string)
        .sort()[0] ?? null;
    const legacyPendingRow = rows
      .filter((row) => row.status === "booked" && row.appointmentDate)
      .sort(
        (left, right) =>
          String(left.appointmentDate).localeCompare(
            String(right.appointmentDate)
          ) || left.rowNumber - right.rowNumber
      )[0];
    const pendingRowNumber = usesStageDateContract
      ? currentStatus === "booked"
        ? currentRow.rowNumber
        : null
      : legacyPendingRow?.rowNumber ?? null;

    return {
      key,
      accountId: first.accountId,
      accountLabel: first.accountLabel,
      brandId: first.brand.id,
      brandLabel: first.brandLabel,
      treatmentLabel: first.treatmentLabel,
      sourceLabel: first.sourceLabel,
      campaignLabel: first.campaignLabel,
      branchLabel: first.branchLabel,
      firstTouchDate: first.row.createdDate,
      usesStageDateContract,
      usesEventLedger: false,
      currentStatus,
      currentEventDate,
      currentRowNumber: currentRow.rowNumber,
      bookDate,
      bookDateSource,
      bookDimensions,
      showDate,
      noShowDate,
      pendingRowNumber,
      rows,
    } satisfies LeadSheetLeadGroup;
  });

  const authoritative = input.arrivalOutcomeAuthority === undefined ? groups : applyLeadArrivalOutcomeAuthority(groups, input.arrivalOutcomeAuthority);
  if (isolatedBookings.size) diagnostics.bookingRegistrationPendingRows = isolatedBookings.size;
  return { groups: input.pendingAppointmentAuthority ? applyLeadPendingAppointmentAuthority(authoritative, input.pendingAppointmentAuthority, pendingDimensions, isolatedBookings) : authoritative, diagnostics,
    ...(isolatedBookings.size ? { bookingRegistrationPendingMasterRows: [...isolatedBookings] } : {}),
    ...(input.pendingAppointmentAuthority ? { appointmentStatusProjection: "current-appointment-v1" as const } : {}) };
}

export function leadGroupBookDate(group: LeadSheetLeadGroup) {
  return group.bookDate;
}

export function leadGroupBookDimensions(group: LeadSheetLeadGroup) {
  return group.bookDimensions ?? group;
}

// Project independent metric dimensions before filtering/bucketing. Each
// identity contributes exactly one Book, including a previously created Lead.
// Legacy saved snapshots keep their prior attribution until a successful sync.
export function projectLeadBookMetricGroups(groups: LeadSheetLeadGroup[]): LeadSheetLeadGroup[] {
  return groups.flatMap((group) => {
    if (!group.bookDate || !group.bookDimensions) return [group];
    return [
      { ...group, bookDate: null, bookDateSource: null, bookDimensions: null },
      { ...group, ...group.bookDimensions, firstTouchDate: null,
        showDate: null, noShowDate: null, pendingRowNumber: null,
        pendingAppointment: group.pendingAppointment === undefined ? undefined : null,
        appointmentStatus: group.appointmentStatus === undefined ? undefined : null },
    ];
  });
}

export function leadGroupShowDate(group: LeadSheetLeadGroup) {
  return group.showDate;
}

export function leadGroupNoShowDate(group: LeadSheetLeadGroup) {
  return group.noShowDate;
}

export function leadGroupCurrentBookedRow(group: LeadSheetLeadGroup) {
  if (group.pendingAppointment !== undefined) {
    const p=group.pendingAppointment;
    const row=p && group.rows.find(r => r.rowNumber === p.rowNumber);
    return row && p ? { ...row, appointmentDate:p.appointmentDate } : null;
  }
  if (group.pendingRowNumber === null) return null;
  return (
    group.rows.find((row) => row.rowNumber === group.pendingRowNumber) ?? null
  );
}

export function aggregateLeadSheetPerformance(input: {
  headers: unknown[];
  rows: unknown[][];
  brands: SheetBrandReference[];
  sourceBrandId: string | null;
  brandAliases?: Record<string, string>;
  treatmentAliases?: LeadSheetTreatmentAlias[];
  // Accepted for existing callers/audit compatibility; B/A/N/L own KPI dates.
  eventLedger?: LeadFunnelEventLedgerTable | null;
  arrivalOutcomeAuthority?: LeadArrivalOutcomeAuthority;
  pendingAppointmentAuthority?: LeadPendingAppointmentAuthority;
  retainAllAuthoritativeArrivalDates?: boolean;
  dailyThroughDate: string;
  activityThroughDate: string;
  pendingThroughDate: string;
}): ParsedLeadSheetPerformance {
  if (input.retainAllAuthoritativeArrivalDates && !input.arrivalOutcomeAuthority) {
    throw arrivalOutcomeAuthorityError();
  }
  const retainArrivalDates = input.retainAllAuthoritativeArrivalDates === true;
  const parsed = buildLeadSheetGroups({
    ...input,
    appsScriptContract: false,
    dedupeByIdentity: true,
  });
  return aggregateLeadSheetMetricGroups(parsed, { ...input, retainArrivalDates });
}

// Derive the same stage facts for reports reading an already authenticated and
// published dashboard snapshot, without re-reading the spreadsheet.
export function aggregateLeadSheetMetricGroups(parsed: ParsedLeadSheetGroups, input: {
  dailyThroughDate: string;
  activityThroughDate: string;
  pendingThroughDate: string;
  retainArrivalDates: boolean;
}): ParsedLeadSheetPerformance {
  const { retainArrivalDates } = input;
  const dailyMetrics = new Map<string, ParsedLeadFunnelMetric>();
  const metricFacts = new Map<string, ParsedLeadSheetMetricFact>();
  const getDailyMetric = (brandId: string, date: string) => {
    const key = `${brandId}:${date}`;
    const existing = dailyMetrics.get(key);
    if (existing) return existing;
    const metric = {
      brandId,
      date,
      leads: 0,
      bookings: 0,
      shows: 0,
    };
    dailyMetrics.set(key, metric);
    return metric;
  };
  const addFact = (
    fact: Omit<ParsedLeadSheetMetricFact, "count">
  ) => {
    const key = JSON.stringify([
      fact.accountId,
      fact.brandId,
      fact.metricDate,
      fact.metricKind,
      fact.treatmentLabel,
      fact.sourceLabel,
      fact.campaignLabel,
      fact.branchLabel,
    ]);
    const existing = metricFacts.get(key);
    if (existing) {
      existing.count += 1;
      return;
    }
    metricFacts.set(key, { ...fact, count: 1 });
  };

  parsed.groups.forEach((group) => {
    const dimensions = {
      accountId: group.accountId,
      accountLabel: group.accountLabel,
      brandId: group.brandId,
      brandLabel: group.brandLabel,
      treatmentLabel: group.treatmentLabel,
      sourceLabel: group.sourceLabel,
      campaignLabel: group.campaignLabel,
      branchLabel: group.branchLabel,
    };
    const createdDate = group.firstTouchDate;
    const bookDate = leadGroupBookDate(group);
    const bookDimensions = leadGroupBookDimensions(group);

    if (createdDate && createdDate <= input.dailyThroughDate) {
      getDailyMetric(group.brandId, createdDate).leads += 1;
    }
    if (bookDate && bookDate <= input.dailyThroughDate) {
      getDailyMetric(bookDimensions.brandId, bookDate).bookings += 1;
    }
    if (createdDate && createdDate <= input.activityThroughDate) {
      addFact({ ...dimensions, metricDate: createdDate, metricKind: "lead" });
    }
    if (bookDate && bookDate <= input.activityThroughDate) {
      addFact({ ...dimensions, brandId: bookDimensions.brandId,
        brandLabel: bookDimensions.brandLabel, treatmentLabel: bookDimensions.treatmentLabel,
        metricDate: bookDate, metricKind: "book" });
    }

    const showDate = leadGroupShowDate(group);
    if (showDate && (retainArrivalDates || showDate <= input.dailyThroughDate)) {
      getDailyMetric(group.brandId, showDate).shows += 1;
    }
    if (showDate && (retainArrivalDates || showDate <= input.activityThroughDate)) {
      addFact({ ...dimensions, metricDate: showDate, metricKind: "show" });
    }

    const noShowDate = leadGroupNoShowDate(group);
    if (noShowDate && (retainArrivalDates || noShowDate <= input.activityThroughDate)) {
      addFact({
        ...dimensions,
        metricDate: noShowDate,
        metricKind: "no_show",
      });
    }

    const pendingRow = leadGroupCurrentBookedRow(group);
    const pendingDate = pendingRow?.appointmentDate ?? null;
    if (pendingDate && pendingDate <= input.pendingThroughDate) {
      addFact({
        ...dimensions,
        ...(group.pendingAppointment ? { brandId: group.pendingAppointment.brandId, brandLabel: group.pendingAppointment.brandLabel, treatmentLabel: group.pendingAppointment.treatmentLabel } : {}),
        metricDate: pendingDate,
        metricKind: "pending_show",
      });
    }
  });

  return {
    ...parsed,
    dailyMetrics: Array.from(dailyMetrics.values()),
    metricFacts: Array.from(metricFacts.values()),
  };
}

export function aggregateDailySpendRows(input: {
  rows: unknown[][];
  brandId: string;
  throughDate: string;
  dateIndex: number;
  spendIndex: number;
}) {
  const metrics = new Map<string, ParsedDailySpendMetric>();
  for (const row of input.rows) {
    const date = parseGoogleSheetDate(row[input.dateIndex]);
    if (!date || date > input.throughDate) continue;
    metrics.set(date, {
      brandId: input.brandId,
      date,
      spend: Math.max(0, numberValue(row[input.spendIndex])),
    });
  }
  return Array.from(metrics.values());
}

export function aggregateLeadFunnelColumns(input: {
  lastUpdatedValues?: unknown[][];
  createdAtValues: unknown[][];
  followStatusValues: unknown[][];
  brandValues: unknown[][];
  confirmationDateValues: unknown[][];
  brands: SheetBrandReference[];
  sourceBrandId: string | null;
  throughDate: string;
}) {
  const brandLookup = new Map<string, SheetBrandReference>();
  for (const brand of input.brands) {
    brandLookup.set(normalizeGoogleSheetBrandKey(brand.name), brand);
    brandLookup.set(normalizeGoogleSheetBrandKey(brand.slug), brand);
  }
  const rowCount = Math.max(
    input.lastUpdatedValues?.length ?? 0,
    input.createdAtValues.length,
    input.followStatusValues.length,
    input.brandValues.length,
    input.confirmationDateValues.length
  );
  const metrics = new Map<string, ParsedLeadFunnelMetric>();
  const getMetric = (brandId: string, date: string) => {
    const key = `${brandId}:${date}`;
    const existing = metrics.get(key);
    if (existing) return existing;
    const metric = {
      brandId,
      date,
      leads: 0,
      bookings: 0,
      shows: 0,
    };
    metrics.set(key, metric);
    return metric;
  };

  for (let index = 0; index < rowCount; index += 1) {
    const followStatus = stringValue(input.followStatusValues[index]?.[0]);
    const brand = input.sourceBrandId
      ? input.brands.find((item) => item.id === input.sourceBrandId)
      : brandLookup.get(
          normalizeGoogleSheetBrandKey(input.brandValues[index]?.[0])
        );
    if (!brand) continue;

    const createdDate = parseGoogleSheetDate(input.createdAtValues[index]?.[0]);
    if (createdDate && createdDate <= input.throughDate) {
      getMetric(brand.id, createdDate).leads += 1;
    }

    if (BOOKING_STATUSES.has(followStatus)) {
      const eventDate = parseGoogleSheetDate(input.lastUpdatedValues?.[index]?.[0]);
      if (eventDate && eventDate <= input.throughDate) {
        getMetric(brand.id, eventDate).bookings += 1;
      }
    }

    const showDate = parseGoogleSheetDate(
      input.confirmationDateValues[index]?.[0]
    );
    if (
      followStatus === "已到店" &&
      showDate &&
      showDate <= input.throughDate
    ) {
      getMetric(brand.id, showDate).shows += 1;
    }
  }

  return Array.from(metrics.values());
}

import { createHash } from "node:crypto";
import {
  buildGoogleSheetBrandLookup,
  normalizeGoogleSheetBrandKey,
  parseGoogleSheetDate,
  type LeadSheetLeadGroup,
  type SheetBrandReference,
} from "@/lib/marketing/googleSheetsMetricParser";
import { LEAD_ACCOUNTS, brandIdsForLeadAccount, leadAccountById } from "@/lib/marketing/leadAccountScope";

export const MANUAL_ARRIVAL_DASHBOARD_HEADERS = [
  "品牌", "電話", "預約日期", "時間", "結果", "到店日期", "Account", "療程", "分店", "Appointment ID", "療程分類",
] as const;

export type ManualArrivalDashboardFact = {
  key: string;
  /** Existing encrypted snapshot identity. Never expose it in a display row. */
  leadKey?: string;
  accountId: string;
  accountLabel: string;
  brandId: string;
  brandLabel: string;
  treatmentLabel: string;
  branchLabel: string;
  status: "show" | "no_show" | "pending";
  eventDate: string;
  appointmentDate: string | null;
  appointmentTime: string;
  rowNumber: number;
  dateSource: "arrival" | "schedule";
};

export type ManualArrivalDashboardProjection = {
  facts: ManualArrivalDashboardFact[];
  treatmentClassification?: "raw_treatment_fallback";
  diagnostics: {
    unresolvedAccountRows: number;
    unknownBrandRows: number;
    invalidDateRows: number;
    invalidTimeRows: number;
    missingIdentityRows: number;
    duplicateRows: number;
    conflictingRows: number;
    fallbackShowDateRows: number;
  };
};

type Candidate = { fact: Omit<ManualArrivalDashboardFact, "key">; visibleKey?: string; idKey?: string };

const text = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

const hkDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit",
});

function normalizeDate(value: unknown) {
  const raw = text(value);
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (local) return parseGoogleSheetDate(`${local[3]}-${local[2]}-${local[1]}`);
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)) {
    const date = new Date(raw);
    return Number.isFinite(date.getTime()) && parseGoogleSheetDate(raw)
      ? parseGoogleSheetDate(hkDate.format(date)) : null;
  }
  return parseGoogleSheetDate(value);
}

function rowStatus(value: unknown): ManualArrivalDashboardFact["status"] | undefined {
  const normalized = text(value).toLowerCase().replace(/[\s_-]+/g, " ");
  if (["已到店", "已完成", "完成療程", "show", "show up"].includes(normalized)) return "show";
  if (["no show", "noshow", "未到店"].includes(normalized)) return "no_show";
  if (normalized === "待到店") return "pending";
}

function lastEight(value: unknown) {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) return "";
  const raw = typeof value === "number" ? String(value) : text(value);
  if (!/^\+?[\d\s().-]+$/.test(raw)) return "";
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-8) : "";
}

function normalizeTime(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1) {
    const minutes = Math.min(1439, Math.floor((value * 86_400 + 0.00001) / 60));
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }
  if (typeof value === "string" && !text(value)) return "";
  const raw = text(value);
  const localized = /^(上午|下午)\s*(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/.exec(raw);
  if (localized) {
    const hour = Number(localized[2]);
    if (hour > 23 || localized[1] === "上午" && hour > 12 || localized[1] === "下午" && hour === 0) return null;
    const normalized = localized[1] === "上午" && hour === 12 ? 0 : localized[1] === "下午" && hour < 12 ? hour + 12 : hour;
    return `${String(normalized).padStart(2, "0")}:${localized[3]}`;
  }
  const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?(?:\s*([ap]m))?$/i.exec(raw);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (match[3].toLowerCase() === "pm" ? 12 : 0);
  }
  return hour < 24 ? `${String(hour).padStart(2, "0")}:${match[2]}` : null;
}

export function parseManualArrivalDashboard(input: {
  headers: readonly unknown[];
  rows: readonly unknown[][];
  headerRow?: number;
  brands: SheetBrandReference[];
  brandAliases?: Record<string, string>;
  leadGroups?: readonly LeadSheetLeadGroup[];
  treatmentClassification?: ManualArrivalDashboardProjection["treatmentClassification"];
}): ManualArrivalDashboardProjection {
  const headers = input.headers.map(text);
  const [brandCol, phoneCol, scheduleCol, timeCol, statusCol, arrivalCol, accountCol, treatmentCol, branchCol, idCol, categoryCol] =
    MANUAL_ARRIVAL_DASHBOARD_HEADERS.map(header => {
      if (headers.filter(value => value === header).length > 1) throw new Error("到店紀錄欄位重複。");
      return headers.indexOf(header);
    });
  if ([brandCol, scheduleCol, statusCol].includes(-1) || phoneCol < 0 && idCol < 0) {
    throw new Error("到店紀錄缺少必要欄位。");
  }

  const brandLookup = buildGoogleSheetBrandLookup(input.brands, {
    "Alyssa Aesthetics": "alyssa", SkinLight: "skin-light", ...input.brandAliases,
  });
  const accountsByBrand = new Map(input.brands.map(brand => [brand.id, LEAD_ACCOUNTS.filter(account =>
    brandIdsForLeadAccount([brand], account.id).includes(brand.id))]));
  const leadGroups = new Map(input.leadGroups?.map(group => [group.key, group]));
  const diagnostics: ManualArrivalDashboardProjection["diagnostics"] = {
    unresolvedAccountRows: 0, unknownBrandRows: 0, invalidDateRows: 0, invalidTimeRows: 0,
    missingIdentityRows: 0, duplicateRows: 0, conflictingRows: 0, fallbackShowDateRows: 0,
  };
  const candidates: Candidate[] = [];
  const visibleKeysById = new Map<string, Set<string>>();

  input.rows.forEach((row, index) => {
    const status = rowStatus(row[statusCol]);
    if (!status) return;
    const brandLabel = text(row[brandCol]);
    const brand = brandLookup.get(normalizeGoogleSheetBrandKey(brandLabel));
    if (!brand) { diagnostics.unknownBrandRows++; return; }

    const appointmentDate = normalizeDate(row[scheduleCol]);
    const arrivalDate = status === "show" ? normalizeDate(row[arrivalCol]) : null;
    const enteredArrivalDate = row[arrivalCol];
    const blankArrivalDate = enteredArrivalDate === undefined || enteredArrivalDate === null ||
      typeof enteredArrivalDate === "string" && !text(enteredArrivalDate);
    const eventDate = arrivalDate ?? appointmentDate;
    if (!eventDate || status === "show" && !blankArrivalDate && !arrivalDate) {
      diagnostics.invalidDateRows++;
      return;
    }
    const appointmentTime = normalizeTime(row[timeCol]);
    if (appointmentTime === null) { diagnostics.invalidTimeRows++; return; }

    const phone = lastEight(row[phoneCol]);
    const rawId = text(row[idCol]);
    const appointmentId = /^[\w][.\w:-]{0,127}$/.test(rawId) ? rawId : "";
    if (!phone && !appointmentId) { diagnostics.missingIdentityRows++; return; }

    const allowedAccounts = accountsByBrand.get(brand.id) ?? [];
    const rawAccount = row[accountCol];
    const hasAccount = rawAccount !== undefined && rawAccount !== null && (typeof rawAccount !== "string" || Boolean(text(rawAccount)));
    const explicit = leadAccountById(rawAccount);
    const matchingAccounts = !hasAccount && allowedAccounts.length > 1 && phone && appointmentDate
      ? allowedAccounts.filter(account => leadGroups.get(`${account.id}|phone:${phone}`)?.rows.some(lead =>
          lead.appointmentDate === appointmentDate && (!lead.appointmentTime || !appointmentTime ||
            normalizeTime(lead.appointmentTime) === appointmentTime)))
      : allowedAccounts;
    // The visible Brand identifies the Account when it has one valid owner.
    // Manual copies can leave another Account in the workbook's hidden column.
    const account = allowedAccounts.length === 1 ? allowedAccounts[0] :
      hasAccount ? allowedAccounts.find(value => value.id === explicit?.id) :
        matchingAccounts.length === 1 ? matchingAccounts[0] : undefined;
    if (!account) { diagnostics.unresolvedAccountRows++; return; }

    const slot = appointmentDate ?? eventDate;
    const visibleKey = phone ? JSON.stringify([account.id, "phone", phone, slot, appointmentTime]) : undefined;
    const idKey = appointmentId ? JSON.stringify([account.id, "appointment", appointmentId, slot, appointmentTime]) : undefined;
    if (idKey && visibleKey) {
      const keys = visibleKeysById.get(idKey) ?? new Set<string>();
      keys.add(visibleKey);
      visibleKeysById.set(idKey, keys);
    }

    const category = text(row[categoryCol]);
    const treatmentLabel = (category && category !== "未分類療程" ? category : text(row[treatmentCol])).slice(0, 160) || "未分類療程";
    candidates.push({ visibleKey, idKey, fact: {
      ...(phone ? { leadKey: `${account.id}|phone:${phone}` } : {}), accountId: account.id,
      accountLabel: account.label, brandId: brand.id, brandLabel: brandLabel.slice(0, 180),
      treatmentLabel, branchLabel: text(row[branchCol]).slice(0, 180), status, eventDate,
      appointmentDate, appointmentTime, rowNumber: index + (input.headerRow ?? 7) + 1,
      dateSource: arrivalDate ? "arrival" : "schedule",
    } });
  });

  const visits = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const visibleKeys = candidate.idKey ? visibleKeysById.get(candidate.idKey) : undefined;
    if (!candidate.visibleKey && visibleKeys && visibleKeys.size > 1) {
      diagnostics.conflictingRows++;
      continue;
    }
    // A copied ID can be stale. Visible customer, date and time keep distinct
    // visits separate, while a unique matching ID can bind a phone-less copy.
    const key = candidate.visibleKey ?? visibleKeys?.values().next().value ?? candidate.idKey!;
    const existing = visits.get(key) ?? [];
    existing.push(candidate);
    visits.set(key, existing);
  }

  const facts: ManualArrivalDashboardFact[] = [];
  for (const [key, visit] of visits) {
    const terminal = visit.filter(candidate => candidate.fact.status !== "pending");
    const dated = terminal.filter(candidate => candidate.fact.dateSource === "arrival");
    const ranked = dated.length > 0 ? dated : terminal.length > 0 ? terminal : visit;
    if (new Set(terminal.map(candidate => candidate.fact.status)).size > 1 ||
        new Set(ranked.map(candidate => `${candidate.fact.eventDate}|${candidate.fact.brandId}`)).size > 1) {
      diagnostics.conflictingRows += visit.length;
      continue;
    }
    const { fact } = ranked.find(candidate => candidate.visibleKey && candidate.idKey) ??
      ranked.find(candidate => candidate.visibleKey) ?? ranked[0];
    const leadKey = fact.leadKey ?? visit.find(candidate => candidate.fact.leadKey)?.fact.leadKey;
    facts.push({ ...fact, ...(leadKey ? { leadKey } : {}), key: createHash("sha256").update(key).digest("hex") });
    diagnostics.duplicateRows += visit.length - 1;
    if (fact.status === "show" && fact.dateSource === "schedule") diagnostics.fallbackShowDateRows++;
  }
  return { facts, diagnostics, ...(input.treatmentClassification ? { treatmentClassification: input.treatmentClassification } : {}) };
}

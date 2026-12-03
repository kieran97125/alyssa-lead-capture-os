import "server-only";

import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  decryptLeadDashboardPayload,
  encryptLeadDashboardPayload,
  type EncryptedLeadDashboardPayload,
} from "@/lib/marketing/leadSheetAudit";
import { brandIdsForLeadAccount, LEAD_ACCOUNTS, leadAccountById } from "@/lib/marketing/leadAccountScope";
import type { ManualArrivalDashboardProjection } from "@/lib/marketing/manualArrivalDashboard";
import type {
  ParsedLeadSheetGroups,
  SheetBrandReference,
} from "@/lib/marketing/googleSheetsMetricParser";

export const LEAD_DASHBOARD_SNAPSHOT_VERSION = "lead-dashboard-arrival-pending-v2";
const MANUAL_ARRIVAL_PROJECTION_VERSION = "attendance-tab-v2";
const SNAPSHOT_COMPLETION_FIELD = "summary_json->leadDashboardSnapshot->>sourceCompletedAt";
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 50_000;
const unavailable = () => new Error("未有可核對嘅已儲存 Lead 資料；請按「跟 Lead Sheet 更新」。");
type SnapshotContext = {
  dataSourceId: string;
  configuration: Record<string, unknown>;
  brands: SheetBrandReference[];
};
export type PublishedLeadDashboardSnapshot = ParsedLeadSheetGroups & {
  loadedAt: string;
  capturedAt: string;
  completedThroughDate?: string;
  rowAuditDeferred: boolean;
  manualArrivalDashboard?: ManualArrivalDashboardProjection;
  manualArrivalCapturedAt?: string;
  manualArrivalProjectionCurrent?: boolean;
  attendanceOnly?: boolean;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  const object = record(value);
  return object ? Object.fromEntries(Object.keys(object).sort().map((key) => [key, stable(object[key])])) : value;
}
export function leadDashboardSnapshotFingerprint(input: SnapshotContext): string {
  return createHash("sha256").update(JSON.stringify(stable({
    configuration: input.configuration,
    brands: input.brands.map(({ id, name, slug }) => ({ id, name, slug })).sort((a, b) => a.id.localeCompare(b.id)),
  }))).digest("hex");
}
function aad(sourceId: string, runId: string): string {
  return JSON.stringify([LEAD_DASHBOARD_SNAPSHOT_VERSION, sourceId, runId]);
}
function isoDate(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}
function scalar(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string" || typeof value === "number" && Number.isFinite(value);
}

function validateManualArrivalDashboard(value: unknown, brands: SheetBrandReference[]): asserts value is ManualArrivalDashboardProjection {
  const projection = record(value);
  const diagnostics = record(projection?.diagnostics);
  if (!Array.isArray(projection?.facts) || projection.facts.length > MAX_ROWS || !diagnostics) throw unavailable();
  if (projection.treatmentClassification !== undefined && projection.treatmentClassification !== "raw_treatment_fallback") throw unavailable();
  for (const key of ["unresolvedAccountRows", "unknownBrandRows", "invalidDateRows", "invalidTimeRows",
    "missingIdentityRows", "duplicateRows", "conflictingRows", "fallbackShowDateRows"]) {
    if (!Number.isSafeInteger(diagnostics[key]) || Number(diagnostics[key]) < 0 || Number(diagnostics[key]) > MAX_ROWS) throw unavailable();
  }
  const brandIds = new Map(LEAD_ACCOUNTS.map(({ id }) => [id, new Set(brandIdsForLeadAccount(brands, id, "permission"))]));
  const keys = new Set<string>();
  for (const item of projection.facts) {
    const fact = record(item);
    const account = leadAccountById(fact?.accountId);
    if (!fact || !account || account.id !== fact.accountId || account.label !== fact.accountLabel ||
        typeof fact.brandId !== "string" || !brandIds.get(account.id)?.has(fact.brandId) ||
        typeof fact.key !== "string" || !/^[a-f0-9]{64}$/.test(fact.key) || keys.has(fact.key) ||
        ![fact.brandLabel, fact.treatmentLabel, fact.branchLabel].every(label => typeof label === "string" && label.length <= 180) ||
        (fact.leadKey !== undefined && (typeof fact.leadKey !== "string" ||
          !fact.leadKey.startsWith(account.id + "|phone:") || !/^\d{8}$/.test(fact.leadKey.slice(account.id.length + 7)))) ||
        !Number.isSafeInteger(fact.rowNumber) || Number(fact.rowNumber) < 8 || Number(fact.rowNumber) > MAX_ROWS + 8 ||
        (typeof fact.appointmentTime !== "string" || !/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(fact.appointmentTime)) ||
        typeof fact.eventDate !== "string" || !isoDate(fact.eventDate) || !isoDate(fact.appointmentDate) ||
        !["show", "no_show", "pending"].includes(String(fact.status)) ||
        !(fact.dateSource === "schedule" && fact.eventDate === fact.appointmentDate || fact.dateSource === "arrival" && fact.status === "show")) throw unavailable();
    keys.add(fact.key);
  }
}

// The encrypted payload is still untrusted input after decryption: reject old
// formats, truncation and invalid relationships before rendering a real zero.
export function validateLeadDashboardSavedGroups(value: unknown, brands: SheetBrandReference[]): asserts value is ParsedLeadSheetGroups {
  const parsed = record(value);
  const diagnostics = record(parsed?.diagnostics);
  if (parsed?.appointmentStatusProjection !== undefined && parsed.appointmentStatusProjection !== "current-appointment-v1") throw unavailable();
  if (!Array.isArray(parsed?.groups) || parsed.groups.length > MAX_ROWS || !diagnostics) throw unavailable();
  for (const key of ["sourceRows", "acceptedRows", "unknownBrandRows", "invalidCreatedDateRows", "invalidShowDateRows", "invalidAppointmentDateRows", "uncategorizedTreatmentRows"]) {
    if (!Number.isSafeInteger(diagnostics[key]) || Number(diagnostics[key]) < 0) throw unavailable();
  }
  if (diagnostics.bookingRegistrationPendingRows !== undefined &&
      (!Number.isSafeInteger(diagnostics.bookingRegistrationPendingRows) ||
        Number(diagnostics.bookingRegistrationPendingRows) < 0 ||
        Number(diagnostics.bookingRegistrationPendingRows) > Number(diagnostics.acceptedRows))) throw unavailable();
  if (Number(diagnostics.sourceRows) > MAX_ROWS || Number(diagnostics.acceptedRows) > Number(diagnostics.sourceRows)) throw unavailable();
  const brandIds = new Set(brands.map((brand) => brand.id));
  const keys = new Set<string>();
  let rowCount = 0;
  for (const unknownGroup of parsed.groups) {
    const group = record(unknownGroup);
    if (!group) throw unavailable();
    if (parsed.appointmentStatusProjection && group.appointmentStatus === undefined) throw unavailable();
    for (const key of ["key", "accountId", "accountLabel", "brandId", "brandLabel", "treatmentLabel", "sourceLabel", "campaignLabel", "branchLabel"]) {
      if (typeof group[key] !== "string") throw unavailable();
    }
    const account = leadAccountById(group.accountId);
    if (!account || account.label !== group.accountLabel || !brandIds.has(String(group.brandId)) ||
        !group.key || keys.has(String(group.key)) || typeof group.usesStageDateContract !== "boolean" || group.usesEventLedger !== false ||
        ![null, "last_updated"].includes(group.bookDateSource as string | null) ||
        !["lead", "booked", "show", "no_show"].includes(String(group.currentStatus))) throw unavailable();
    const pending=group.pendingAppointment;
    if (group.appointmentStatus !== undefined && group.appointmentStatus !== null) {
      const status = record(group.appointmentStatus);
      if (!status || !["canceled", "reschedule_requested"].includes(String(status.status)) ||
          !Number.isSafeInteger(status.rowNumber) || !brandIds.has(String(status.brandId)) ||
          typeof status.brandLabel !== "string" || typeof status.treatmentLabel !== "string" ||
          !isoDate(status.appointmentDate)) throw unavailable();
    }
    if (pending === undefined) throw unavailable();
    if (pending !== undefined && pending !== null) {
      const p=record(pending);
      if (!p || !Number.isSafeInteger(p.rowNumber) || p.rowNumber !== group.pendingRowNumber ||
          !isoDate(p.appointmentDate) || !p.appointmentDate || !brandIds.has(String(p.brandId)) ||
          typeof p.brandLabel !== "string" || typeof p.treatmentLabel !== "string") throw unavailable();
    }
    if (pending === null && group.pendingRowNumber !== null) throw unavailable();
    keys.add(String(group.key));
    for (const key of ["firstTouchDate", "currentEventDate", "bookDate", "showDate", "noShowDate"]) {
      if (!isoDate(group[key])) throw unavailable();
    }
    if (!Array.isArray(group.rows) || group.rows.length === 0 || (rowCount += group.rows.length) > MAX_ROWS) throw unavailable();
    const rows = new Set<number>();
    for (const unknownRow of group.rows) {
      const row = record(unknownRow);
      if (!row || !Number.isSafeInteger(row.rowNumber) || Number(row.rowNumber) < 1 || rows.has(Number(row.rowNumber)) ||
          !scalar(row.createdAt) || !scalar(row.lastUpdatedAt) ||
          !["lead", "booked", "show", "no_show"].includes(String(row.status))) throw unavailable();
      rows.add(Number(row.rowNumber));
      for (const key of ["lastUpdatedDate", "createdDate", "appointmentDate", "confirmationDate"]) if (!isoDate(row[key])) throw unavailable();
      for (const key of ["appointmentTime", "branchLabel", "csRemark"]) if (typeof row[key] !== "string") throw unavailable();
    }
    if (group.bookDimensions !== undefined) {
      const book = record(group.bookDimensions);
      if (group.bookDate === null ? group.bookDimensions !== null : !book) throw unavailable();
      if (book) {
        const row = group.rows.map(record).find((row) => row?.rowNumber === book.rowNumber);
        if (!Number.isSafeInteger(book.rowNumber) || !rows.has(Number(book.rowNumber)) ||
            !brandIds.has(String(book.brandId)) || typeof book.brandLabel !== "string" ||
            typeof book.treatmentLabel !== "string" || row?.status === "lead" ||
            row?.lastUpdatedDate !== group.bookDate) throw unavailable();
      }
    }
    if (!Number.isSafeInteger(group.currentRowNumber) || !rows.has(Number(group.currentRowNumber)) ||
        group.pendingRowNumber !== null && (!Number.isSafeInteger(group.pendingRowNumber) || !rows.has(Number(group.pendingRowNumber)))) throw unavailable();
    if (group.appointmentStatus && (!rows.has(Number(record(group.appointmentStatus)?.rowNumber)) || pending !== null)) throw unavailable();
  }
  if (rowCount !== diagnostics.acceptedRows) throw unavailable();
}

export async function readPublishedLeadDashboardSnapshot(input: SnapshotContext & {
  lastSuccessAt?: string | null;
}): Promise<PublishedLeadDashboardSnapshot> {
  const supabase = createSupabaseAdminClient();
  let lastSuccess = input.lastSuccessAt;
  if (lastSuccess === undefined) {
    const { data: source, error } = await supabase.from("marketing_data_sources")
      .select("last_success_at").eq("id", input.dataSourceId).single();
    if (error || !source) throw unavailable();
    lastSuccess = source.last_success_at as string | null;
  }
  let query = supabase.from("lead_sheet_audit_runs")
    .select("id,status,summary_json")
    .eq("data_source_id", input.dataSourceId)
    .in("status", ["baseline", "completed", "failed"])
    .not("summary_json->leadDashboardSnapshot", "is", null);
  // New envelopes are staged while the source is locked. Release marks both
  // the completed facts and the staged envelope as visible. Legacy envelopes
  // had no watermark and were published only after the old source update.
  query = timestamp(lastSuccess)
    ? query.or(`${SNAPSHOT_COMPLETION_FIELD}.is.null,${SNAPSHOT_COMPLETION_FIELD}.lte.${new Date(lastSuccess).toISOString()}`)
    : query.is(SNAPSHOT_COMPLETION_FIELD, null);
  const { data: run, error } = await query
    .order("completed_at", { ascending: false }).order("id", { ascending: false })
    .limit(1).maybeSingle();
  if (error || !run) throw unavailable();
  try {
    const summary = record(run.summary_json);
    const publicationOnly = run.status === "failed";
    if (publicationOnly && summary?.dashboardPublicationOnly !== true) throw unavailable();
    const envelope = record(summary?.leadDashboardSnapshot);
    if (envelope?.version !== LEAD_DASHBOARD_SNAPSHOT_VERSION || !timestamp(envelope.publishedAt) ||
        !["keyVersion", "ciphertext", "iv", "authTag"].every((key) => typeof envelope[key] === "string") ||
        String(envelope.ciphertext).length > Math.ceil(MAX_SNAPSHOT_BYTES * 4 / 3) + 4) throw unavailable();
    const plaintext = decryptLeadDashboardPayload(envelope as EncryptedLeadDashboardPayload, aad(input.dataSourceId, String(run.id)));
    const payload = record(JSON.parse(plaintext));
    if (payload?.version !== LEAD_DASHBOARD_SNAPSHOT_VERSION || payload.fingerprint !== leadDashboardSnapshotFingerprint(input) ||
        payload.publishedAt !== envelope.publishedAt || !timestamp(payload.capturedAt)) throw unavailable();
    if (payload.sourceCompletedAt !== envelope.sourceCompletedAt ||
        payload.sourceCompletedAt !== undefined &&
          (!timestamp(payload.sourceCompletedAt) || !timestamp(lastSuccess) || Date.parse(payload.sourceCompletedAt) > Date.parse(lastSuccess)) ||
        payload.completedThroughDate !== undefined &&
          (typeof payload.completedThroughDate !== "string" || !isoDate(payload.completedThroughDate))) throw unavailable();
    validateLeadDashboardSavedGroups(payload.parsed, input.brands);
    if (payload.manualArrivalDashboard !== undefined) validateManualArrivalDashboard(payload.manualArrivalDashboard, input.brands);
    let loadedAt = envelope.publishedAt;
    let attendanceCapturedAt = payload.capturedAt;
    if (payload.arrivalOnly !== undefined) {
      const arrivalOnly = record(payload.arrivalOnly);
      if (!publicationOnly || !arrivalOnly || !timestamp(arrivalOnly.leadPublishedAt) ||
          !timestamp(arrivalOnly.attendanceCapturedAt) || !timestamp(payload.sourceCompletedAt) ||
          Date.parse(payload.capturedAt) > Date.parse(arrivalOnly.leadPublishedAt) ||
          Date.parse(arrivalOnly.leadPublishedAt) > Date.parse(arrivalOnly.attendanceCapturedAt) ||
          Date.parse(arrivalOnly.attendanceCapturedAt) > Date.parse(envelope.publishedAt) ||
          envelope.manualArrivalProjectionVersion !== MANUAL_ARRIVAL_PROJECTION_VERSION ||
          payload.manualArrivalDashboard === undefined) throw unavailable();
      loadedAt = arrivalOnly.leadPublishedAt;
      attendanceCapturedAt = arrivalOnly.attendanceCapturedAt;
    }
    const parsed = payload.parsed;
    // A producer release omitted the top-level marker but retained the verified
    // per-group status projection. Recover only complete, validated nonempty
    // payloads; old or empty payloads without the marker remain unavailable.
    const recoverStatusProjection = parsed.appointmentStatusProjection === undefined &&
      parsed.groups.length > 0 && parsed.groups.every(group => group.appointmentStatus !== undefined);
    return { ...parsed,
      ...(recoverStatusProjection ? { appointmentStatusProjection: "current-appointment-v1" as const } : {}),
      loadedAt,
      capturedAt: payload.capturedAt,
      ...(typeof payload.completedThroughDate === "string" ? { completedThroughDate: payload.completedThroughDate } : {}),
      ...(payload.manualArrivalDashboard !== undefined ? {
        manualArrivalDashboard: payload.manualArrivalDashboard,
        manualArrivalCapturedAt: attendanceCapturedAt,
        manualArrivalProjectionCurrent: envelope.manualArrivalProjectionVersion === MANUAL_ARRIVAL_PROJECTION_VERSION,
        attendanceOnly: payload.arrivalOnly !== undefined,
      } : {}),
      rowAuditDeferred: publicationOnly && payload.arrivalOnly === undefined };
  } catch {
    throw unavailable();
  }
}

/** Only a released snapshot can suppress the one-time bootstrap. */
export async function hasPublishedManualArrivalDashboard(dataSourceId: string, lastSuccessAt: string | null): Promise<boolean> {
  if (lastSuccessAt === null) return false;
  if (!timestamp(lastSuccessAt)) throw unavailable();
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase.from("lead_sheet_audit_runs")
    .select("projection_version:summary_json->leadDashboardSnapshot->>manualArrivalProjectionVersion")
    .eq("data_source_id", dataSourceId)
    .in("status", ["baseline", "completed", "failed"])
    .not("summary_json->leadDashboardSnapshot", "is", null)
    .or(`${SNAPSHOT_COMPLETION_FIELD}.is.null,${SNAPSHOT_COMPLETION_FIELD}.lte.${new Date(lastSuccessAt).toISOString()}`)
    .order("completed_at", { ascending: false }).order("id", { ascending: false })
    .limit(1).maybeSingle();
  if (error) throw error;
  return record(data)?.projection_version === MANUAL_ARRIVAL_PROJECTION_VERSION;
}

// Stage a complete encrypted payload after all derived facts succeed, before
// releasing the source lock. Its watermark becomes visible on source completion.
export async function publishLeadDashboardSnapshot(input: SnapshotContext & {
  runId: string;
  startedAt: string;
  completedAt: string;
  capturedAt: string;
} & ({
  arrivalOnly?: undefined;
  completedThroughDate: string;
  parsed: ParsedLeadSheetGroups;
  manualArrivalDashboard?: ManualArrivalDashboardProjection;
} | {
  arrivalOnly: { lastSuccessAt: string };
  manualArrivalDashboard: ManualArrivalDashboardProjection;
})): Promise<void> {
  if (input.manualArrivalDashboard !== undefined) validateManualArrivalDashboard(input.manualArrivalDashboard, input.brands);
  if (!timestamp(input.capturedAt) || !timestamp(input.completedAt) || !timestamp(input.startedAt) ||
      Date.parse(input.completedAt) < Date.parse(input.startedAt)) throw unavailable();
  const expectedWatermark = input.arrivalOnly?.lastSuccessAt;
  if (input.arrivalOnly && (!timestamp(expectedWatermark) || input.manualArrivalDashboard === undefined ||
      Date.parse(expectedWatermark) > Date.parse(input.startedAt) ||
      Date.parse(input.capturedAt) < Date.parse(input.startedAt) || Date.parse(input.capturedAt) > Date.parse(input.completedAt))) throw unavailable();
  const supabase = createSupabaseAdminClient();
  const fingerprint = leadDashboardSnapshotFingerprint(input);
  const checkSource = async () => {
    const { data: source, error: sourceError } = await supabase.from("marketing_data_sources")
      .select("id,configuration,status,last_sync_at,last_success_at").eq("id", input.dataSourceId).single();
    if (sourceError || !source || source.status !== "syncing" ||
        !timestamp(source.last_sync_at) || Date.parse(source.last_sync_at) !== Date.parse(input.startedAt) ||
        leadDashboardSnapshotFingerprint({ ...input, configuration: source.configuration }) !== fingerprint ||
        (expectedWatermark !== undefined && (!timestamp(source.last_success_at) ||
          Date.parse(source.last_success_at) !== Date.parse(expectedWatermark)))) throw unavailable();
  };
  await checkSource();
  const { data: run, error } = await supabase.from("lead_sheet_audit_runs")
    .select("id,status,started_at,summary_json").eq("id", input.runId).eq("data_source_id", input.dataSourceId)
    .in("status", ["baseline", "completed", "failed"]).single();
  const summary = record(run?.summary_json);
  if (error || !run || !summary || summary.leadDashboardSnapshot || !timestamp(run.started_at) ||
      Date.parse(run.started_at) !== Date.parse(input.startedAt) ||
      (run.status === "failed" && summary.dashboardPublicationOnly !== true) ||
      (input.arrivalOnly && run.status !== "failed")) throw unavailable();
  let payload: { capturedAt: string; sourceCompletedAt: string; completedThroughDate?: string; parsed: ParsedLeadSheetGroups;
    arrivalOnly?: { leadPublishedAt: string; attendanceCapturedAt: string } };
  if (input.arrivalOnly) {
    const prior = await readPublishedLeadDashboardSnapshot({ ...input, lastSuccessAt: input.arrivalOnly.lastSuccessAt });
    if (Date.parse(prior.capturedAt) > Date.parse(prior.loadedAt) || Date.parse(prior.loadedAt) > Date.parse(input.capturedAt)) throw unavailable();
    payload = { capturedAt: prior.capturedAt, sourceCompletedAt: new Date(input.arrivalOnly.lastSuccessAt).toISOString(),
      completedThroughDate: prior.completedThroughDate,
      parsed: { groups: prior.groups, diagnostics: prior.diagnostics,
        ...(prior.appointmentStatusProjection ? { appointmentStatusProjection: prior.appointmentStatusProjection } : {}) },
      arrivalOnly: { leadPublishedAt: prior.loadedAt, attendanceCapturedAt: input.capturedAt } };
    await checkSource();
  } else {
    if (!isoDate(input.completedThroughDate)) throw unavailable();
    validateLeadDashboardSavedGroups(input.parsed, input.brands);
    payload = { capturedAt: input.capturedAt, sourceCompletedAt: input.completedAt,
      completedThroughDate: input.completedThroughDate, parsed: input.parsed };
  }
  const publishedAt = new Date().toISOString();
  const plaintext = JSON.stringify({ version: LEAD_DASHBOARD_SNAPSHOT_VERSION,
    fingerprint, publishedAt, ...payload,
    manualArrivalDashboard: input.manualArrivalDashboard });
  if (Buffer.byteLength(plaintext, "utf8") > MAX_SNAPSHOT_BYTES) throw unavailable();
  const envelope = { version: LEAD_DASHBOARD_SNAPSHOT_VERSION, publishedAt, sourceCompletedAt: payload.sourceCompletedAt,
    ...(input.manualArrivalDashboard ? { manualArrivalProjectionVersion: MANUAL_ARRIVAL_PROJECTION_VERSION } : {}),
    ...encryptLeadDashboardPayload(plaintext, aad(input.dataSourceId, input.runId)) };
  const { data: published, error: publishError } = await supabase.from("lead_sheet_audit_runs")
    .update({ summary_json: { ...summary, leadDashboardSnapshot: envelope } })
    .eq("id", input.runId).eq("data_source_id", input.dataSourceId)
    .eq("status", run.status)
    .is("summary_json->leadDashboardSnapshot", null).select("id").single();
  if (publishError || !published) throw unavailable();
}

import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  prepareLeadAuditRecords,
  type LeadAuditCanonicalRecord,
  type LeadAuditComparableRecord,
} from "@/lib/marketing/leadSheetAuditContract";

const MAX_AUDIT_ROWS = 50_000;
const AUDIT_SNAPSHOT_PAGE_SIZE = 1_000;
const LEAD_SOURCE_SNAPSHOT_POLICY_VERSION = "lead-source-snapshot.v2";
const SNAPSHOT_INDEX_READ_BUDGET_MS = 5_000;
const ACTIVE_KEY_VERSION =
  process.env.LEAD_AUDIT_ACTIVE_KEY_VERSION?.trim() || "v1";
let cachedDecryptionKeys: Map<string, Buffer> | null = null;
const derivedKeyCache = new Map<string, Buffer>();

type BrandReference = {
  id: string;
  name: string;
  slug: string;
};

type EncryptedRecordVersion = {
  recordKey: string;
  contentHash: string;
  keyVersion: string;
  subjectLabel: string;
  ciphertext: string;
  iv: string;
  authTag: string;
};

type StoredRecordVersion = {
  content_hash: string;
  key_version: string;
  subject_label: string;
  payload_ciphertext: string;
  payload_iv: string;
  payload_auth_tag: string;
};

type StoredSnapshotEntry = {
  record_key: string;
  row_number: number;
  record_version: StoredRecordVersion | StoredRecordVersion[] | null;
};

export type LeadAuditCaptureResult = {
  runId: string;
  status: "baseline" | "completed" | "quarantined" | "failed";
  openAlerts: number;
  warningCount: number;
  criticalCount: number;
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  quarantined: boolean;
  quarantineReason: string | null;
};

const transientAuditDatabaseCodes = new Set([
  "57014", // statement timeout or canceled statement
  "40001", // concurrent snapshot changed the audit baseline
  "40P01", // deadlock, transaction rolled back
  "55P03", // lock acquisition timed out
]);

export function isTransientLeadSheetAuditFailure(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return typeof error.code === "string" && transientAuditDatabaseCodes.has(error.code);
}

function compact(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function parseKey(value: string, label: string) {
  const cleaned = value.trim();
  const bytes = /^[0-9a-f]{64}$/i.test(cleaned)
    ? Buffer.from(cleaned, "hex")
    : Buffer.from(cleaned, "base64");
  if (bytes.length !== 32) {
    throw new Error(`${label} 必須係 32-byte Base64 或 64 位 Hex key。`);
  }
  return bytes;
}

function decryptionKeyMap() {
  if (cachedDecryptionKeys) return cachedDecryptionKeys;
  const keys = new Map<string, Buffer>();
  const activeKey = compact(process.env.LEAD_AUDIT_ENCRYPTION_KEY);
  if (!activeKey) {
    throw new Error(
      "LEAD_AUDIT_ENCRYPTION_KEY 尚未設定；為免保存未加密 Lead 資料，Audit Snapshot 已安全停止。"
    );
  }
  keys.set(ACTIVE_KEY_VERSION, parseKey(activeKey, "LEAD_AUDIT_ENCRYPTION_KEY"));

  const legacyJson = compact(process.env.LEAD_AUDIT_DECRYPTION_KEYS_JSON);
  if (!legacyJson) {
    cachedDecryptionKeys = keys;
    return keys;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(legacyJson);
  } catch {
    throw new Error("LEAD_AUDIT_DECRYPTION_KEYS_JSON 格式無效。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("LEAD_AUDIT_DECRYPTION_KEYS_JSON 必須係 key-version map。");
  }
  for (const [version, value] of Object.entries(parsed)) {
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(version) || typeof value !== "string") {
      throw new Error("Lead Audit 舊 key version 格式無效。");
    }
    keys.set(version, parseKey(value, `Lead Audit key ${version}`));
  }
  cachedDecryptionKeys = keys;
  return keys;
}

function deriveKey(master: Buffer, purpose: "encryption" | "hmac" | "dashboard-snapshot") {
  const cacheKey = `${master.toString("hex")}:${purpose}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;
  const derived = Buffer.from(
    hkdfSync(
      "sha256",
      master,
      Buffer.from("alyssa-growth-os-lead-audit", "utf8"),
      Buffer.from(purpose, "utf8"),
      32
    )
  );
  derivedKeyCache.set(cacheKey, derived);
  return derived;
}

function hmac(value: string) {
  const master = decryptionKeyMap().get(ACTIVE_KEY_VERSION);
  if (!master) throw new Error("Lead Audit active encryption key unavailable.");
  return createHmac("sha256", deriveKey(master, "hmac"))
    .update(value)
    .digest("hex");
}

function encryptionAad(input: {
  dataSourceId: string;
  recordKey: string;
  contentHash: string;
  keyVersion: string;
}) {
  return Buffer.from(
    [
      input.dataSourceId,
      input.recordKey,
      input.contentHash,
      input.keyVersion,
    ].join(":"),
    "utf8"
  );
}

function encryptRecord(input: {
  dataSourceId: string;
  record: LeadAuditComparableRecord;
}): EncryptedRecordVersion {
  const master = decryptionKeyMap().get(ACTIVE_KEY_VERSION);
  if (!master) throw new Error("Lead Audit active encryption key unavailable.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(master, "encryption"), iv);
  cipher.setAAD(
    encryptionAad({
      dataSourceId: input.dataSourceId,
      recordKey: input.record.recordKey,
      contentHash: input.record.contentHash,
      keyVersion: ACTIVE_KEY_VERSION,
    })
  );
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(input.record.canonical), "utf8"),
    cipher.final(),
  ]);
  return {
    recordKey: input.record.recordKey,
    contentHash: input.record.contentHash,
    keyVersion: ACTIVE_KEY_VERSION,
    subjectLabel: input.record.subjectLabel,
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptLeadAuditPayload(input: {
  dataSourceId: string;
  recordKey: string;
  contentHash: string;
  keyVersion: string;
  ciphertext: string;
  iv: string;
  authTag: string;
}) {
  const master = decryptionKeyMap().get(input.keyVersion);
  if (!master) {
    throw new Error(`Lead Audit key version ${input.keyVersion} 未提供。`);
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(master, "encryption"),
    Buffer.from(input.iv, "base64")
  );
  decipher.setAAD(encryptionAad(input));
  decipher.setAuthTag(Buffer.from(input.authTag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(input.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext) as LeadAuditCanonicalRecord;
}

// A separate HKDF purpose and caller-supplied AAD prevent audit row ciphertext
// from being replayed as a published Dashboard snapshot (or across sources/runs).
export type EncryptedLeadDashboardPayload = {
  keyVersion: string;
  ciphertext: string;
  iv: string;
  authTag: string;
};

export function encryptLeadDashboardPayload(plaintext: string, aad: string): EncryptedLeadDashboardPayload {
  const master = decryptionKeyMap().get(ACTIVE_KEY_VERSION);
  if (!master) throw new Error("Lead Audit active encryption key unavailable.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(master, "dashboard-snapshot"), iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { keyVersion: ACTIVE_KEY_VERSION, ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

export function decryptLeadDashboardPayload(payload: EncryptedLeadDashboardPayload, aad: string): string {
  const master = decryptionKeyMap().get(payload.keyVersion);
  if (!master) throw new Error("Lead Audit snapshot key unavailable.");
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(master, "dashboard-snapshot"), Buffer.from(payload.iv, "base64"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(payload.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

function normalizeBrandKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/\u00a0/g, " ")
    .replace(/[／/]+/g, "/")
    .replace(/[\s_-]+/g, " ")
    .trim();
}

function brandResolver(input: {
  brands: BrandReference[];
  aliases: Record<string, string>;
}) {
  const lookup = new Map<string, BrandReference>();
  for (const brand of input.brands) {
    const name = normalizeBrandKey(brand.name);
    const slug = normalizeBrandKey(brand.slug);
    lookup.set(name, brand);
    lookup.set(slug, brand);
    lookup.set(name.replace(/\s+beauty$/, ""), brand);
  }
  for (const [alias, target] of Object.entries(input.aliases)) {
    const targetKey = normalizeBrandKey(target);
    const brand =
      lookup.get(targetKey) ||
      input.brands.find((item) => normalizeBrandKey(item.id) === targetKey);
    if (brand) lookup.set(normalizeBrandKey(alias), brand);
  }
  return (value: string) => lookup.get(normalizeBrandKey(value))?.id ?? null;
}

// Retained for historical archive verification, never called by source refresh.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function getPreviousAcceptedSnapshot(dataSourceId: string) {
  const supabase = createSupabaseAdminClient();
  const { data: run, error: runError } = await supabase
    .from("lead_sheet_audit_runs")
    .select("id,row_count")
    .eq("data_source_id", dataSourceId)
    .in("status", ["baseline", "completed"])
    .order("completed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (runError) throw runError;
  if (!run) return { runId: null, records: [] as LeadAuditComparableRecord[] };

  const expectedRows = Number(run.row_count);
  if (!Number.isInteger(expectedRows) || expectedRows < 0 || expectedRows > MAX_AUDIT_ROWS) {
    throw new Error("Lead Audit snapshot row count 無效；已停止比較不完整版本。");
  }
  const entries: StoredSnapshotEntry[] = [];
  // PostgREST caps each response independently of .limit(). Read the immutable
  // run in pages and require its recorded row count before computing a diff.
  while (entries.length < expectedRows) {
    const from = entries.length;
    const { data: page, error: entriesError } = await supabase
      .from("lead_sheet_audit_snapshot_entries")
      .select(
        "record_key,row_number,record_version:lead_sheet_audit_record_versions!inner(content_hash,key_version,subject_label,payload_ciphertext,payload_iv,payload_auth_tag)"
      )
      .eq("run_id", run.id)
      .order("row_number", { ascending: true })
      .order("record_key", { ascending: true })
      .range(from, Math.min(from + AUDIT_SNAPSHOT_PAGE_SIZE, expectedRows) - 1);
    if (entriesError) throw entriesError;
    const batch = (page ?? []) as unknown as StoredSnapshotEntry[];
    if (batch.length === 0 || entries.length + batch.length > expectedRows) {
      throw new Error("Lead Audit snapshot 不完整；已停止比較，避免錯報新增或刪除。");
    }
    entries.push(...batch);
  }

  const records = entries.map(
    (entry) => {
      const version = Array.isArray(entry.record_version)
        ? entry.record_version[0]
        : entry.record_version;
      if (!version) throw new Error("Lead Audit snapshot version 缺失。");
      const canonical = decryptLeadAuditPayload({
        dataSourceId,
        recordKey: entry.record_key,
        contentHash: version.content_hash,
        keyVersion: version.key_version,
        ciphertext: version.payload_ciphertext,
        iv: version.payload_iv,
        authTag: version.payload_auth_tag,
      });
      return {
        recordKey: entry.record_key,
        rowNumber: entry.row_number,
        subjectLabel: version.subject_label,
        brandId: null,
        canonical,
        contentHash: version.content_hash,
      } satisfies LeadAuditComparableRecord;
    }
  );
  return { runId: String(run.id), records };
}

function canonicalJson(record: LeadAuditCanonicalRecord) {
  return JSON.stringify(record);
}

/**
 * The row-change monitor is retired. A previous hash is only an encrypted-storage
 * deduplication hint; it has no authority over the current validated source.
 * Reading old customer payloads or comparing staff edits is unnecessary here.
 */
async function getPreviousSnapshotStorageIndex(dataSourceId: string) {
  const supabase = createSupabaseAdminClient();
  const startedAt = Date.now();
  const { data: run, error } = await supabase
    .from("lead_sheet_audit_runs")
    .select("id,row_count")
    .eq("data_source_id", dataSourceId)
    .in("status", ["baseline", "completed"])
    .order("completed_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .abortSignal(AbortSignal.timeout(SNAPSHOT_INDEX_READ_BUDGET_MS))
    .maybeSingle();
  if (error) throw error;
  const hashes = new Map<string, string>();
  if (!run) return { runId: null, hashes };
  const runId = String(run.id);
  const expectedRows = Number(run.row_count);
  if (!Number.isInteger(expectedRows) || expectedRows < 0 || expectedRows > MAX_AUDIT_ROWS) {
    return { runId, hashes };
  }
  let readRows = 0;
  let pages = 0;
  while (readRows < expectedRows && pages < 100) {
    const remainingMs = SNAPSHOT_INDEX_READ_BUDGET_MS - (Date.now() - startedAt);
    if (remainingMs <= 0) break;
    try {
      const { data, error: indexError } = await supabase
        .from("lead_sheet_audit_snapshot_entries")
        .select("record_key,record_version:lead_sheet_audit_record_versions!inner(content_hash)")
        .eq("run_id", run.id)
        .order("row_number", { ascending: true })
        .order("record_key", { ascending: true })
        .range(readRows, Math.min(readRows + AUDIT_SNAPSHOT_PAGE_SIZE, expectedRows) - 1)
        .abortSignal(AbortSignal.timeout(remainingMs));
      if (indexError || !Array.isArray(data) || data.length === 0 || readRows + data.length > expectedRows) break;
      pages += 1;
      readRows += data.length;
      for (const entry of data) {
        const version = Array.isArray(entry.record_version) ? entry.record_version[0] : entry.record_version;
        if (typeof entry.record_key === "string" && typeof version?.content_hash === "string") {
          hashes.set(entry.record_key, version.content_hash);
        }
      }
    } catch {
      // An unavailable optimisation must not turn normal edits into a failed
      // refresh. Unknown hashes are encrypted below; the RPC verifies that every
      // current entry resolves to a stored version in the same transaction.
      break;
    }
  }
  return { runId, hashes };
}

export async function captureLeadSheetAuditSnapshot(input: {
  dataSourceId: string;
  actorIdentifier?: string;
  headers: unknown[];
  rows: unknown[][];
  headerRow: number;
  brands: BrandReference[];
  brandAliases?: Record<string, string>;
  startedAt: string;
}): Promise<LeadAuditCaptureResult> {
  if (input.rows.length > MAX_AUDIT_ROWS) {
    throw new Error(`來源資料超出 ${MAX_AUDIT_ROWS} 筆處理範圍，今次未更新報表。`);
  }
  // Validate the key before reading or constructing any sensitive snapshot.
  decryptionKeyMap();

  const resolveBrandId = brandResolver({
    brands: input.brands,
    aliases: input.brandAliases ?? {},
  });
  const prepared = prepareLeadAuditRecords({
    headers: input.headers,
    rows: input.rows,
    hashIdentity: hmac,
    resolveBrandId,
    firstDataRowNumber: input.headerRow + 1,
  });
  const current: LeadAuditComparableRecord[] = prepared.records.map((record) => ({
    ...record,
    contentHash: hmac(canonicalJson(record.canonical)),
  }));
  const previous = await getPreviousSnapshotStorageIndex(input.dataSourceId);
  const versions = current
    .filter(
      (record) =>
        previous.hashes.get(record.recordKey) !== record.contentHash
    )
    .map((record) => encryptRecord({ dataSourceId: input.dataSourceId, record }));
  const completedAt = new Date().toISOString();
  const status = previous.runId ? "completed" : "baseline";
  const sheetChecksum = hmac(
    [...current]
      .sort((left, right) => left.recordKey.localeCompare(right.recordKey))
      .map((record) => `${record.recordKey}:${record.contentHash}`)
      .join("|")
  );
  const headersChecksum = hmac(JSON.stringify(input.headers.map(String)));
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase.rpc("commit_lead_sheet_audit_snapshot", {
    p_data_source_id: input.dataSourceId,
    p_previous_run_id: previous.runId,
    p_status: status,
    p_policy_version: LEAD_SOURCE_SNAPSHOT_POLICY_VERSION,
    p_row_count: current.length,
    p_sheet_checksum: sheetChecksum,
    p_headers_checksum: headersChecksum,
    p_actor_identifier: input.actorIdentifier || "google_sheets_sync",
    p_summary: {
      purpose: "validated_source_publication",
      rowChangeMonitoring: "retired",
    },
    p_versions: versions,
    p_entries: current.map((record) => ({
      recordKey: record.recordKey,
      contentHash: record.contentHash,
      rowNumber: record.rowNumber,
    })),
    p_changes: [],
    p_started_at: input.startedAt,
    p_completed_at: completedAt,
  });
  if (error) throw error;
  const result =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  return {
    runId: String(result.runId ?? ""),
    status,
    openAlerts: 0,
    warningCount: 0,
    criticalCount: 0,
    addedCount: 0,
    modifiedCount: 0,
    deletedCount: 0,
    quarantined: false,
    quarantineReason: null,
  };
}

function hkDate(value = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

/** A validated metric refresh can publish independently of the optional row archive. */
export async function deferLeadSheetAuditForDashboard(input: {
  dataSourceId: string;
  actorIdentifier?: string;
  startedAt: string;
}): Promise<LeadAuditCaptureResult> {
  const completedAt = new Date().toISOString();
  const supabase = createSupabaseAdminClient();
  // A failed archive must never become an accepted row-archive baseline. The
  // marker allows only this carrier to hold an encrypted aggregate snapshot.
  const { data, error } = await supabase.from("lead_sheet_audit_runs").insert({
    data_source_id: input.dataSourceId,
    status: "failed",
    policy_version: LEAD_SOURCE_SNAPSHOT_POLICY_VERSION,
    snapshot_date: hkDate(new Date(completedAt)),
    row_count: 0,
    actor_identifier: input.actorIdentifier || "google_sheets_sync",
    summary_json: { dashboardPublicationOnly: true },
    error_summary: "詳細行記錄留待下次同步保存。",
    started_at: input.startedAt,
    completed_at: completedAt,
  }).select("id").single();
  if (error || !data?.id) throw error || new Error("未能保存已核對嘅 Lead 數據。");
  return {
    runId: String(data.id),
    status: "failed",
    openAlerts: 0,
    warningCount: 1,
    criticalCount: 0,
    addedCount: 0,
    modifiedCount: 0,
    deletedCount: 0,
    quarantined: false,
    quarantineReason: null,
  };
}

export async function recordLeadSheetAuditFailure(input: {
  dataSourceId: string;
  actorIdentifier?: string;
  startedAt: string;
  error: unknown;
  diagnostic?: { reason: string; counts: Readonly<Record<string, number>>; phase: string; elapsedMs: number; readAttempts: ReadonlyArray<{ attempt: number; elapsedMs: number; reason: string; counts: Readonly<Record<string, number>> }> };
}) {
  const message =
    input.error instanceof Error && input.error.message.trim()
      ? input.error.message.trim().slice(0, 500)
      : "Lead Sheet audit snapshot failed.";
  const now = new Date().toISOString();
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase
    .from("lead_sheet_audit_runs")
    .insert({
      data_source_id: input.dataSourceId,
      previous_run_id: null,
      status: "failed",
      policy_version: LEAD_SOURCE_SNAPSHOT_POLICY_VERSION,
      snapshot_date: hkDate(),
      row_count: 0,
      actor_identifier: input.actorIdentifier || "google_sheets_sync",
      summary_json: input.diagnostic ? { syncFailure: input.diagnostic } : {},
      error_summary: message,
      started_at: input.startedAt,
      completed_at: now,
    });
  if (error) {
    console.warn("lead_sheet_audit_failure_record_failed", {
      code: error.code,
      message: error.message,
    });
    return;
  }
  // Retain the private diagnostic run for real synchronization failures. The
  // retired row-change monitor must not create another review/alert workload.
}

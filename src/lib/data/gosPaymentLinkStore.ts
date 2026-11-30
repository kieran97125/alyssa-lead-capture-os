import "server-only";

import { readGosPaymentLinkTab } from "@/lib/integrations/googleSheetsLeadTable";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const paymentHeaders = ["列數", "項目", "payment link", "QR", "連結編號", "到期日時"];
const sheetEpoch = Date.UTC(1899, 11, 30);
const hongKongOffset = 8 * 60 * 60 * 1000;
const dayMilliseconds = 24 * 60 * 60 * 1000;

function getPaymentUrl(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.host !== "link.kpay-group.com" || url.username || url.password || url.pathname === "/") return null;
    return url.href;
  } catch {
    return null;
  }
}

function getExpiry(serial: number | undefined) {
  if (typeof serial !== "number" || !Number.isFinite(serial)) return null;
  // Sheets serials store local wall-clock times. The payment tab uses Hong Kong time.
  const localTime = sheetEpoch + Math.round(serial * dayMilliseconds);
  if (localTime < Date.UTC(2000, 0, 1) || localTime >= Date.UTC(2100, 0, 1)) return null;
  return new Date(localTime - hongKongOffset).toISOString();
}

export async function readGosPaymentLinks() {
  const { data: source, error } = await createSupabaseAdminClient()
    .from("marketing_data_sources")
    .select("configuration")
    .eq("provider_key", "google_sheets")
    .eq("configuration->>sourceProfile", "alyssa_workspace_lead_funnel")
    .neq("status", "paused")
    .abortSignal(AbortSignal.timeout(5_000))
    .maybeSingle();
  if (error || !source?.configuration) throw new Error("未找到唯一已設定的 Lead Sheet 資料來源。");

  const { gridRows, sourceUrl, readAt } = await readGosPaymentLinkTab(source.configuration);
  const headers = gridRows[0].values ?? [];
  if (!paymentHeaders.every((header, index) => headers[index]?.formattedValue?.trim() === header)) {
    throw new Error("GOS 網上付款連結分頁欄位未能核實。");
  }
  const rows = gridRows.slice(1).flatMap(({ values }, index) => {
    if (!values) return [];
    const [, item, payment, , reference, expiry] = values;
    const name = item?.formattedValue?.trim();
    if (!name) return [];
    return [{
      rowNumber: index + 3,
      name,
      paymentUrl: getPaymentUrl(payment?.hyperlink || payment?.formattedValue),
      reference: reference?.formattedValue?.trim() ?? "",
      expiresAt: getExpiry(expiry?.effectiveValue?.numberValue),
    }];
  });
  return { sourceUrl, rows, readAt };
}

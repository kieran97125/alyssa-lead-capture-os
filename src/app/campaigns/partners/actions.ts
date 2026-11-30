"use server";
import { revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { getAcquisitionConfigurationData } from "@/lib/data/configuration";
import { createPartnerPromotionDraft, listPartnerRecords } from "@/lib/data/partnerPromotionStore";
import { isPartnerId, isPartnerKind, readPartnerIdentity } from "@/lib/acquisition/partnerPromotion";
import { PUBLIC_FORM_CONFIG_CACHE_TAG } from "@/lib/data/publicFormConfig";
import { canAccessInternalBrand, requireModuleAccess, verifyCurrentInternalAccess } from "@/lib/security/internalAccessServer";

export type PartnerCreationState = { error: string | null };
const str = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
export async function createPartnerPromotionAction(_state: PartnerCreationState, data: FormData): Promise<PartnerCreationState> {
  const session = await verifyCurrentInternalAccess();
  const permission = await requireModuleAccess("campaigns");
  if (!session.ok || !permission.allowed || session.access.source !== "supabase_auth") return { error: "請使用已授權的公司帳戶登入。" };
  const configuration = await getAcquisitionConfigurationData();
  if (!configuration.available || configuration.source !== "supabase") return { error: "正式療程資料暫時未能讀取，未有建立任何頁面。" };
  const config = configuration.config;
  const brand = config.brands.find(b => b.slug === "gos-beauty");
  if (!brand || !canAccessInternalBrand(session.access, brand.id)) return { error: "你未獲授權管理 GOS。" };
  const requestId = str(data, "requestId");
  if (!isPartnerId(requestId)) return { error: "請重新載入頁面。" };
  const selected = str(data, "existingPartner");
  let kind = str(data, "kind"), displayName = str(data, "displayName"), partnerId = requestId;
  let pageId = "";
  try {
    if (selected) {
      const record = (await listPartnerRecords(config.forms.filter(f => f.brandId === brand.id))).find(r => r.identity.partnerId === selected);
      if (!record) return { error: "合作人已變更，請重新載入。" };
      kind = record.identity.kind; displayName = record.identity.displayName; partnerId = record.identity.partnerId;
    }
    if (!isPartnerKind(kind)) return { error: "請選擇合作類型。" };
    const identity = readPartnerIdentity({ version: 1, promotionId: requestId, partnerId, kind, displayName,
      showPartnerName: data.get("showPartnerName") === "on", templatePageId: str(data, "templatePageId") || null });
    if (!identity) return { error: "請核對合作人名稱及共用療程模板。" };
    const banner = data.get("banner");
    if (!(banner instanceof File) || !banner.size) return { error: "請上載專屬 Banner。" };
    const result = await createPartnerPromotionDraft({ config, identity, brandId: brand.id, treatmentId: str(data, "treatmentId"),
      packageIds: data.getAll("packageIds").map(String), branchId: str(data, "branchId"), banner });
    pageId = result.record.pageId;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return { error: /[\u3400-\u9fff]/.test(message) ? message : "未能確認建立草稿，請保留相同資料重試。" };
  }
  revalidateTag(PUBLIC_FORM_CONFIG_CACHE_TAG, { expire: 0 });
  revalidatePath("/campaigns"); revalidatePath("/campaigns/partners"); revalidatePath("/landing-pages");
  redirect("/landing-pages/" + pageId + "?builder_status=" + encodeURIComponent("專屬優惠草稿已建立；請預覽並確認價格及素材後才發佈。"));
}

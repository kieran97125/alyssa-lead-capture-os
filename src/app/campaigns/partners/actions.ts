"use server";
import { revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { getAcquisitionConfigurationData } from "@/lib/data/configuration";
import { createPartnerPromotionDraft, listPartnerRecords, PartnerBannerPendingError, readPartnerRecord, restorePartnerDraftBanner } from "@/lib/data/partnerPromotionStore";
import { isPartnerId, isPartnerKind, readPartnerIdentity } from "@/lib/acquisition/partnerPromotion";
import { PUBLIC_FORM_CONFIG_CACHE_TAG } from "@/lib/data/publicFormConfig";
import { getGosAffiliateBrandId } from "@/lib/security/gosAffiliateAccess";
import { canAccessInternalBrand, requireModuleAccess, verifyCurrentInternalAccess } from "@/lib/security/internalAccessServer";

export type PartnerCreationState = { error: string | null; resumePageId?: string };
const str = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
export async function createPartnerPromotionAction(_state: PartnerCreationState, data: FormData): Promise<PartnerCreationState> {
  const session = await verifyCurrentInternalAccess();
  const permission = await requireModuleAccess("campaigns");
  if (!session.ok || !permission.allowed || session.access.source !== "supabase_auth") return { error: "請使用已授權的公司帳戶登入。" };
  const gosBrandId = await getGosAffiliateBrandId(session.access);
  if (!gosBrandId) return { error: "你未獲授權管理 GOS。" };
  const configuration = await getAcquisitionConfigurationData();
  if (!configuration.available || configuration.source !== "supabase") return { error: "正式療程資料暫時未能讀取，未有建立任何頁面。" };
  const config = configuration.config;
  const brand = config.brands.find(b => b.slug === "gos-beauty" && b.id === gosBrandId);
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
      showPartnerName: data.get("showPartnerName") === "on", templatePageId: str(data, "templatePageId") === "official" ? null : str(data, "templatePageId") || null });
    if (!identity) return { error: "請核對合作人名稱及共用療程模板。" };
    const banner = data.get("banner");
    if (!(banner instanceof File) || !banner.size) return { error: "請上載專屬 Banner。" };
    const result = await createPartnerPromotionDraft({ config, identity, brandId: brand.id, treatmentId: str(data, "treatmentId"),
      packageIds: data.getAll("packageIds").map(String), branchId: str(data, "branchId"), officialTemplate: str(data, "templatePageId") === "official", banner });
    pageId = result.record.pageId;
  } catch (error) {
    if (error instanceof PartnerBannerPendingError) {
      revalidatePath("/campaigns/partners"); revalidatePath("/landing-pages");
      return { error: error.message, resumePageId: error.pageId };
    }
    const message = error instanceof Error ? error.message : "";
    return { error: /[\u3400-\u9fff]/.test(message) ? message : "未能確認建立草稿，請保留相同資料重試。" };
  }
  revalidateTag(PUBLIC_FORM_CONFIG_CACHE_TAG, { expire: 0 });
  revalidatePath("/campaigns"); revalidatePath("/campaigns/partners"); revalidatePath("/landing-pages");
  redirect("/landing-pages/" + pageId + "?builder_status=" + encodeURIComponent("專屬優惠草稿已建立；請預覽並確認價格及素材後才發佈。"));
}

export async function restorePartnerBannerAction(_state: { message: string }, data: FormData) {
  const session = await verifyCurrentInternalAccess();
  const access = await requireModuleAccess("landing_pages");
  if (!session.ok || !access.allowed || session.access.source !== "supabase_auth") return { message: "請先登入有權管理此草稿的帳戶。" };
  const gosBrandId = await getGosAffiliateBrandId(session.access);
  if (!gosBrandId) return { message: "你未獲授權管理 GOS。" };
  try {
    const record = await readPartnerRecord(str(data, "promotionId"));
    const banner = data.get("banner");
    if (!record || record.brandId !== gosBrandId || !canAccessInternalBrand(session.access, record.brandId) || !(banner instanceof File)) return { message: "未能核對草稿及圖片。" };
    await restorePartnerDraftBanner(record, banner);
    revalidatePath("/landing-pages/" + record.pageId);
    return { message: "原有 Banner 已儲存，可重新預覽草稿。" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return { message: /[㐀-鿿]/.test(message) ? message : "未能核對圖片儲存狀態，請稍後再試。" };
  }
}

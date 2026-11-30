import "server-only";
import { designatedTreatmentSections, getGosTreatmentSource, gosOfficialTreatmentSections, GOS_SHARED_TEMPLATE } from "@/lib/acquisition/gosTreatmentLibrary";
import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { prepareManagedFormPayload } from "@/lib/data/formManagement";
import { getPublishedLandingPageBySlug, getLandingPageEditorState } from "@/lib/data/landingPageStore";
import { getResolvedLandingPageContentSections, type LandingPageContent, type LandingPageImageAssets } from "@/lib/data/landingPages";
import type { ConfigurationData, FormSetting } from "@/lib/data/configuration";
import { getGosPartnerOrigin, gosPartnerTemplate } from "@/lib/acquisition/gosPartnerBrand";
import {
  PARTNER_MEDIA_BUCKET, PARTNER_BANNER_MAX_BYTES, bannerFileType, isPartnerId, isPartnerToken, isPartnerPageReferrer,
  parsePartnerToken, readPartnerIdentity, partnerTokenBase, partnerMediaPath, isPartnerMediaPath,
  type PartnerIdentity,
} from "@/lib/acquisition/partnerPromotion";

type Dict = Record<string, unknown>;
const object = (v: unknown): Dict | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Dict : null;
export type PartnerRecord = { identity: PartnerIdentity; formId: string; formToken: string; brandId: string; pageId: string };
export function parsePartnerReceipt(requestId: string, response: unknown): PartnerRecord | null {
  const r = object(response), f = object(r?.form), p = object(r?.page);
  const identity = readPartnerIdentity(object(p?.content_json)?.partner_offer_v1);
  const token = parsePartnerToken(f?.public_form_token);
  if (!identity || !token || token.promotionId !== requestId || identity.promotionId !== requestId
    || token.kind !== identity.kind || !isPartnerId(f?.id) || !isPartnerId(f?.brand_id)
    || !isPartnerId(p?.id) || p?.brand_id !== f.brand_id || p?.form_id !== f.id || typeof f.public_form_token !== "string") return null;
  return { identity, formId: f.id, formToken: f.public_form_token, brandId: f.brand_id, pageId: p.id };
}
export async function readPartnerRecord(requestId: string): Promise<PartnerRecord | null> {
  if (!isPartnerId(requestId)) return null;
  const { data, error } = await createSupabaseAdminClient().from("acquisition_operation_receipts")
    .select("response_json").eq("operation", "create_assets").eq("request_id", requestId).maybeSingle();
  if (error) throw new Error("partner_registry_unavailable");
  return data ? parsePartnerReceipt(requestId, data.response_json) : null;
}
export async function listPartnerRecords(forms: FormSetting[]) {
  const records: PartnerRecord[] = [];
  const expected = forms.filter(form => isPartnerToken(form.publicFormToken));
  const ids = expected.map(form => parsePartnerToken(form.publicFormToken)?.promotionId);
  if (ids.some(id => !id)) throw new Error("partner_registry_invalid_token");
  const client = createSupabaseAdminClient();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100).filter((id): id is string => Boolean(id));
    const { data, error } = await client.from("acquisition_operation_receipts")
      .select("request_id,response_json").eq("operation", "create_assets").in("request_id", batch);
    if (error || !data || data.length !== batch.length) throw new Error("partner_registry_incomplete");
    for (const row of data) {
      const record = parsePartnerReceipt(String(row.request_id), row.response_json);
      if (!record || !expected.some(form => form.id === record.formId && form.brandId === record.brandId && form.publicFormToken === record.formToken)) throw new Error("partner_registry_mismatch");
      records.push(record);
    }
  }
  return records;
}
export async function readPartnerPage(record: PartnerRecord) {
  const { data, error } = await createSupabaseAdminClient().from("landing_pages")
    .select("id,slug,brand_id,form_id,status").eq("id", record.pageId).maybeSingle();
  if (error) throw new Error("partner_page_unavailable");
  if (!data || data.brand_id !== record.brandId || data.form_id !== record.formId) return null;
  return data;
}
export async function resolvePartnerCapture(form: {id: string; brand_id: string; public_form_token: string; allowed_domains?: unknown}, referer: string | null): Promise<PartnerIdentity | null> {
  if (!isPartnerToken(form.public_form_token)) return null;
  const token = parsePartnerToken(form.public_form_token);
  const record = token ? await readPartnerRecord(token.promotionId) : null;
  if (!record || record.formId !== form.id || record.brandId !== form.brand_id || record.formToken !== form.public_form_token) throw new Error("partner_capture_not_bound");
  const page = await readPartnerPage(record);
  if (!page || page.status !== "published" || !isPartnerPageReferrer(referer, page.slug, [getGosPartnerOrigin()])) throw new Error("partner_capture_page_required");
  const published = await getPublishedLandingPageBySlug(page.slug);
  if (!published || published.formId !== record.formId || published.brandId !== record.brandId) throw new Error("partner_capture_page_required");
  return record.identity;
}
async function decodePartnerBanner(promotionId: string, file: File) {
  if (!isPartnerId(promotionId) || !file.size || file.size > PARTNER_BANNER_MAX_BYTES) throw new Error("請選擇 700KB 以內的圖片。");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = bannerFileType(bytes);
  if (!type || type.mime !== file.type) throw new Error("請上載有效 JPG、PNG 或 WebP 圖片。");
  try {
    // Load native image decoding only for actual uploads; navigation and capture reads never need it.
    const { default: sharp } = await import("sharp");
    const decoder = sharp(bytes, { limitInputPixels: 12_000_000, failOn: "warning" });
    const meta = await decoder.metadata();
    if ((meta.pages ?? 1) !== 1 || type.mime !== "image/" + meta.format) throw new Error();
    await decoder.stats(); // Decode pixel data too, so truncated files do not become accepted drafts.
  } catch { throw new Error("未能讀取完整的靜態圖片，請重新選擇 Banner。"); }
  const filename = createHash("sha256").update(bytes).digest("hex") + "." + type.extension;
  return { bytes, filename, path: partnerMediaPath(promotionId, filename), contentType: type.mime };
}
export async function partnerBannerIsAvailable(brandId: string, promotionId: string, path: string) {
  if (!isPartnerId(brandId) || !isPartnerMediaPath(path) || !path.startsWith("/lp/partner-media/" + promotionId + "/")) return false;
  const filename = path.split("/").at(-1)!;
  const { data, error } = await createSupabaseAdminClient().storage.from(PARTNER_MEDIA_BUCKET).download([brandId, promotionId, filename].join("/"));
  if (error || !data || data.size > PARTNER_BANNER_MAX_BYTES) return false;
  const bytes = Buffer.from(await data.arrayBuffer());
  const type = bannerFileType(bytes);
  return !!type && filename === createHash("sha256").update(bytes).digest("hex") + "." + type.extension;
}
export class PartnerBannerPendingError extends Error {
  constructor(readonly pageId: string, message: string) { super(message); }
}
async function uploadAcceptedBanner(record: PartnerRecord, banner: Awaited<ReturnType<typeof decodePartnerBanner>>) {
  const promotionId = record.identity.promotionId;
  const key = [record.brandId, promotionId, banner.filename].join("/");
  const storage = createSupabaseAdminClient().storage;
  const settings = await storage.getBucket(PARTNER_MEDIA_BUCKET);
  if (settings.error || settings.data?.public !== false) {
    throw new Error("草稿已儲存，私人圖片儲存暫未就緒。稍後可在這份草稿重新上載同一張 Banner。");
  }
  const { error } = await storage.from(PARTNER_MEDIA_BUCKET)
    .upload(key, banner.bytes, { contentType: banner.contentType, upsert: false });
  if (error && !(await partnerBannerIsAvailable(record.brandId, promotionId, banner.path))) {
    throw new Error("草稿已儲存，Banner 暫時未能上載。可在此重試，或稍後到該草稿重新上載。");
  }
}
export async function restorePartnerDraftBanner(record: PartnerRecord, file: File) {
  const page = await readPartnerPage(record);
  const draft = page && await getLandingPageEditorState(record.pageId);
  if (!page || !draft?.canPersist || page.status === "archived" || draft.page.formId !== record.formId || draft.page.brandId !== record.brandId) {
    throw new Error("未能核實可編輯的合作頁草稿。");
  }
  const banner = await decodePartnerBanner(record.identity.promotionId, file);
  if (banner.path !== draft.page.heroImageUrl && banner.path !== draft.page.mobileHeroImageUrl) {
    throw new Error("這張圖片與草稿記錄不同。請用原來的 Banner 及瀏覽器重試，或在圖片欄儲存新的圖片連結。");
  }
  await uploadAcceptedBanner(record, banner);
}
export async function createPartnerPromotionDraft(input: {
  config: ConfigurationData; identity: PartnerIdentity; brandId: string; treatmentId: string;
  packageIds: string[]; branchId: string; banner: File; officialTemplate?: boolean;
}) {
  const { config, identity } = input;
  const brand = config.brands.find(b => b.id === input.brandId && b.slug === "gos-beauty");
  const treatment = config.treatments.find(t => t.id === input.treatmentId && t.brandId === brand?.id && t.status === "active");
  const branch = config.branches.find(b => b.id === input.branchId && b.brandId === brand?.id && b.status === "active");
  const packageIds = [...new Set(input.packageIds)];
  const offers = packageIds.map(id => config.packages.find(p => p.id === id && p.treatmentId === treatment?.id && p.status === "active"));
  if (!brand || !treatment || !branch || !packageIds.length || offers.some(p => !p)) throw new Error("請選擇 GOS 已啟用的療程、優惠及分店。");
  let template: Awaited<ReturnType<typeof getLandingPageEditorState>> = null;
  if (identity.templatePageId) {
    template = await getLandingPageEditorState(identity.templatePageId);
    const templateForm = config.forms.find(f => f.id === template?.page.formId);
    if (!template?.canPersist || template.page.brandId !== brand.id || template.page.treatmentId !== treatment.id
      || template.page.templateName !== GOS_SHARED_TEMPLATE || !templateForm || isPartnerToken(templateForm.publicFormToken) || template.page.status === "archived")
      throw new Error("共用素材模板必須屬於相同品牌及療程。");
  }
  const safeName = identity.kind.toUpperCase() + " · " + identity.displayName + " · " + treatment.name;
  const form = await prepareManagedFormPayload({
    formName: safeName.slice(0,160), brandId: brand.id,
    defaultTreatmentId: treatment.id, defaultPackageId: packageIds[0],
    packageSelectionMode: packageIds.length > 1 ? "customer_choice" : "fixed",
    packageIds, defaultBranchId: branch.id, branchIds: [branch.id],
    allowedDomains: [], placementKind: "landing_page", requestId: identity.promotionId,
  }, { gosPartner: true });
  if (!form.ok) throw new Error(form.message);
  const banner = await decodePartnerBanner(identity.promotionId, input.banner);
  const bannerUrl = banner.path;
  const official = input.officialTemplate && getGosTreatmentSource(brand.slug, treatment.slug);
  if (input.officialTemplate && (!official || template)) throw new Error("未能核實同一療程的 GOS 官網內容。");
  const contentSections = template ? designatedTreatmentSections(getResolvedLandingPageContentSections(template.page), template.page.faqs)
    : official ? gosOfficialTreatmentSections(brand.slug, treatment.slug) : [];
  const pageTitle = "GOS Beauty · " + (identity.showPartnerName ? identity.displayName + " 專屬優惠 · " : "專屬優惠 · ") + treatment.name;
  const content: LandingPageContent = {
    templateName: gosPartnerTemplate, testingStatus: "ready_for_testing",
    heroTitle: treatment.name, heroSubtitle: "專屬體驗優惠，登記後由 GOS Beauty 團隊確認預約及付款安排。",
    offerBadge: identity.showPartnerName ? identity.displayName + " 專屬優惠" : "專屬體驗優惠",
    offerHeadline: "選擇心水體驗優惠", offerBody: treatment.description || "了解療程及預約安排。",
    ctaText: "立即登記預約", secondaryCtaText: "", painPoints: [], benefits: [], trustItems: [], sections: [],
    processSteps: [], contentSections, faqs: [],
  };
  const imageAssets: LandingPageImageAssets = {
    heroImageUrl: bannerUrl, mobileHeroImageUrl: bannerUrl, offerImageUrl: "",
    treatmentImageUrl: "", processImage1Url: "", processImage2Url: "", processImage3Url: "",
    processImage4Url: "", processImage5Url: "", processImage6Url: "", trustImageUrl: "",
  };
  const slug = "gos-partner-" + identity.promotionId.replace(/-/g, "");
  // Retain the normal form's verified brand redirect and package/branch constraints.
  const payload = { brand_id: brand.id, form: { ...form.payload, token_base: partnerTokenBase(identity.kind) },
    page: { title: pageTitle.slice(0,200), slug, content_json: { ...content, ...(official ? { treatment_source: { url: official.url, version: official.version } } : {}), partner_offer_v1: identity }, image_assets_json: imageAssets } };
  const { data, error } = await createSupabaseAdminClient().rpc("create_acquisition_assets_v1", { p_request_id: identity.promotionId, p_payload: payload });
  const record = parsePartnerReceipt(identity.promotionId, data);
  if (error || !record) throw new Error("未能確認合作登記頁草稿；請用相同資料重試，不要重複建立。");
  try {
    await uploadAcceptedBanner(record, banner);
  } catch (error) {
    const message = error instanceof Error && /[㐀-鿿]/.test(error.message)
      ? error.message : "草稿已儲存，可在草稿內重新上載同一張 Banner。";
    throw new PartnerBannerPendingError(record.pageId, message);
  }
  return { record };
}
export async function canReadPartnerMedia(record: PartnerRecord, path: string, allowDraft: boolean) {
  if (!isPartnerMediaPath(path) || !path.startsWith("/lp/partner-media/" + record.identity.promotionId + "/")) return false;
  const row = await readPartnerPage(record);
  if (!row || row.status === "archived") return false;
  if (row.status === "published") {
    const page = await getPublishedLandingPageBySlug(row.slug);
    if (page?.formId === record.formId && page.brandId === record.brandId && (page.heroImageUrl === path || page.mobileHeroImageUrl === path)) return true;
  }
  if (!allowDraft) return false;
  const editor = await getLandingPageEditorState(record.pageId);
  return Boolean(editor?.canPersist && editor.page.brandId === record.brandId && editor.page.formId === record.formId && (editor.page.heroImageUrl === path || editor.page.mobileHeroImageUrl === path));
}

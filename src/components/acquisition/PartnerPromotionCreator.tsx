"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { SystemSubmitButton } from "@/components/system/SystemSubmitButton";
import { acquisitionFieldClass } from "@/components/acquisition/managedFormUi";
import { PARTNER_BANNER_MAX_BYTES, type PartnerKind } from "@/lib/acquisition/partnerPromotion";
import type { BranchSetting, TreatmentSetting, PackageSetting } from "@/lib/data/configuration";
import type { PartnerCreationState } from "@/app/campaigns/partners/actions";
export type PartnerCreatorProps = {
  requestId: string; treatments: TreatmentSetting[]; packages: PackageSetting[]; branches: BranchSetting[];
  templates: Array<{id: string; treatmentId: string; title: string}>;
  partners: Array<{id: string; kind: PartnerKind; name: string}>;
  action: (state: PartnerCreationState, data: FormData) => Promise<PartnerCreationState>;
};
const panel = "rounded-[var(--radius-panel)] border border-system-border bg-system-card p-5 sm:p-6";
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
async function prepareBanner(file: File) {
  if (!imageTypes.includes(file.type) || file.size > 25_000_000) throw new Error("請選擇 25MB 以內的 JPG、PNG 或 WebP。");
  const image = await createImageBitmap(file);
  try {
    if (!image.width || !image.height) throw new Error("未能讀取圖片。");
    // Preserve the banner's original aspect ratio, never crop the approved creative.
    const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
    if (!context) throw new Error("未能處理圖片。");
    const initialScale = Math.min(1, 2000 / Math.max(image.width, image.height));
    for (const scale of [initialScale, initialScale * .85, initialScale * .70, initialScale * .55]) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [.92, .84, .75, .65]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
        if (blob && blob.type === "image/webp" && blob.size <= PARTNER_BANNER_MAX_BYTES) return new File([blob], "partner-banner.webp", { type: blob.type });
      }
    }
    throw new Error("圖片未能壓縮至上載限制，請改用較細的 Banner。");
  } finally { image.close(); }
}
export function PartnerPromotionCreator({ requestId, treatments, packages, branches, templates, partners, action }: PartnerCreatorProps) {
  const [state, submit, pending] = useActionState(action, { error: null });
  const [selectedPartner, setSelectedPartner] = useState("");
  const [treatment, setTreatment] = useState(treatments[0]?.id || "");
  const [selectedOffers, setSelectedOffers] = useState<string[]>([]);
  const [template, setTemplate] = useState(templates.filter(t => t.treatmentId === treatments[0]?.id).length === 1 ? templates.find(t=>t.treatmentId===treatments[0]?.id)!.id : "");
  const [banner, setBanner] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [processing, setProcessing] = useState(false);
  const [imageError, setImageError] = useState("");
  const imageSequence = useRef(0);
  async function onBannerChange(file: File | null) {
    const seq = ++imageSequence.current;
    setBanner(null); setImageError(""); setProcessing(Boolean(file));
    if (!file) return;
    try { const prepared = await prepareBanner(file); if (seq === imageSequence.current) setBanner(prepared); }
    catch (error) { if (seq === imageSequence.current) setImageError(error instanceof Error ? error.message : "未能處理圖片，請重新選擇。"); }
    finally { if (seq === imageSequence.current) setProcessing(false); }
  }
  useEffect(() => { if (!banner) { setPreview(""); return; } const url = URL.createObjectURL(banner); setPreview(url); return () => URL.revokeObjectURL(url); }, [banner]);
  const offers = packages.filter(p => p.treatmentId === treatment && p.status === "active");
  const availableTemplates = templates.filter(t => t.treatmentId === treatment);
  const validFile = Boolean(banner && banner.size <= PARTNER_BANNER_MAX_BYTES && ["image/jpeg","image/png","image/webp"].includes(banner.type));
  return <form action={data=>{ if (banner && validFile && !processing) { data.set("banner",banner); submit(data); } }} className="grid gap-4">
    <input name="requestId" type="hidden" value={requestId}/>
    <section className={panel}><h2 className="text-lg font-semibold">1 · 合作人</h2>
      <label className="mt-4 block text-sm font-medium">合作人<select name="existingPartner" value={selectedPartner} onChange={e=>setSelectedPartner(e.target.value)} className={acquisitionFieldClass}><option value="">新增合作人</option>{partners.map(p=><option key={p.id} value={p.id}>{p.kind.toUpperCase()} · {p.name}</option>)}</select></label>
      {!selectedPartner && <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">合作類型<select name="kind" className={acquisitionFieldClass}><option value="guest">Guest</option><option value="koc">KOC</option><option value="kol">KOL</option></select></label>
        <label className="text-sm font-medium">合作人名稱<input name="displayName" required maxLength={100} className={acquisitionFieldClass} placeholder="姓名或合作名稱"/></label></div>}
      <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" name="showPartnerName" defaultChecked/>對外顯示合作人名稱</label>
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">2 · 療程及優惠</h2>
      <label className="mt-4 block text-sm font-medium">療程<select name="treatmentId" value={treatment} onChange={e=>{setTreatment(e.target.value);setSelectedOffers([]);const candidates=templates.filter(t=>t.treatmentId===e.target.value);setTemplate(candidates.length===1?candidates[0].id:"");}} className={acquisitionFieldClass}>{treatments.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <fieldset className="mt-4 grid gap-2"><legend className="mb-2 text-sm font-semibold">優惠（可選同一療程多個方案）</legend>{offers.map(p=><label key={p.id} className="flex items-start gap-3 rounded-[var(--radius-control)] border border-system-border p-3 text-sm"><input type="checkbox" name="packageIds" value={p.id} checked={selectedOffers.includes(p.id)} onChange={e=>setSelectedOffers(old=>e.target.checked?[...old,p.id]:old.filter(x=>x!==p.id))}/><span>{p.name} · {p.promoPrice ?? p.originalPrice ?? "由客服確認"} {p.promoPrice !== null || p.originalPrice !== null ? "HKD" : ""}</span></label>)}{!offers.length&&<p className="text-sm text-system-muted-foreground">請先喺療程設定加入優惠。</p>}</fieldset>
      <label className="mt-4 block text-sm font-medium">分店<select name="branchId" required className={acquisitionFieldClass}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <p className="mt-3 text-xs text-system-muted-foreground">價錢由 OS 現有 Offer 讀取；新增特別價請先設定正式優惠，唔會由 Banner 覆寫。</p>
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">3 · Banner 及共用素材</h2>
      <label className="mt-4 block text-sm font-medium">上載專屬 Banner<input type="file" name="banner" accept="image/jpeg,image/png,image/webp" required onChange={e=>void onBannerChange(e.target.files?.[0] ?? null)} className={acquisitionFieldClass}/></label>
      <p className="mt-2 text-xs text-system-muted-foreground">建議 1080×1350；支援 JPG、PNG、WebP，原圖 25MB 以內。系統按比例壓縮至 700KB 以內，唔會裁切 Banner。</p>
      {processing&&<p role="status" className="mt-2 text-sm text-system-muted-foreground">正在優化圖片…</p>}
      {imageError&&<p role="alert" className="mt-2 text-sm text-system-foreground">{imageError}</p>}
      {preview&&validFile&&<div className="mt-4 max-w-sm overflow-hidden rounded-[var(--radius-card)] border border-system-border bg-system-muted">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={preview} alt="專屬 Banner 預覽" className="w-full object-contain"/>
      </div>}
      <label className="mt-4 block text-sm font-medium">沿用療程過程素材<select name="templatePageId" value={template} onChange={e=>setTemplate(e.target.value)} className={acquisitionFieldClass}><option value="">不沿用（先建立基本頁）</option>{availableTemplates.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
      <p className="mt-2 text-xs text-system-muted-foreground">{availableTemplates.length ? "共用相同療程嘅過程圖及步驟，不複製原推廣價格或 CTA。" : "呢個療程未有共用模板。可先喺現有 Landing Page 編輯器建立一次，之後重用。"}</p>
    </section>
    {state.error&&<p role="alert" className="rounded-[var(--radius-control)] border border-system-border bg-system-card p-3 text-sm">{state.error}</p>}
    <SystemSubmitButton disabled={pending || processing || !validFile || !selectedOffers.length || !branches.length} pendingLabel="建立草稿中…">生成專屬登記頁草稿</SystemSubmitButton>
  </form>;
}

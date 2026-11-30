"use client";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { SystemSubmitButton } from "@/components/system/SystemSubmitButton";
import { acquisitionFieldClass } from "@/components/acquisition/managedFormUi";
import { getGosTreatmentSource } from "@/lib/acquisition/gosTreatmentLibrary";
import { preparePartnerBanner } from "@/lib/acquisition/preparePartnerBanner";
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
function defaultContent(treatment: TreatmentSetting | undefined, templates: PartnerCreatorProps["templates"]) {
  if (!treatment) return "";
  const candidates = templates.filter(t => t.treatmentId === treatment.id);
  if (candidates.length === 1) return candidates[0].id;
  return getGosTreatmentSource("gos-beauty", treatment.slug) ? "official" : "";
}
export function PartnerPromotionCreator({ requestId, treatments, packages, branches, templates, partners, action }: PartnerCreatorProps) {
  const [state, submit, pending] = useActionState(action, { error: null });
  const [selectedPartner, setSelectedPartner] = useState("");
  const [kind, setKind] = useState("guest");
  const [displayName, setDisplayName] = useState("");
  const [showPartnerName, setShowPartnerName] = useState(true);
  const [branch, setBranch] = useState(branches[0]?.id ?? "");
  const [treatment, setTreatment] = useState(treatments[0]?.id || "");
  const [selectedOffers, setSelectedOffers] = useState<string[]>([]);
  const [template, setTemplate] = useState(() => defaultContent(treatments[0], templates));
  const [banner, setBanner] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [processing, setProcessing] = useState(false);
  const [imageError, setImageError] = useState("");
  const imageSequence = useRef(0);
  async function onBannerChange(file: File | null) {
    const seq = ++imageSequence.current;
    setBanner(null); setPreview(""); setImageError(""); setProcessing(Boolean(file));
    if (!file) return;
    try {
      const prepared = await preparePartnerBanner(file);
      if (seq === imageSequence.current) {
        setPreview(URL.createObjectURL(prepared));
        setBanner(prepared);
      }
    }
    catch (error) { if (seq === imageSequence.current) setImageError(error instanceof Error ? error.message : "未能處理圖片，請重新選擇。"); }
    finally { if (seq === imageSequence.current) setProcessing(false); }
  }
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => () => { imageSequence.current += 1; }, []);
  const offers = packages.filter(p => p.treatmentId === treatment && p.status === "active");
  const availableTemplates = templates.filter(t => t.treatmentId === treatment);
  const official = getGosTreatmentSource("gos-beauty", treatments.find(t => t.id === treatment)?.slug ?? "");
  const validFile = Boolean(banner && banner.size <= PARTNER_BANNER_MAX_BYTES && ["image/jpeg","image/png","image/webp"].includes(banner.type));
  return <form action={data=>{ if (banner && validFile && !processing) { data.set("banner",banner); submit(data); } }} className="grid gap-4">
    <input name="requestId" type="hidden" value={requestId}/>
    <section className={panel}><h2 className="text-lg font-semibold">1 · 合作人</h2>
      <label className="mt-4 block text-sm font-medium">合作人<select name="existingPartner" value={selectedPartner} onChange={e=>setSelectedPartner(e.target.value)} className={acquisitionFieldClass}><option value="">新增合作人</option>{partners.map(p=><option key={p.id} value={p.id}>{p.kind.toUpperCase()} · {p.name}</option>)}</select></label>
      {!selectedPartner && <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">合作類型<select name="kind" value={kind} onChange={e => setKind(e.target.value)} className={acquisitionFieldClass}><option value="guest">Guest</option><option value="koc">KOC</option><option value="kol">KOL</option></select></label>
        <label className="text-sm font-medium">合作人名稱<input name="displayName" value={displayName} onChange={e => setDisplayName(e.target.value)} required maxLength={100} className={acquisitionFieldClass} placeholder="姓名或合作名稱"/></label></div>}
      <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" name="showPartnerName" checked={showPartnerName} onChange={e => setShowPartnerName(e.target.checked)}/>對外顯示合作人名稱</label>
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">2 · 療程及優惠</h2>
      <label className="mt-4 block text-sm font-medium">療程<select name="treatmentId" value={treatment} onChange={e=>{setTreatment(e.target.value);setSelectedOffers([]);setTemplate(defaultContent(treatments.find(t => t.id === e.target.value), templates));}} className={acquisitionFieldClass}>{treatments.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <fieldset className="mt-4 grid gap-2"><legend className="mb-2 text-sm font-semibold">優惠（可選同一療程多個方案）</legend>{offers.map(p=><label key={p.id} className="flex items-start gap-3 rounded-[var(--radius-control)] border border-system-border p-3 text-sm"><input type="checkbox" name="packageIds" value={p.id} checked={selectedOffers.includes(p.id)} onChange={e=>setSelectedOffers(old=>e.target.checked?[...old,p.id]:old.filter(x=>x!==p.id))}/><span>{p.name} · {p.promoPrice ?? p.originalPrice ?? "由客服確認"} {p.promoPrice !== null || p.originalPrice !== null ? "HKD" : ""}</span></label>)}{!offers.length&&<p className="text-sm text-system-muted-foreground">請先喺療程設定加入優惠。</p>}</fieldset>
      <label className="mt-4 block text-sm font-medium">分店<select name="branchId" value={branch} onChange={e => setBranch(e.target.value)} required className={acquisitionFieldClass}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <p className="mt-3 text-xs text-system-muted-foreground">價錢由 OS 現有 Offer 讀取；新增特別價請先設定正式優惠，唔會由 Banner 覆寫。</p>
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">3 · Banner 及共用素材</h2>
      <label className="mt-4 block text-sm font-medium">上載專屬 Banner<input type="file" name="banner" accept="image/jpeg,image/png,image/webp" required={!banner} onChange={e=>void onBannerChange(e.target.files?.[0] ?? null)} className={acquisitionFieldClass}/></label>
      <p className="mt-2 text-xs text-system-muted-foreground">建議 1080×1350；支援 JPG、PNG、WebP，原圖 25MB 以內。系統按比例壓縮至 700KB 以內，唔會裁切 Banner。</p>
      {processing&&<p role="status" className="mt-2 text-sm text-system-muted-foreground">正在優化圖片…</p>}
      {imageError&&<p role="alert" className="mt-2 text-sm text-system-foreground">{imageError}</p>}
      {preview&&validFile&&<div className="mt-4 max-w-sm overflow-hidden rounded-[var(--radius-card)] border border-system-border bg-system-muted">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={preview} alt="專屬 Banner 預覽" className="w-full object-contain"/>
      </div>}
      <label className="mt-4 block text-sm font-medium">共用療程內容<select name="templatePageId" value={template} onChange={e=>setTemplate(e.target.value)} className={acquisitionFieldClass}><option value="">不沿用（先建立基本頁）</option>{official && <option value="official">GOS 官網 · 療程介紹及常見問題</option>}{availableTemplates.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
      <p className="mt-2 text-xs text-system-muted-foreground">{template === "official" && official
        ? <><a href={official.url} target="_blank" rel="noreferrer" className="underline">查看 GOS 官網來源</a> · 已核對 {official.version}。優惠價格另按上面揀選嘅方案。</>
        : "可喺同一療程嘅廣告頁編輯器，將已核對嘅療程介紹、圖片及常見問題標示為共用模板。"}</p>
    </section>
    {state.error&&<p role="alert" className="rounded-[var(--radius-control)] border border-system-border bg-system-card p-3 text-sm">{state.error} {state.resumePageId && <Link className="font-medium underline" href={"/landing-pages/" + state.resumePageId}>開啟已儲存草稿</Link>}</p>}
    <SystemSubmitButton disabled={pending || processing || !validFile || !selectedOffers.length || !branches.length} pendingLabel="建立草稿中…">生成專屬登記頁草稿</SystemSubmitButton>
  </form>;
}

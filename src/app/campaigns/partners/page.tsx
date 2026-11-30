import { GOS_SHARED_TEMPLATE } from "@/lib/acquisition/gosTreatmentLibrary";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CopyButton } from "@/components/alyssa/CopyButton";
import { AppNav } from "@/components/alyssa/AppNav";
import { SystemButton } from "@/components/system/SystemButton";
import { PartnerPromotionCreator } from "@/components/acquisition/PartnerPromotionCreator";
import { getAcquisitionConfigurationData } from "@/lib/data/configuration";
import { getLandingPageList } from "@/lib/data/landingPageStore";
import { listPartnerRecords } from "@/lib/data/partnerPromotionStore";
import { getGosPartnerUrl } from "@/lib/acquisition/gosPartnerBrand";
import { isPartnerToken } from "@/lib/acquisition/partnerPromotion";
import { canAccessInternalBrand, requireModuleAccess } from "@/lib/security/internalAccessServer";
import { readPartnerPerformance } from "@/lib/data/partnerPerformanceStore";
import { createPartnerPromotionAction } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const panel = "rounded-[var(--radius-panel)] border border-system-border bg-system-card p-5 sm:p-6";
export default async function PartnerPromotionsPage() {
  const access = await requireModuleAccess("campaigns");
  if (!access.allowed || access.access.source !== "supabase_auth") redirect("/login?next=/campaigns/partners");
  const [catalogue, pages] = await Promise.all([getAcquisitionConfigurationData(), getLandingPageList()]);
  if (!catalogue.available || catalogue.source !== "supabase" || !pages.available) return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>正式設定暫時未能完整讀取，請重新載入。</section></main>;
  const config = catalogue.config;
  const brand = config.brands.find(b=>b.slug==="gos-beauty");
  if (!brand || !canAccessInternalBrand(access.access, brand.id)) return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>你未獲授權管理 GOS 合作優惠。</section></main>;
  const forms = config.forms.filter(f=>f.brandId===brand.id);
  const activeTreatments = config.treatments.filter(t=>t.brandId===brand.id && t.status==="active");
  const treatmentIds = new Set(activeTreatments.map(t=>t.id));
  let records: Awaited<ReturnType<typeof listPartnerRecords>>;
  try { records = await listPartnerRecords(forms); } catch { return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>合作頁身份記錄未能完整核實，暫停新增以免重複。</section></main>; }
  const partners = [...new Map(records.map(r=>[r.identity.partnerId,{ id:r.identity.partnerId, kind:r.identity.kind, name:r.identity.displayName }])).values()];
  const templates = pages.pages.filter(p=>p.brandId===brand.id && p.status!=="archived" && p.templateName === GOS_SHARED_TEMPLATE && forms.some(f=>f.id===p.formId&&!isPartnerToken(f.publicFormToken)))
    .map(p=>({id:p.id,treatmentId:p.treatmentId,title:p.title}));
  const dashboardAccess = await requireModuleAccess("dashboard");
  const dashboard = dashboardAccess.allowed && canAccessInternalBrand(dashboardAccess.access, brand.id) && records.length
    ? await readPartnerPerformance(brand.id, records).catch(() => null) : null;
  return <main className="alyssa-shell"><AppNav/><div className="mx-auto grid max-w-7xl gap-6 px-4 py-7 sm:px-6">
    <header className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold tracking-widest text-system-muted-foreground">GOS BEAUTY · PARTNER OFFERS</p><h1 className="mt-2 text-3xl font-semibold text-system-foreground">合作人專屬優惠</h1><p className="mt-2 text-sm text-system-muted-foreground">共用療程素材、獨立登記身份及成效。無優惠碼，唔需要建立 Wix 網頁。</p></div><SystemButton variant="outline" nativeButton={false} render={<Link href="/campaigns"/>}>返回推廣管理</SystemButton></header>
    <section className={panel}><h2 className="text-lg font-semibold">合作頁及成效</h2>
      <p className="mt-2 text-xs text-system-muted-foreground">{dashboard ? `${dashboard.startDate} 至 ${dashboard.endDate} · 已核實專屬頁登記及 Lead Sheet 首次來源。快照時間 ${new Date(dashboard.loadedAt).toLocaleString("zh-HK", { timeZone: "Asia/Hong_Kong" })}（香港時間）。` : records.length ? "暫未能核對登記及 Lead Sheet 成效。" : "建立合作頁後可查看登記、預約及到店數字。"}</p>
      <div className="mt-4 grid gap-3">{records.map(record=>{
        const page=pages.pages.find(p=>p.id===record.pageId && p.formId===record.formId && p.brandId===brand.id);
        const form=forms.find(f=>f.id===record.formId);
        const totals = dashboard?.totals.get(record.identity.promotionId);
        const published = page?.status === "published" && form?.status === "active" && page.publishedSlug;
        const shareUrl = published ? getGosPartnerUrl(published) : null;
        let state = "草稿";
        if (!page || !form) state = "頁面或表格待核對";
        else if (page.status === "archived") state = "頁面已封存";
        else if (form.status !== "active") state = "表格已停用";
        else if (published) state = shareUrl ? "已發佈" : "待接駁 GOS Beauty 網域";
        const treatment = config.treatments.find(t => t.id === page?.treatmentId);
        return <article key={record.identity.promotionId} className="grid gap-2 rounded-[var(--radius-card)] border border-system-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>{record.identity.kind.toUpperCase()} · {record.identity.displayName}</strong>
            <span className="text-xs text-system-muted-foreground">{state}</span>
          </div>
          {treatment && <p className="text-sm font-medium">{treatment.name}</p>}
          <p className="text-sm text-system-muted-foreground">Lead {totals?.leads ?? "—"} · Book {totals?.bookings ?? "—"} · Show {totals?.shows ?? "—"}</p>
          {totals && (totals.awaitingSheet > 0 || totals.unverified > 0) &&
            <p className="text-xs text-system-muted-foreground">待同步或更新快照 {totals.awaitingSheet} · 首次來源待核對 {totals.unverified}</p>}
          {page && <div className="flex flex-wrap gap-4 text-sm font-semibold underline">
            <Link href={`/landing-pages/${page.id}`}>編輯優惠</Link>
            <Link href={`/landing-pages/${page.id}/preview`}>內部預覽</Link>
          </div>}
          {shareUrl && <div className="flex flex-wrap items-center gap-3">
            <CopyButton value={shareUrl} label="複製專屬登記連結" />
            <a className="break-all text-sm underline" href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a>
          </div>}
        </article>;
      })}{!records.length&&<p className="text-sm text-system-muted-foreground">未建立合作人專屬優惠。</p>}</div>
    </section>
    <PartnerPromotionCreator requestId={randomUUID()} treatments={activeTreatments} packages={config.packages.filter(p=>treatmentIds.has(p.treatmentId)&&p.status==="active")} branches={config.branches.filter(b=>b.brandId===brand.id&&b.status==="active")} templates={templates} partners={partners} action={createPartnerPromotionAction}/>
  </div></main>;
}

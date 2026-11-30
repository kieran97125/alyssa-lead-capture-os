import { GOS_SHARED_TEMPLATE } from "@/lib/acquisition/gosTreatmentLibrary";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CopyButton } from "@/components/alyssa/CopyButton";
import { AppNav } from "@/components/alyssa/AppNav";
import { SystemButton } from "@/components/system/SystemButton";
import { PartnerPromotionCreator } from "@/components/acquisition/PartnerPromotionCreator";
import { getAcquisitionConfigurationData } from "@/lib/data/configuration";
import { getLandingPageList } from "@/lib/data/landingPageStore";
import { listPartnerRecords } from "@/lib/data/partnerPromotionStore";
import { getGosPartnerUrl } from "@/lib/acquisition/gosPartnerBrand";
import { isPartnerToken } from "@/lib/acquisition/partnerPromotion";
import { groupPartnerPromotions, type PartnerRollup } from "@/lib/acquisition/partnerRollup";
import { canAccessInternalBrand, requireModuleAccess } from "@/lib/security/internalAccessServer";
import { readPartnerPerformance } from "@/lib/data/partnerPerformanceStore";
import { getGosAffiliateBrandId } from "@/lib/security/gosAffiliateAccess";
import { createPartnerPromotionAction } from "./actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const panel = "rounded-[var(--radius-panel)] border border-system-border bg-system-card p-5 sm:p-6";
export default async function PartnerPromotionsPage() {
  const access = await requireModuleAccess("campaigns");
  if (!access.allowed || access.access.source !== "supabase_auth") redirect("/login?next=/campaigns/partners");
  const gosBrandId = await getGosAffiliateBrandId(access.access);
  if (!gosBrandId) notFound();
  const [catalogue, pages] = await Promise.all([getAcquisitionConfigurationData(), getLandingPageList()]);
  if (!catalogue.available || catalogue.source !== "supabase" || !pages.available) return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>正式設定暫時未能完整讀取，請重新載入。</section></main>;
  const config = catalogue.config;
  const brand = config.brands.find(b=>b.slug==="gos-beauty" && b.id===gosBrandId);
  if (!brand || !canAccessInternalBrand(access.access, brand.id)) return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>你未獲授權管理 GOS 合作優惠。</section></main>;
  const forms = config.forms.filter(f=>f.brandId===brand.id);
  const activeTreatments = config.treatments.filter(t=>t.brandId===brand.id && t.status==="active");
  const treatmentIds = new Set(activeTreatments.map(t=>t.id));
  let records: Awaited<ReturnType<typeof listPartnerRecords>>;
  try { records = await listPartnerRecords(forms); } catch { return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>合作頁身份記錄未能完整核實，暫停新增以免重複。</section></main>; }
  const templates = pages.pages.filter(p=>p.brandId===brand.id && p.status!=="archived" && p.templateName === GOS_SHARED_TEMPLATE && forms.some(f=>f.id===p.formId&&!isPartnerToken(f.publicFormToken)))
    .map(p=>({id:p.id,treatmentId:p.treatmentId,title:p.title}));
  const dashboardAccess = await requireModuleAccess("dashboard");
  const dashboard = dashboardAccess.allowed && canAccessInternalBrand(dashboardAccess.access, brand.id) && records.length
    ? await readPartnerPerformance(brand.id, records).catch(() => null) : null;
  let grouped: PartnerRollup<(typeof records)[number]>[];
  try { grouped = groupPartnerPromotions(records, dashboard?.totals); }
  catch { return <main className="alyssa-shell"><AppNav/><section role="alert" className={panel}>合作人身份記錄有衝突，未能安全匯總成效。請聯絡管理員核對。</section></main>; }
  const partners = grouped.map(group => ({ id: group.partnerId, kind: group.kind, name: group.name }));
  return <main className="alyssa-shell"><AppNav/><div className="mx-auto grid max-w-7xl gap-6 px-4 py-7 sm:px-6">
    <header className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold tracking-widest text-system-muted-foreground">GOS BEAUTY · AFFILIATE MANAGEMENT</p><h1 className="mt-2 text-3xl font-semibold text-system-foreground">合作人營銷管理</h1><p className="mt-2 text-sm text-system-muted-foreground">Affiliate Management System · 管理 Guest、KOC、KOL 及專屬優惠；按合作人匯總 Lead／Book／Show。</p></div>
      <div className="flex flex-wrap gap-2">
        <SystemButton nativeButton={false} render={<Link href="/campaigns/partners/payments" />}>GOS 網上付款連結</SystemButton>
        <SystemButton variant="outline" nativeButton={false} render={<Link href="/campaigns"/>}>返回推廣管理</SystemButton>
      </div>
    </header>
    <section className={panel}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">合作人成效總覽</h2><p className="mt-1 text-sm text-system-muted-foreground">{grouped.length} 位合作人 · {grouped.reduce((sum, group) => sum + group.records.length, 0)} 個優惠（包括已封存）</p></div><a href="#create-partner-offer" className="text-sm font-semibold text-system-primary underline underline-offset-4">新增專屬優惠</a></div>
      <p className="mt-2 text-xs text-system-muted-foreground">{dashboard ? `${dashboard.startDate} 至 ${dashboard.endDate} · 已核實專屬頁登記及 Lead Sheet 首次來源。快照時間 ${new Date(dashboard.loadedAt).toLocaleString("zh-HK", { timeZone: "Asia/Hong_Kong" })}（香港時間）。` : records.length ? "暫未能核對登記及 Lead Sheet 成效。" : "建立合作頁後可查看登記、預約及到店數字。"}</p>
      <p className="mt-2 text-xs text-system-muted-foreground">每位合作人的數字包括所有優惠及已封存優惠；同一客人按現有 GOS Lead Sheet 首次來源歸因，不重新計算登記次數。未核對的數字獨立列示。</p>
      <div className="mt-4 grid gap-4">{grouped.map(group => (
        <article key={group.key} className="min-w-0 rounded-[var(--radius-card)] border border-system-border p-4 sm:p-5" data-testid="partner-rollup">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 break-words text-base font-semibold">{group.kind.toUpperCase()} · {group.name}</h3>
            <span className="text-xs text-system-muted-foreground">{group.records.length} 個優惠</span>
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3 border-y border-system-border py-3">
            {([{ label: "Lead", value: group.totals?.leads }, { label: "Book", value: group.totals?.bookings }, { label: "Show", value: group.totals?.shows }]).map(metric => (
              <div key={metric.label} className="min-w-0"><dt className="text-xs font-medium text-system-muted-foreground">{metric.label}</dt><dd className="mt-1 text-2xl font-semibold tabular-nums">{metric.value ?? "—"}</dd></div>
            ))}
          </dl>
          {group.totals ? ((group.totals.awaitingSheet > 0 || group.totals.unverified > 0) && <p className="mt-2 text-xs text-system-muted-foreground">待同步或更新快照 {group.totals.awaitingSheet} · 首次來源待核對 {group.totals.unverified}</p>) : <p className="mt-2 text-xs text-system-muted-foreground">未能核實全部優惠數字，不顯示不完整的合計。</p>}
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-semibold text-system-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-system-ring">查看 {group.records.length} 個優惠及專屬連結</summary>
            <div className="mt-3 grid gap-3">{group.records.map(record=>{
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
        return <section key={record.identity.promotionId} className="grid min-w-0 gap-2 rounded-[var(--radius-card)] border border-system-border p-4" data-testid="partner-promotion-detail">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="min-w-0 break-words">{page?.title || form?.formName || treatment?.name || "優惠待核對"}</strong>
            <span className="text-xs text-system-muted-foreground">{state}</span>
          </div>
          {treatment && <p className="text-sm text-system-muted-foreground">{treatment.name}</p>}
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
        </section>;
      })}</div></details></article>))}{!grouped.length&&<p className="text-sm text-system-muted-foreground">未建立合作人專屬優惠。</p>}</div>
    </section>
    <section id="create-partner-offer" className="grid gap-3 scroll-mt-6"><h2 className="text-xl font-semibold">建立合作人專屬優惠</h2><PartnerPromotionCreator requestId={randomUUID()} treatments={activeTreatments} packages={config.packages.filter(p=>treatmentIds.has(p.treatmentId)&&p.status==="active")} branches={config.branches.filter(b=>b.brandId===brand.id&&b.status==="active")} templates={templates} partners={partners} action={createPartnerPromotionAction}/></section>
  </div></main>;
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AppNav } from "@/components/alyssa/AppNav";
import { GosPaymentDirectory } from "@/components/acquisition/GosPaymentDirectory";
import { SystemButton } from "@/components/system/SystemButton";
import { buildGosPaymentDirectory } from "@/lib/acquisition/gosPaymentDirectory";
import { getAcquisitionConfigurationData } from "@/lib/data/configuration";
import { readGosPaymentLinks } from "@/lib/data/gosPaymentLinkStore";
import { getLandingPageList } from "@/lib/data/landingPageStore";
import { listPartnerRecords } from "@/lib/data/partnerPromotionStore";
import { canAccessInternalBrand, requireModuleAccess } from "@/lib/security/internalAccessServer";
import { getGosAffiliateBrandId } from "@/lib/security/gosAffiliateAccess";

export const dynamic = "force-dynamic";

export default async function GosPartnerPaymentsPage() {
  const access = await requireModuleAccess("campaigns");
  if (!access.allowed || access.access.source !== "supabase_auth") redirect("/login?next=/campaigns/partners/payments");

  const gosBrandId = await getGosAffiliateBrandId(access.access);
  if (!gosBrandId) notFound();
  const catalogue = await getAcquisitionConfigurationData();
  const brand = catalogue.config?.brands.find(item => item.slug === "gos-beauty" && item.id === gosBrandId);
  if (catalogue.available && (!brand || !canAccessInternalBrand(access.access, brand.id))) notFound();

  let content = <p role="alert" className="rounded-[var(--radius-panel)] border border-system-border bg-system-card p-5 text-sm">暫時未能讀取 GOS 付款資料，請重新載入。</p>;
  if (catalogue.available && catalogue.source === "supabase" && brand) {
    const forms = catalogue.config.forms.filter(form => form.brandId === brand.id);
    const [paymentSheet, records, pages] = await Promise.all([
      readGosPaymentLinks().catch(() => null),
      listPartnerRecords(forms).catch(() => null),
      getLandingPageList().catch(() => null),
    ]);
    if (paymentSheet) {
      let partnerDataAvailable = !!records && pages?.available === true;
      const input = { config: catalogue.config, brandId: brand.id, sheetRows: paymentSheet.rows, pages: pages?.pages ?? [] };
      let directory: ReturnType<typeof buildGosPaymentDirectory>;
      try {
        directory = buildGosPaymentDirectory({ ...input, records: partnerDataAvailable && records ? records : [] });
      } catch {
        partnerDataAvailable = false;
        directory = buildGosPaymentDirectory({ ...input, records: [] });
      }
      content = <GosPaymentDirectory directory={directory} sourceUrl={paymentSheet.sourceUrl}
        readAt={paymentSheet.readAt} partnerDataAvailable={partnerDataAvailable} />;
    }
  }

  return <main className="alyssa-shell"><AppNav />
    <div className="mx-auto grid max-w-5xl gap-5 px-4 py-7 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">GOS 網上付款連結</h1>
          <p className="mt-2 text-sm text-system-muted-foreground">同一個療程優惠，官網登記同合作人專屬登記共用一條 KPay 連結。</p>
        </div>
        <SystemButton variant="outline" nativeButton={false} render={<Link href="/campaigns/partners" />}>返回合作人管理</SystemButton>
      </header>
      {content}
    </div>
  </main>;
}

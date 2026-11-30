"use client";

import { useState } from "react";
import { CopyButton } from "@/components/alyssa/CopyButton";
import { SystemButton } from "@/components/system/SystemButton";
import type { buildGosPaymentDirectory, PaymentOffer, SheetRow } from "@/lib/acquisition/gosPaymentDirectory";

const hongKongDateTime = new Intl.DateTimeFormat("zh-HK", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Hong_Kong",
});
const searchable = (value: string) => value.normalize("NFKC").toLowerCase();
const sectionClass = "rounded-[var(--radius-panel)] border border-system-border bg-system-card";

function PaymentLink({ link, ambiguous, asOf, allowCopy = true }: { link: SheetRow | null; ambiguous?: boolean; asOf: number; allowCopy?: boolean }) {
  if (ambiguous || !link) return <span className="text-sm text-system-muted-foreground">{ambiguous ? "有多個對應項目，待核對" : "付款分頁未有對應連結"}</span>;
  const expiry = link.expiresAt ? Date.parse(link.expiresAt) : NaN;
  const usable = allowCopy && Number.isFinite(expiry) && expiry > asOf;
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
    <div className="text-xs leading-5 text-system-muted-foreground">
      {link.reference && <p>編號 {link.reference}</p>}
      <p>{!Number.isFinite(expiry) ? "到期日待核對" : `${expiry <= asOf ? "已到期" : "到期"} ${hongKongDateTime.format(expiry)}`}</p>
      {!link.paymentUrl && <p>KPay 網址待核對</p>}
    </div>
    {usable && link.paymentUrl && <CopyButton value={link.paymentUrl} label="複製付款連結" />}
  </div>;
}

function OfferRow({ offer, asOf }: { offer: PaymentOffer; asOf: number }) {
  return <li className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(17rem,auto)] sm:items-center sm:px-5">
    <div className="min-w-0">
      <p className="break-words text-sm font-medium">{offer.name}</p>
      <p className="text-xs text-system-muted-foreground">{offer.price}</p>
    </div>
    <PaymentLink link={offer.link} ambiguous={offer.ambiguous} asOf={asOf} />
  </li>;
}

export function GosPaymentDirectory({ directory, sourceUrl, readAt, partnerDataAvailable = true }: {
  directory: ReturnType<typeof buildGosPaymentDirectory>;
  sourceUrl: string;
  readAt: string;
  partnerDataAvailable?: boolean;
}) {
  const [view, setView] = useState<"treatments" | "partners">("treatments");
  const [query, setQuery] = useState("");
  const term = searchable(query.trim());
  const matches = (value: string) => searchable(value).includes(term);
  const treatments = directory.treatments.map(treatment => ({ ...treatment,
    offers: treatment.offers.filter(offer => matches(`${treatment.name} ${offer.name} ${offer.price}`)),
  })).filter(treatment => treatment.offers.length);
  const partners = directory.partners.map(partner => ({ ...partner,
    promotions: partner.promotions.filter(promotion => matches(`${partner.name} ${partner.kind} ${promotion.title} ${promotion.offers.map(offer => offer.name).join(" ")}`)),
  })).filter(partner => partner.promotions.length);
  const unmatched = directory.unmatched.filter(row => matches(row.name));
  const asOf = Date.parse(readAt);

  return <div className="grid gap-4" data-testid="gos-payment-directory">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <SystemButton variant="outline" density="compact" nativeButton={false} render={<a href={sourceUrl} target="_blank" rel="noreferrer" />}>開啟 Lead Sheet 付款分頁</SystemButton>
        <p className="mt-2 text-xs text-system-muted-foreground">讀取時間 {hongKongDateTime.format(asOf)}（香港時間）</p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="付款連結視圖">
        <SystemButton variant={view === "treatments" ? "default" : "outline"} aria-pressed={view === "treatments"} onClick={() => { if (view !== "treatments") { setView("treatments"); setQuery(""); } }}>按療程優惠</SystemButton>
        <SystemButton variant={view === "partners" ? "default" : "outline"} aria-pressed={view === "partners"} onClick={() => { if (view !== "partners") { setView("partners"); setQuery(""); } }}>按合作人</SystemButton>
      </div>
    </div>
    <label className="grid gap-1.5 text-sm font-medium sm:max-w-sm">
      {view === "treatments" ? "搜尋療程優惠" : "搜尋 KOL、KOC 或優惠"}
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        className="h-10 w-full rounded-[var(--radius-control)] border border-system-border bg-system-card px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-system-ring" />
    </label>
    <p className="text-xs leading-5 text-system-muted-foreground">金額取自 OS 優惠。付款分頁記錄連結同到期日，改價後請先核對 KPay 商品金額。</p>
    {view === "treatments" ? <div className="grid gap-3">
      {treatments.map(treatment => <section key={treatment.name} className={sectionClass}>
        <h2 className="border-b border-system-border px-4 py-3 text-base font-semibold sm:px-5">{treatment.name}</h2>
        <ul className="divide-y divide-system-border">{treatment.offers.map(offer => <OfferRow key={offer.id} offer={offer} asOf={asOf} />)}</ul>
      </section>)}
      {unmatched.length > 0 && <section className={sectionClass}>
        <h2 className="border-b border-system-border px-4 py-3 text-base font-semibold sm:px-5">付款分頁內未配對嘅項目</h2>
        <ul className="divide-y divide-system-border">{unmatched.map(row => <li key={row.rowNumber} className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(17rem,auto)] sm:items-center sm:px-5">
          <div><p className="font-medium">{row.name}</p><p className="mt-1 text-xs text-system-muted-foreground">Lead Sheet 第 {row.rowNumber} 行</p></div>
          <PaymentLink link={row} asOf={asOf} allowCopy={false} />
        </li>)}</ul>
      </section>}
      {!treatments.length && !unmatched.length && <p role="status" className="text-sm text-system-muted-foreground">搵唔到符合搜尋嘅療程優惠。</p>}
    </div> : <div className="grid gap-3">
      {partners.map(partner => <section key={partner.id} className={sectionClass}>
        <h2 className="border-b border-system-border px-4 py-3 text-base font-semibold sm:px-5">{partner.kind.toUpperCase()} · {partner.name}</h2>
        {partner.promotions.map(promotion => <div key={promotion.id} className="border-b border-system-border last:border-b-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 bg-system-muted/40 px-4 py-2.5 sm:px-5">
            <h3 className="break-words text-sm font-medium">{promotion.title}</h3>
            <span className="text-xs text-system-muted-foreground">{promotion.status}</span>
          </div>
          {promotion.offers.length ? <ul className="divide-y divide-system-border">{promotion.offers.map(offer => <OfferRow key={offer.id} offer={offer} asOf={asOf} />)}</ul>
            : <p className="px-4 py-3 text-sm text-system-muted-foreground sm:px-5">未能核對登記頁嘅優惠。</p>}
        </div>)}
      </section>)}
      {!partners.length && <p role="status" className="text-sm text-system-muted-foreground">{!partnerDataAvailable ? "合作人設定暫時未能核對，請重新載入。" : term ? "搵唔到符合搜尋嘅合作人或優惠。" : "建立合作人專屬優惠後，呢度會列出每個優惠用嘅付款連結。"}</p>}
    </div>}
  </div>;
}

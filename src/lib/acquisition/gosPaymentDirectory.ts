import { groupPartnerPromotions } from "@/lib/acquisition/partnerRollup";
import { getFormPackages, type ConfigurationData, type PackageSetting } from "@/lib/data/configuration";
import type { LandingPageConfig } from "@/lib/data/landingPages";
import type { PartnerRecord } from "@/lib/data/partnerPromotionStore";

export type SheetRow = {
  rowNumber: number;
  name: string;
  paymentUrl: string | null;
  reference: string;
  expiresAt: string | null;
};

export type PaymentOffer = {
  id: string;
  name: string;
  price: string;
  link: SheetRow | null;
  ambiguous: boolean;
};

type PaymentDirectoryPage = Pick<LandingPageConfig, "id" | "title" | "status" | "brandId" | "formId">;

function labelKey(label: string) {
  return label.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function groupByLabel<T extends { name: string }>(items: readonly T[]) {
  const labels = new Map<string, T[]>();
  for (const item of items) {
    const key = labelKey(item.name);
    if (!key) continue;
    const matches = labels.get(key);
    if (matches) matches.push(item);
    else labels.set(key, [item]);
  }
  return labels;
}

function configuredAmount(offer: PackageSetting) {
  const amount = [offer.promoPrice, offer.originalPrice].find(value => value != null && String(value).trim() !== "");
  if (amount == null) return null;
  const numeric = Number(amount);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function amountLabel(amount: number | null, currency: string) {
  if (amount == null) return "價錢待核對";
  const currencyCode = currency.trim().toUpperCase();
  return new Intl.NumberFormat("zh-HK", {
    style: "currency",
    currency: /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : "HKD",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function promotionStatus(page: PaymentDirectoryPage | undefined, formStatus: string | undefined) {
  if (!page || !formStatus) return "頁面或表格待核對";
  if (formStatus !== "active") return page.status === "draft" ? "草稿 · 表格已停用" : "表格已停用";
  if (page.status === "published") return "已發佈";
  if (page.status === "active") return "已啟用";
  if (page.status === "paused") return "頁面已暫停";
  return "草稿";
}

export function buildGosPaymentDirectory({ config, brandId, sheetRows, records, pages }: {
  config: ConfigurationData;
  brandId: string;
  sheetRows: readonly SheetRow[];
  records: readonly PartnerRecord[];
  pages: readonly PaymentDirectoryPage[];
}) {
  const brandTreatments = config.treatments.filter(treatment => treatment.brandId === brandId && treatment.status === "active");
  const treatmentIds = new Set(brandTreatments.map(treatment => treatment.id));
  const catalogue = config.packages.filter(offer => treatmentIds.has(offer.treatmentId) && offer.status === "active");
  const catalogueLabels = groupByLabel(catalogue);
  const sheetLabels = groupByLabel(sheetRows);
  const matchedRows = new Set<number>();
  const offersById = new Map<string, PaymentOffer>();
  const offersByTreatment = new Map<string, PaymentOffer[]>();

  for (const offer of [...catalogue].sort((a, b) => a.displayOrder - b.displayOrder)) {
    const amount = configuredAmount(offer);
    if (!offer.paymentRequired && !(amount !== null && amount > 0)) continue;
    const key = labelKey(offer.name);
    const rows = sheetLabels.get(key) ?? [];
    const matchingOfferIds = new Set(catalogueLabels.get(key)?.map(candidate => candidate.id));
    const ambiguous = rows.length > 1 || matchingOfferIds.size > 1;
    const link = !ambiguous && rows.length === 1 ? rows[0] : null;
    if (link) matchedRows.add(link.rowNumber);
    const item: PaymentOffer = { id: offer.id, name: offer.name, price: amountLabel(amount, offer.currency), link, ambiguous };
    offersById.set(item.id, item);
    const treatmentOffers = offersByTreatment.get(offer.treatmentId);
    if (treatmentOffers) treatmentOffers.push(item);
    else offersByTreatment.set(offer.treatmentId, [item]);
  }

  const treatments = brandTreatments.flatMap(treatment => {
    const offers = offersByTreatment.get(treatment.id);
    return offers ? [{ name: treatment.name, offers }] : [];
  });
  const forms = new Map(config.forms.filter(form => form.brandId === brandId).map(form => [form.id, form]));
  const brandPages = new Map(pages.filter(page => page.brandId === brandId).map(page => [page.id, page]));
  const partners = groupPartnerPromotions(records.filter(record => record.brandId === brandId)).flatMap(group => {
    const promotions = group.records.flatMap(record => {
      const foundPage = brandPages.get(record.pageId);
      const page = foundPage?.formId === record.formId ? foundPage : undefined;
      if (page?.status === "archived") return [];
      const foundForm = forms.get(record.formId);
      const form = foundForm?.publicFormToken === record.formToken ? foundForm : undefined;
      const packageIds = form && page
        ? form.packageSelectionMode === "fixed"
          ? [form.defaultPackageId]
          : getFormPackages(config, form).map(offer => offer.id)
        : [];
      const offers = [...new Set(packageIds)].flatMap(id => {
        const offer = id ? offersById.get(id) : undefined;
        return offer ? [offer] : [];
      });
      return [{
        id: record.identity.promotionId,
        title: page?.title || form?.formName || "優惠待核對",
        status: promotionStatus(page, form?.status),
        offers,
      }];
    });
    return promotions.length ? [{ id: group.partnerId, name: group.name, kind: group.kind, promotions }] : [];
  });

  return { treatments, partners, unmatched: sheetRows.filter(row => !matchedRows.has(row.rowNumber)) };
}

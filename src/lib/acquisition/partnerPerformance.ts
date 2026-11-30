import { partnerCampaignLabel, type PartnerIdentity } from "@/lib/acquisition/partnerPromotion";
import { leadGroupBookDate, leadGroupShowDate, type LeadSheetLeadGroup } from "@/lib/marketing/googleSheetsMetricParser";

export type ReportingPartner = { formId: string; brandId: string; identity: PartnerIdentity };
export type PartnerDelivery = { formId: string; phone: string; day: string; campaign: string; status: string; errorCode: string | null };
type Counts = { leads: number; bookings: number; shows: number; awaitingSheet: number; unverified: number };

/** The Sheet owns first touch and event dates. A Sheet label alone cannot prove a capture. */
export function reconcilePartnerPerformance(records: ReportingPartner[], deliveries: PartnerDelivery[], groups: LeadSheetLeadGroup[], start: string, end: string) {
  const totals = new Map<string, Counts>();
  const byForm = new Map(records.map(record => [record.formId, record]));
  const byCampaign = new Map(records.map(record => [partnerCampaignLabel(record.identity).replace(/\s+/g, " ").trim(), record]));
  const evidence = new Set<string>();
  const snapshotKeys = new Set(groups.filter(group => group.accountId === "gos-beauty").map(group => group.key));
  const key = (form: string, identity: string, day: string) => JSON.stringify([form, identity, day]);
  const inPeriod = (date: string | null) => !!date && date >= start && date <= end;
  for (const record of records) totals.set(record.identity.promotionId, { leads: 0, bookings: 0, shows: 0, awaitingSheet: 0, unverified: 0 });
  for (const delivery of deliveries) {
    const record = byForm.get(delivery.formId);
    if (!record) continue;
    const counts = totals.get(record.identity.promotionId)!;
    if (delivery.status !== "delivered") {
      if (delivery.errorCode !== "duplicate_lead" && inPeriod(delivery.day)) counts.awaitingSheet++;
      continue;
    }
    if (delivery.campaign !== partnerCampaignLabel(record.identity)) {
      if (inPeriod(delivery.day)) counts.unverified++;
      continue;
    }
    const digits = delivery.phone.replace(/\D/g, "");
    if (digits.length < 8) continue;
    // Same account + phone identity as the managed Sheet, including its HK normalisation.
    const identity = `gos-beauty|phone:${digits.slice(-8)}`;
    evidence.add(key(record.formId, identity, delivery.day));
    if (inPeriod(delivery.day) && !snapshotKeys.has(identity)) counts.awaitingSheet++;
  }
  for (const group of groups) {
    if (group.accountId !== "gos-beauty") continue;
    const record = byCampaign.get(group.campaignLabel);
    if (!record || group.brandId !== record.brandId) continue;
    const counts = totals.get(record.identity.promotionId)!;
    const lead = inPeriod(group.firstTouchDate), book = inPeriod(leadGroupBookDate(group)), show = inPeriod(leadGroupShowDate(group));
    if (!lead && !book && !show) continue;
    if (!group.firstTouchDate || !evidence.has(key(record.formId, group.key, group.firstTouchDate))) {
      counts.unverified++;
      continue;
    }
    if (lead) counts.leads++;
    if (book) counts.bookings++;
    if (show) counts.shows++;
  }
  return totals;
}

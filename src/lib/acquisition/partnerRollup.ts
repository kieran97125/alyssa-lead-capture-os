import type { PartnerIdentity } from "./partnerPromotion";

export type PartnerPromotionReference = { brandId: string; formId: string; identity: PartnerIdentity };
export type PartnerCounts = { leads: number; bookings: number; shows: number; awaitingSheet: number; unverified: number };
export type PartnerRollup<T extends PartnerPromotionReference> = {
  key: string;
  partnerId: string;
  name: string;
  kind: PartnerIdentity["kind"];
  records: T[];
  totals: PartnerCounts | null;
};

/** Roll up the already reconciled, mutually exclusive first-touch promotion counts.
 * Missing counts are unknown, not zero. Archived promotions retain their historical results.
 */
export function groupPartnerPromotions<T extends PartnerPromotionReference>(
  records: readonly T[], counts?: ReadonlyMap<string, PartnerCounts>
): PartnerRollup<T>[] {
  const groups = new Map<string, PartnerRollup<T>>();
  const seen = new Map<string, T>();
  for (const record of records) {
    const { identity } = record;
    const key = JSON.stringify([record.brandId, identity.partnerId]);
    const previous = seen.get(identity.promotionId);
    if (previous) {
      if (previous.brandId !== record.brandId || previous.formId !== record.formId || previous.identity.partnerId !== identity.partnerId || previous.identity.kind !== identity.kind) {
        throw new Error("partner_promotion_identity_conflict");
      }
      continue;
    }
    seen.set(identity.promotionId, record);
    let group = groups.get(key);
    if (!group) {
      group = { key, partnerId: identity.partnerId, name: identity.displayName, kind: identity.kind, records: [], totals: null };
      groups.set(key, group);
    }
    if (group.kind !== identity.kind) throw new Error("partner_kind_conflict");
    group.records.push(record);
  }
  for (const group of groups.values()) {
    const rows = group.records.map(record => counts?.get(record.identity.promotionId));
    if (rows.some(row => !row)) continue;
    group.totals = rows.reduce<PartnerCounts>((total, row) => {
      total.leads += row!.leads;
      total.bookings += row!.bookings;
      total.shows += row!.shows;
      total.awaitingSheet += row!.awaitingSheet;
      total.unverified += row!.unverified;
      return total;
    }, { leads: 0, bookings: 0, shows: 0, awaitingSheet: 0, unverified: 0 });
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-HK") || a.key.localeCompare(b.key));
}
